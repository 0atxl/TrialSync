from __future__ import annotations

import uuid
from collections.abc import AsyncIterator

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from trialsync.db.models import User
from trialsync.research.eligibility_rag.contracts import (
    CandidateSummary,
    ProviderResult,
    RankedCandidate,
    SummaryItem,
)
from trialsync.research.eligibility_rag.provider import PROMPT_VERSION
from trialsync.research.eligibility_rag.service import EligibilityRagService

pytestmark = pytest.mark.anyio


class FakeGemini:
    name = "gemini"
    model = "fake-gemini"
    calls = 0

    async def summarize(
        self, patient_summary: dict[str, object], candidates: list[RankedCandidate]
    ) -> ProviderResult:
        del patient_summary
        self.calls += 1
        summaries = [
            CandidateSummary(
                trial_version_id=candidate.trial_version_id,
                summary="Research assistance; deterministic screening is authoritative.",
                summary_criterion_ids=[candidate.criteria[0].criterion_id],
                matched_items=[
                    SummaryItem(
                        text="A relevant patient fact may match this criterion.",
                        criterion_ids=[candidate.criteria[0].criterion_id],
                    )
                ],
                conflicting_items=[],
                missing_information_items=[],
                model=self.model,
                prompt_version=PROMPT_VERSION,
            )
            for candidate in candidates
        ]
        return ProviderResult(status="validated", summaries=summaries)


@pytest.fixture
async def api(app: FastAPI) -> AsyncIterator[AsyncClient]:
    app.state.eligibility_rag = EligibilityRagService(
        FakeGemini(), retrieval_top_k=10, max_candidates=2, max_context_chars=10_000
    )
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://testserver"
    ) as client:
        yield client


@pytest.fixture
async def email_prefix(
    session_factory: async_sessionmaker[AsyncSession],
) -> AsyncIterator[str]:
    prefix = f"r7-{uuid.uuid4()}"
    yield prefix
    async with session_factory() as session:
        await session.execute(delete(User).where(User.email.like(f"{prefix}%")))
        await session.commit()


async def register(api: AsyncClient, email: str) -> dict[str, str]:
    response = await api.post(
        "/api/v1/auth/register",
        json={"email": email, "display_name": "R7 researcher", "password": "CorrectHorse123"},
    )
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


async def setup_snapshot_and_trials(
    api: AsyncClient, headers: dict[str, str]
) -> tuple[str, str, str]:
    patient = await api.post(
        "/api/v1/patients",
        headers=headers,
        json={
            "external_id": f"R7-P-{uuid.uuid4()}",
            "display_name": "Fictional asthma participant",
            "date_of_birth": "1980-01-01",
            "sex": "female",
        },
    )
    patient_id = patient.json()["id"]
    fact = await api.post(
        f"/api/v1/patients/{patient_id}/facts",
        headers=headers,
        json={
            "catalog_key": "asthma",
            "value": {
                "input_kind": "status",
                "assertion": "present",
                "effective_date": "2026-08-01",
            },
            "expected_patient_updated_at": patient.json()["updated_at"],
        },
    )
    assert fact.status_code == 201, fact.text
    version_ids: list[str] = []
    for index, condition in enumerate(("asthma", "type2_diabetes"), 1):
        trial = await api.post(
            "/api/v1/trials",
            headers=headers,
            json={
                "registry_id": f"R7-{index}-{uuid.uuid4()}",
                "title": f"{condition.replace('_', ' ').title()} study",
                "condition": condition,
            },
        )
        trial_id = trial.json()["id"]
        version = await api.post(
            f"/api/v1/trials/{trial_id}/versions",
            headers=headers,
            json={"version": 1, "status": "draft"},
        )
        version_id = version.json()["id"]
        version_ids.append(version_id)
        for order, (kind, text) in enumerate(
            (
                ("inclusion", f"Adults with {condition.replace('_', ' ')}"),
                ("exclusion", "Pregnancy excludes participation"),
            ),
            1,
        ):
            created = await api.post(
                f"/api/v1/trials/{trial_id}/versions/{version_id}/criteria",
                headers=headers,
                json={
                    "kind": kind,
                    "order": order,
                    "source_text": text,
                    "normalized_rule": (
                        {"op": "present", "fact": f"condition.{condition}"}
                        if kind == "inclusion"
                        else {"op": "present", "fact": "condition.pregnancy"}
                    ),
                },
            )
            assert created.status_code == 201, created.text
        approved = await api.put(
            f"/api/v1/trials/{trial_id}/versions/{version_id}",
            headers=headers,
            json={"version": 1, "status": "approved"},
        )
        assert approved.status_code == 200
    screening = await api.post(
        "/api/v1/screenings",
        headers=headers,
        json={"patient_id": patient_id, "trial_version_id": version_ids[0]},
    )
    assert screening.status_code == 201, screening.text
    return patient_id, screening.json()["patient_snapshot_id"], screening.json()["overall_state"]


async def test_r7_match_persists_complete_candidates_and_delegates_screening(
    api: AsyncClient, email_prefix: str, app: FastAPI
) -> None:
    first = await register(api, f"{email_prefix}-a@example.com")
    second = await register(api, f"{email_prefix}-b@example.com")
    patient_id, snapshot_id, original_state = await setup_snapshot_and_trials(api, first)
    matched = await api.post(
        "/api/v1/eligibility-rag/match",
        headers=first,
        json={"patient_id": patient_id},
    )
    assert matched.status_code == 201, matched.text
    body = matched.json()
    assert body["patient_snapshot_id"] == snapshot_id
    assert body["citation_status"] == "validated"
    assert 1 <= len(body["candidates"]) <= 2
    assert [criterion["order"] for criterion in body["candidates"][0]["criteria"]] == [1, 2]
    assert {criterion["kind"] for criterion in body["candidates"][0]["criteria"]} == {
        "inclusion",
        "exclusion",
    }
    repeated = await api.post(
        "/api/v1/eligibility-rag/match", headers=first, json={"patient_id": patient_id}
    )
    assert repeated.status_code == 201
    assert repeated.json()["id"] != body["id"]
    assert repeated.json()["summaries"] == body["summaries"]
    assert app.state.eligibility_rag.provider.calls == 1
    app.state.eligibility_rag.provider.model = "changed-fixture-model"
    changed_model = await api.post(
        "/api/v1/eligibility-rag/match", headers=first, json={"patient_id": patient_id}
    )
    assert changed_model.status_code == 201
    assert changed_model.json()["model"] == "changed-fixture-model"
    assert app.state.eligibility_rag.provider.calls == 2
    foreign_patient = await api.post(
        "/api/v1/eligibility-rag/match", headers=second, json={"patient_id": patient_id}
    )
    assert foreign_patient.status_code == 404
    hidden = await api.get(f"/api/v1/eligibility-rag/runs/{body['id']}", headers=second)
    assert hidden.status_code == 404
    launched = await api.post(
        f"/api/v1/eligibility-rag/runs/{body['id']}/screen/"
        f"{body['candidates'][0]['trial_version_id']}",
        headers=first,
    )
    assert launched.status_code == 201, launched.text
    assert launched.json()["overall_state"] == original_state
    canonical = await api.get(
        f"/api/v1/screenings/{launched.json()['screening_id']}", headers=first
    )
    assert canonical.status_code == 200
    assert canonical.json()["overall_state"] == original_state


@pytest.mark.parametrize("provider_status", ["invalid", "unavailable"])
async def test_r7_preserves_ranking_when_summaries_fail(
    api: AsyncClient,
    email_prefix: str,
    app: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
    provider_status: str,
) -> None:
    async def failed_summary(
        patient: dict[str, object],
        candidates: list[RankedCandidate],
    ) -> ProviderResult:
        del patient, candidates
        return ProviderResult.model_validate(
            {"status": provider_status, "message": "Fixture failure"}
        )

    monkeypatch.setattr(app.state.eligibility_rag.provider, "summarize", failed_summary)
    headers = await register(api, f"{email_prefix}@example.com")
    patient_id, _, _ = await setup_snapshot_and_trials(api, headers)
    response = await api.post(
        "/api/v1/eligibility-rag/match", headers=headers, json={"patient_id": patient_id}
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["citation_status"] == provider_status
    assert body["summaries"] is None
    assert body["candidates"]
    stored = await api.get(f"/api/v1/eligibility-rag/runs/{body['id']}", headers=headers)
    assert stored.status_code == 200
    assert stored.json()["candidates"] == body["candidates"]
    non_candidate = await api.post(
        f"/api/v1/eligibility-rag/runs/{body['id']}/screen/{uuid.uuid4()}", headers=headers
    )
    assert non_candidate.status_code == 404
