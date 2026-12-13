from __future__ import annotations

import asyncio
import copy
import json as jsonlib
from datetime import UTC, date, datetime
from pathlib import Path

import pytest
from langchain_core.documents import Document
from pydantic import ValidationError
from research.evaluate_r7 import evaluate

from trialsync.api.errors import ApplicationError
from trialsync.config import Settings
from trialsync.db.models import PatientSnapshot
from trialsync.research.eligibility_rag.contracts import (
    CandidateSummary,
    CriterionChunk,
    ProviderResult,
    RankedCandidate,
    SummaryItem,
)
from trialsync.research.eligibility_rag.provider import (
    _COMPACT_RESPONSE_SCHEMA,
    PROMPT_VERSION,
    GeminiProvider,
    _CompactGeminiOutput,
    _expand_compact_output,
    _is_transient_error,
    _StructuredOutputError,
    generation_context,
)
from trialsync.research.eligibility_rag.retriever import LexicalCriteriaRetriever
from trialsync.research.eligibility_rag.service import (
    patient_query,
    rank_candidates,
    validate_provider_result,
)


def _candidate(trial_id: str = "trial-a") -> RankedCandidate:
    criterion = CriterionChunk(
        trial_version_id=trial_id,
        trial_id="trial",
        trial_title="Asthma study",
        registry_id="SYN-1",
        criterion_id="criterion-a",
        kind="inclusion",
        order=1,
        source_text="Adults with asthma",
        checksum="a" * 64,
        index_version="r7-approved-criteria-v1",
    )
    return RankedCandidate(
        rank=1,
        trial_version_id=trial_id,
        trial_id="trial",
        trial_title="Asthma study",
        registry_id="SYN-1",
        retrieval_score=1,
        matched_criteria=[criterion],
        criteria=[criterion],
    )


def test_langchain_lexical_retrieval_is_deterministic_and_bounded() -> None:
    documents = [
        Document(page_content="Adults with asthma", metadata={"criterion_id": "b"}),
        Document(page_content="Asthma diagnosis required", metadata={"criterion_id": "a"}),
        Document(page_content="Renal disease", metadata={"criterion_id": "c"}),
    ]
    retriever = LexicalCriteriaRetriever(documents=documents, k=2)
    first = retriever.invoke("asthma adult")
    second = retriever.invoke("asthma adult")
    assert [item.metadata for item in first] == [item.metadata for item in second]
    assert len(first) == 2
    assert all(float(item.metadata["retrieval_score"]) > 0 for item in first)
    repeated = retriever.invoke("asthma asthma adult adult")
    assert [item.metadata["retrieval_score"] for item in repeated] == [
        item.metadata["retrieval_score"] for item in first
    ]


def test_patient_query_uses_clinical_values_without_generic_assertion_noise() -> None:
    snapshot = PatientSnapshot(
        date_of_birth=date(1980, 1, 1),
        created_at=datetime(2026, 8, 30, tzinfo=UTC),
        source_summary={"sex": "female"},
        facts_json=[
            {
                "concept": "HbA1c",
                "value_numeric": 7.4,
                "unit": "%",
                "assertion": "present",
            },
            {"concept": "asthma", "assertion": "absent"},
            {"concept": "pregnancy", "assertion": "unknown"},
        ],
    )

    query = patient_query(snapshot)

    assert "adult" in query
    assert "HbA1c" in query
    assert "7.4" in query
    assert "present" not in query
    assert "asthma" not in query
    assert "pregnancy" not in query


def test_compact_gemini_output_expands_to_public_summary_groups() -> None:
    compact = _CompactGeminiOutput.model_validate(
        {
            "model": "gemini-3.5-flash-lite",
            "prompt_version": PROMPT_VERSION,
            "candidates": [
                {
                    "trial_version_id": "trial-a",
                    "summary": "Research-only summary.",
                    "summary_criterion_ids": ["criterion-a"],
                    "items": [
                        {
                            "category": "matched",
                            "text": "Asthma is recorded.",
                            "criterion_ids": ["criterion-a"],
                        },
                        {
                            "category": "missing_information",
                            "text": "Severity is not recorded.",
                            "criterion_ids": ["criterion-a"],
                        },
                    ],
                }
            ],
        }
    )

    expanded = _expand_compact_output(compact).candidates[0]

    assert [item.text for item in expanded.matched_items] == ["Asthma is recorded."]
    assert expanded.conflicting_items == []
    assert [item.text for item in expanded.missing_information_items] == [
        "Severity is not recorded."
    ]


def test_gemini_schema_requires_citations_and_nonempty_claims() -> None:
    schema = _COMPACT_RESPONSE_SCHEMA["properties"]["candidates"]
    assert schema["minItems"] == schema["maxItems"] == 1
    candidate = schema["items"]["properties"]
    assert candidate["summary_criterion_ids"]["minItems"] == 1
    item = candidate["items"]["items"]["properties"]
    assert item["text"]["minLength"] == 1
    assert item["criterion_ids"]["minItems"] == 1


def test_invalid_structured_output_is_retriable() -> None:
    with pytest.raises(ValidationError) as caught:
        _CompactGeminiOutput.model_validate({"candidates": []})

    assert _is_transient_error(caught.value)
    assert _is_transient_error(_StructuredOutputError("Candidate identifier mismatch."))


def test_citation_validation_rejects_unknown_and_cross_trial_ids() -> None:
    candidate = _candidate()
    valid = CandidateSummary(
        trial_version_id="trial-a",
        summary="Research-only summary.",
        summary_criterion_ids=["criterion-a"],
        matched_items=[SummaryItem(text="Asthma is recorded.", criterion_ids=["criterion-a"])],
        conflicting_items=[],
        missing_information_items=[],
        model="fake-gemini",
        prompt_version=PROMPT_VERSION,
    )
    assert (
        validate_provider_result(
            ProviderResult(status="validated", summaries=[valid]), [candidate]
        ).status
        == "validated"
    )
    fabricated = valid.model_copy(
        update={
            "matched_items": [
                SummaryItem(text="Unsupported.", criterion_ids=["criterion-fabricated"])
            ]
        }
    )
    result = validate_provider_result(
        ProviderResult(status="validated", summaries=[fabricated]), [candidate]
    )
    assert result.status == "invalid"
    assert result.summaries is None


def test_generation_context_contains_only_patient_and_complete_criteria() -> None:
    context = generation_context({"facts": []}, [_candidate()])
    assert set(context) == {"patient_summary", "candidate_trials"}
    trial = context["candidate_trials"][0]  # type: ignore[index]
    assert set(trial) == {"trial_version_id", "criteria"}  # type: ignore[arg-type]
    criterion = trial["criteria"][0]  # type: ignore[index]
    assert set(criterion) == {"criterion_id", "kind", "order", "source_text"}


@pytest.mark.parametrize("duplicate", [False, True])
def test_validated_output_requires_exactly_one_summary_per_candidate(duplicate: bool) -> None:
    candidate = _candidate()
    summary = CandidateSummary(
        trial_version_id="trial-a",
        summary="Asthma requires review.",
        summary_criterion_ids=["criterion-a"],
        matched_items=[],
        conflicting_items=[],
        missing_information_items=[],
        model="fixture",
        prompt_version=PROMPT_VERSION,
    )
    result = ProviderResult(status="validated", summaries=[summary, summary] if duplicate else None)
    assert validate_provider_result(result, [candidate]).status == "invalid"


def test_ranking_expands_unmatched_exclusions_and_bounds_serialized_context() -> None:
    candidate = _candidate()
    exclusion = candidate.criteria[0].model_copy(
        update={
            "criterion_id": "exclusion",
            "kind": "exclusion",
            "order": 2,
            "source_text": "Pregnancy excludes participation",
        }
    )
    chunks = [candidate.criteria[0], exclusion]
    ranked = rank_candidates(
        chunks,
        "asthma",
        retrieval_top_k=1,
        max_candidates=1,
        max_context_chars=10_000,
        patient={},
    )
    assert len(ranked[0].matched_criteria) == 1
    assert ranked[0].criteria == chunks
    chunks[1] = exclusion.model_copy(update={"source_text": "é" * 1_000})
    with pytest.raises(ApplicationError) as caught:
        rank_candidates(
            chunks,
            "asthma",
            retrieval_top_k=1,
            max_candidates=1,
            max_context_chars=2_000,
            patient={},
        )
    assert caught.value.code == "RAG_CONTEXT_BOUND_EXCEEDED"


@pytest.mark.anyio
async def test_gemini_total_deadline_preserves_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    provider = GeminiProvider(
        Settings(
            _env_file=None,
            GEMINI_API_KEY="test-only",
            DATABASE_URL="postgresql+psycopg://user:password@localhost/test",
        )
    )
    provider._timeout = 0.01

    async def slow_candidate(
        patient: dict[str, object],
        candidate: RankedCandidate,
    ) -> ProviderResult:
        del patient, candidate
        await asyncio.Event().wait()
        return ProviderResult(status="unavailable")

    monkeypatch.setattr(provider, "_summarize_candidate", slow_candidate)
    result = await provider.summarize({}, [_candidate()])
    assert result.status == "unavailable"
    assert "timed out" in (result.message or "")
    assert not provider._semaphore.locked()


@pytest.mark.anyio
async def test_gemini_serializes_summary_requests(monkeypatch: pytest.MonkeyPatch) -> None:
    provider = GeminiProvider(
        Settings(
            _env_file=None,
            GEMINI_API_KEY="test-only",
            DATABASE_URL="postgresql+psycopg://user:password@localhost/test",
        )
    )
    active = 0
    peak = 0

    async def candidate_request(
        patient: dict[str, object],
        candidate: RankedCandidate,
    ) -> ProviderResult:
        nonlocal active, peak
        del patient, candidate
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0)
        active -= 1
        return ProviderResult(status="unavailable")

    monkeypatch.setattr(provider, "_summarize_candidate", candidate_request)
    await asyncio.gather(
        provider.summarize({}, [_candidate()]), provider.summarize({}, [_candidate()])
    )
    assert peak == 1


def test_offline_evaluation_measures_runtime_ranking_and_contract_rejections() -> None:
    payload = jsonlib.loads(
        (Path(__file__).parents[2] / "evaluation" / "r7_synthetic.json").read_text()
    )
    baseline = evaluate(payload)
    assert baseline["complete_criteria_expansion_coverage"] == 1
    assert baseline["summary_contract_accuracy"] == 1
    assert baseline["fixture_citation_validity_rate"] < 1
    assert baseline["unsupported_claim_count"] is None
    changed = copy.deepcopy(payload)
    changed["queries"][0]["expected_trial_versions"] = ["not-in-corpus"]
    assert evaluate(changed)["trial_recall_at_2"] < baseline["trial_recall_at_2"]
