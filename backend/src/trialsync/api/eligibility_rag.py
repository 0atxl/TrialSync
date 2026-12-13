from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Self

from fastapi import APIRouter, Request, status
from pydantic import BaseModel, model_validator
from sqlalchemy import select

from trialsync.api.deps import CurrentUser, SessionDep
from trialsync.api.errors import ApplicationError
from trialsync.db.models import EligibilityRagRun
from trialsync.research.eligibility_rag.contracts import (
    CandidateSummary,
    ProviderResult,
    RankedCandidate,
)
from trialsync.research.eligibility_rag.provider import PROMPT_VERSION
from trialsync.research.eligibility_rag.retriever import INDEX_VERSION, RETRIEVER_VERSION
from trialsync.research.eligibility_rag.service import validate_provider_result
from trialsync.screening.service import (
    owned_approved_version,
    owned_patient,
    owned_snapshot,
    run_and_store,
    snapshot_for_patient,
)

router = APIRouter(tags=["eligibility-rag"])


class EligibilityRagMatch(BaseModel):
    patient_snapshot_id: uuid.UUID | None = None
    patient_id: uuid.UUID | None = None

    @model_validator(mode="after")
    def exactly_one_patient_source(self) -> Self:
        if (self.patient_snapshot_id is None) == (self.patient_id is None):
            raise ValueError("Provide exactly one patient_id or patient_snapshot_id.")
        return self


class EligibilityRagRunRead(BaseModel):
    id: uuid.UUID
    patient_snapshot_id: uuid.UUID
    index_version: str
    corpus_checksum: str
    retriever_version: str
    candidates: list[RankedCandidate]
    summaries: list[CandidateSummary] | None
    citation_status: str
    provider: str
    model: str | None
    prompt_version: str
    provider_message: str | None
    created_at: datetime


class ScreeningLaunchRead(BaseModel):
    screening_id: uuid.UUID
    overall_state: str


def _read(run: EligibilityRagRun) -> EligibilityRagRunRead:
    return EligibilityRagRunRead(
        id=run.id,
        patient_snapshot_id=run.patient_snapshot_id,
        index_version=run.index_version,
        corpus_checksum=run.corpus_checksum,
        retriever_version=run.retriever_version,
        candidates=[RankedCandidate.model_validate(item) for item in run.candidates_json],
        summaries=(
            [CandidateSummary.model_validate(item) for item in run.summary_json]
            if run.summary_json is not None
            else None
        ),
        citation_status=run.citation_status,
        provider=run.provider,
        model=run.model_id,
        prompt_version=run.prompt_version,
        provider_message=run.provider_message,
        created_at=run.created_at,
    )


async def _owned_run(
    session: SessionDep, owner_id: uuid.UUID, run_id: uuid.UUID
) -> EligibilityRagRun:
    run = await session.scalar(
        select(EligibilityRagRun).where(
            EligibilityRagRun.id == run_id, EligibilityRagRun.owner_id == owner_id
        )
    )
    if run is None:
        raise ApplicationError(
            code="ELIGIBILITY_RAG_RUN_NOT_FOUND",
            message="Eligibility RAG run was not found.",
            status_code=404,
        )
    return run


@router.post(
    "/api/v1/eligibility-rag/match",
    response_model=EligibilityRagRunRead,
    status_code=status.HTTP_201_CREATED,
)
async def match_eligibility(
    payload: EligibilityRagMatch, request: Request, session: SessionDep, user: CurrentUser
) -> EligibilityRagRunRead:
    if payload.patient_snapshot_id is not None:
        snapshot = await owned_snapshot(session, user.id, payload.patient_snapshot_id)
    else:
        assert payload.patient_id is not None
        patient = await owned_patient(session, user.id, payload.patient_id)
        snapshot = await snapshot_for_patient(session, patient)
    service = request.app.state.eligibility_rag
    corpus_checksum, candidates = await service.retrieve(session, user.id, snapshot)
    candidate_json = [item.model_dump(mode="json") for item in candidates]
    cached = await session.scalar(
        select(EligibilityRagRun)
        .where(
            EligibilityRagRun.owner_id == user.id,
            EligibilityRagRun.patient_snapshot_id == snapshot.id,
            EligibilityRagRun.corpus_checksum == corpus_checksum,
            EligibilityRagRun.index_version == INDEX_VERSION,
            EligibilityRagRun.retriever_version == RETRIEVER_VERSION,
            EligibilityRagRun.prompt_version == PROMPT_VERSION,
            EligibilityRagRun.provider == service.provider.name,
            EligibilityRagRun.model_id == service.provider.model,
            EligibilityRagRun.citation_status == "validated",
        )
        .order_by(EligibilityRagRun.created_at.desc())
        .limit(1)
    )
    generated = ProviderResult(status="unavailable")
    if cached is not None and cached.candidates_json == candidate_json and cached.summary_json:
        generated = validate_provider_result(
            ProviderResult(
                status="validated",
                summaries=[CandidateSummary.model_validate(item) for item in cached.summary_json],
            ),
            candidates,
        )
    if generated.status != "validated":
        generated = await service.summarize(snapshot, candidates)
    run = EligibilityRagRun(
        owner_id=user.id,
        patient_snapshot_id=snapshot.id,
        index_version=INDEX_VERSION,
        corpus_checksum=corpus_checksum,
        retriever_version=RETRIEVER_VERSION,
        candidates_json=candidate_json,
        summary_json=(
            [item.model_dump(mode="json") for item in generated.summaries]
            if generated.status == "validated" and generated.summaries
            else None
        ),
        citation_status=generated.status,
        provider=service.provider.name,
        model_id=service.provider.model,
        prompt_version=PROMPT_VERSION,
        provider_message=generated.message,
    )
    session.add(run)
    await session.commit()
    await session.refresh(run)
    return _read(run)


@router.get("/api/v1/eligibility-rag/runs/{run_id}", response_model=EligibilityRagRunRead)
async def get_eligibility_run(
    run_id: uuid.UUID, session: SessionDep, user: CurrentUser
) -> EligibilityRagRunRead:
    return _read(await _owned_run(session, user.id, run_id))


@router.post(
    "/api/v1/eligibility-rag/runs/{run_id}/screen/{trial_version_id}",
    response_model=ScreeningLaunchRead,
    status_code=status.HTTP_201_CREATED,
)
async def screen_eligibility_candidate(
    run_id: uuid.UUID, trial_version_id: uuid.UUID, session: SessionDep, user: CurrentUser
) -> ScreeningLaunchRead:
    run = await _owned_run(session, user.id, run_id)
    candidate_ids = {str(item["trial_version_id"]) for item in run.candidates_json}
    if str(trial_version_id) not in candidate_ids:
        raise ApplicationError(
            code="RAG_CANDIDATE_NOT_FOUND",
            message="The trial version is not a candidate in this run.",
            status_code=404,
        )
    snapshot = await owned_snapshot(session, user.id, run.patient_snapshot_id)
    version = await owned_approved_version(session, user.id, trial_version_id)
    screening = await run_and_store(
        session, owner_id=user.id, snapshot=snapshot, version=version, screening_date=date.today()
    )
    await session.commit()
    return ScreeningLaunchRead(
        screening_id=screening.id, overall_state=screening.overall_state.value
    )
