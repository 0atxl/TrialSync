from __future__ import annotations

import hashlib
import json
import uuid
from collections import defaultdict

from langchain_core.documents import Document
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from trialsync.api.errors import ApplicationError
from trialsync.db.models import PatientSnapshot, Trial, TrialVersion, VersionStatus
from trialsync.research.eligibility_rag.contracts import (
    CriterionChunk,
    ProviderResult,
    RankedCandidate,
)
from trialsync.research.eligibility_rag.provider import (
    PROMPT_VERSION,
    EligibilitySummaryProvider,
    generation_context,
)
from trialsync.research.eligibility_rag.retriever import (
    INDEX_VERSION,
    RETRIEVER_VERSION,
    LexicalCriteriaRetriever,
)


def _checksum(value: object) -> str:
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":"), default=str).encode()
    return hashlib.sha256(encoded).hexdigest()


def patient_summary(snapshot: PatientSnapshot) -> dict[str, object]:
    return {
        "patient_snapshot_id": str(snapshot.id),
        "date_of_birth": snapshot.date_of_birth.isoformat() if snapshot.date_of_birth else None,
        "sex": snapshot.source_summary.get("sex"),
        "facts": snapshot.facts_json,
    }


def patient_query(snapshot: PatientSnapshot) -> str:
    values: list[str] = []
    if snapshot.date_of_birth:
        reference_date = snapshot.created_at.date()
        age = (
            reference_date.year
            - snapshot.date_of_birth.year
            - (
                (reference_date.month, reference_date.day)
                < (snapshot.date_of_birth.month, snapshot.date_of_birth.day)
            )
        )
        values.extend(("age", "adult" if age >= 18 else "pediatric child"))
    sex = snapshot.source_summary.get("sex")
    if isinstance(sex, str):
        values.append(sex)
    for fact in snapshot.facts_json:
        # Only affirmative facts drive discovery. Generation still receives all assertions.
        if fact.get("assertion") != "present":
            continue
        values.extend(
            str(value)
            for key in ("concept", "value_text", "value_numeric", "unit")
            if (value := fact.get(key)) not in (None, "")
        )
    return " ".join(values)


def validate_provider_result(
    result: ProviderResult, candidates: list[RankedCandidate]
) -> ProviderResult:
    if result.status != "validated":
        return result
    expected = {candidate.trial_version_id: candidate for candidate in candidates}
    if (
        result.summaries is None
        or len(result.summaries) != len(expected)
        or {item.trial_version_id for item in result.summaries} != set(expected)
    ):
        return ProviderResult(
            status="invalid", message="Gemini returned missing or unknown candidate trials."
        )
    for summary in result.summaries:
        if summary.model == "" or summary.prompt_version != PROMPT_VERSION:
            return ProviderResult(
                status="invalid", message="Gemini returned invalid summary metadata."
            )
        valid_ids = {
            criterion.criterion_id for criterion in expected[summary.trial_version_id].criteria
        }
        if not set(summary.summary_criterion_ids).issubset(valid_ids):
            return ProviderResult(
                status="invalid", message="Gemini returned an invalid summary citation."
            )
        items = (
            summary.matched_items + summary.conflicting_items + summary.missing_information_items
        )
        if any(not set(item.criterion_ids).issubset(valid_ids) for item in items):
            return ProviderResult(
                status="invalid", message="Gemini returned an invalid criterion citation."
            )
    return result


def rank_candidates(
    chunks: list[CriterionChunk],
    query: str,
    *,
    retrieval_top_k: int,
    max_candidates: int,
    max_context_chars: int,
    patient: dict[str, object],
) -> list[RankedCandidate]:
    documents = [
        Document(page_content=chunk.source_text, metadata=chunk.model_dump()) for chunk in chunks
    ]
    found = LexicalCriteriaRetriever(documents=documents, k=retrieval_top_k).invoke(query)
    grouped: dict[str, list[Document]] = defaultdict(list)
    for document in found:
        grouped[str(document.metadata["trial_version_id"])].append(document)
    ordered = sorted(
        grouped.items(),
        key=lambda item: (
            -sum(float(doc.metadata["retrieval_score"]) for doc in item[1]),
            item[0],
        ),
    )
    chunks_by_version: dict[str, list[CriterionChunk]] = defaultdict(list)
    for chunk in chunks:
        chunks_by_version[chunk.trial_version_id].append(chunk)
    candidates: list[RankedCandidate] = []
    for version_id, matches in ordered[:max_candidates]:
        complete = sorted(chunks_by_version[version_id], key=lambda item: item.order)
        first = complete[0]
        candidate = RankedCandidate(
            rank=len(candidates) + 1,
            trial_version_id=version_id,
            trial_id=first.trial_id,
            trial_title=first.trial_title,
            registry_id=first.registry_id,
            retrieval_score=round(
                sum(float(doc.metadata["retrieval_score"]) for doc in matches), 8
            ),
            matched_criteria=[CriterionChunk.model_validate(doc.metadata) for doc in matches],
            criteria=complete,
        )
        context_chars = len(json.dumps(generation_context(patient, [*candidates, candidate])))
        if context_chars > max_context_chars:
            if not candidates:
                raise ApplicationError(
                    code="RAG_CONTEXT_BOUND_EXCEEDED",
                    message=(
                        "The highest-ranked trial's complete criteria exceed the "
                        "configured RAG context bound."
                    ),
                    status_code=422,
                )
            break
        candidates.append(candidate)
    return candidates


class EligibilityRagService:
    def __init__(
        self,
        provider: EligibilitySummaryProvider,
        *,
        retrieval_top_k: int,
        max_candidates: int,
        max_context_chars: int,
    ) -> None:
        self.provider = provider
        self.retrieval_top_k = retrieval_top_k
        self.max_candidates = max_candidates
        self.max_context_chars = max_context_chars

    async def retrieve(
        self, session: AsyncSession, owner_id: uuid.UUID, snapshot: PatientSnapshot
    ) -> tuple[str, list[RankedCandidate]]:
        versions = list(
            (
                await session.scalars(
                    select(TrialVersion)
                    .join(Trial)
                    .options(selectinload(TrialVersion.trial), selectinload(TrialVersion.criteria))
                    .where(
                        Trial.owner_id == owner_id, TrialVersion.status == VersionStatus.approved
                    )
                    .order_by(TrialVersion.id)
                )
            ).unique()
        )
        chunks: list[CriterionChunk] = []
        for version in versions:
            for criterion in sorted(version.criteria, key=lambda item: item.order):
                payload = {
                    "trial_version_id": str(version.id),
                    "criterion_id": str(criterion.id),
                    "kind": criterion.kind.value,
                    "source_text": criterion.source_text,
                }
                chunks.append(
                    CriterionChunk(
                        trial_version_id=str(version.id),
                        trial_id=str(version.trial.id),
                        trial_title=version.trial.title,
                        registry_id=version.trial.registry_id,
                        criterion_id=str(criterion.id),
                        kind=criterion.kind.value,
                        order=criterion.order,
                        source_text=criterion.source_text,
                        checksum=_checksum(payload),
                        index_version=INDEX_VERSION,
                    )
                )
        corpus_checksum = _checksum([chunk.model_dump() for chunk in chunks])
        candidates = rank_candidates(
            chunks,
            patient_query(snapshot),
            retrieval_top_k=self.retrieval_top_k,
            max_candidates=self.max_candidates,
            max_context_chars=self.max_context_chars,
            patient=patient_summary(snapshot),
        )
        return corpus_checksum, candidates

    async def summarize(
        self, snapshot: PatientSnapshot, candidates: list[RankedCandidate]
    ) -> ProviderResult:
        if not candidates:
            return ProviderResult(
                status="unavailable", message="No matching approved trial criteria were found."
            )
        validated = validate_provider_result(
            await self.provider.summarize(patient_summary(snapshot), candidates), candidates
        )
        if (
            validated.status == "validated"
            and validated.summaries is not None
            and any(summary.model != self.provider.model for summary in validated.summaries)
        ):
            return ProviderResult(
                status="invalid", message="Gemini returned unexpected model metadata."
            )
        return validated


__all__ = [
    "INDEX_VERSION",
    "PROMPT_VERSION",
    "RETRIEVER_VERSION",
    "EligibilityRagService",
    "validate_provider_result",
]
