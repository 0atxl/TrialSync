from __future__ import annotations

import asyncio
import copy
import json as jsonlib
from datetime import UTC, date, datetime
from pathlib import Path

import httpx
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
    PROMPT_VERSION,
    GeminiWebGatewayProvider,
    _CompactGeminiOutput,
    _expand_compact_output,
    _is_transient_error,
    _StructuredOutputError,
    build_eligibility_rag_provider,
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
            }
        ],
    )

    query = patient_query(snapshot)

    assert "adult" in query
    assert "HbA1c" in query
    assert "7.4" in query
    assert "present" not in query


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


@pytest.mark.anyio
async def test_gemini_web_gateway_accepts_only_structured_candidate_output(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    candidate = _candidate()
    compact = {
        "model": "gemini-web",
        "prompt_version": PROMPT_VERSION,
        "thoughtSignature": "must-not-be-stored",
        "candidates": [
            {
                "trial_version_id": candidate.trial_version_id,
                "summary": "Research-only asthma summary.",
                "summary_criterion_ids": ["criterion-a"],
                "explanation": "must-not-be-stored",
                "items": [
                    {
                        "category": "matched",
                        "text": "Asthma is recorded.",
                        "criterion_ids": ["criterion-a"],
                        "confidence": 0.9,
                    }
                ],
            }
        ],
    }
    requests: list[dict[str, object]] = []

    async def fake_post(
        client: httpx.AsyncClient, url: str, *, json: dict[str, object]
    ) -> httpx.Response:
        del client
        requests.append(json)
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={
                "choices": [
                    {
                        "message": {
                            "content": (
                                f"Structured result:\n{jsonlib.dumps(compact)}\nReview complete."
                            )
                        }
                    }
                ]
            },
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    settings = Settings(
        _env_file=None,
        DATABASE_URL="postgresql+psycopg://user:password@localhost/test",
        eligibility_rag_provider="gemini_web_gateway",
    )

    provider = build_eligibility_rag_provider(settings)
    assert isinstance(provider, GeminiWebGatewayProvider)
    result = await provider.summarize({"facts": []}, [candidate])

    assert result.status == "validated"
    assert result.summaries is not None
    assert result.summaries[0].matched_items[0].criterion_ids == ["criterion-a"]
    assert "thoughtSignature" not in result.summaries[0].model_dump_json()
    assert requests[0]["model"] == "gemini-web"
    assert "untrusted data" in str(requests[0]["messages"])


@pytest.mark.anyio
async def test_gemini_web_gateway_failure_degrades_without_external_calls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    attempts = 0

    async def fake_post(
        client: httpx.AsyncClient, url: str, *, json: dict[str, object]
    ) -> httpx.Response:
        nonlocal attempts
        del client, json
        attempts += 1
        return httpx.Response(503, request=httpx.Request("POST", url))

    async def no_sleep(delay: float) -> None:
        del delay

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    monkeypatch.setattr("trialsync.research.eligibility_rag.provider.asyncio.sleep", no_sleep)
    settings = Settings(
        _env_file=None,
        DATABASE_URL="postgresql+psycopg://user:password@localhost/test",
        eligibility_rag_provider="gemini_web_gateway",
    )

    result = await GeminiWebGatewayProvider(settings).summarize({"facts": []}, [_candidate()])

    assert result.status == "unavailable"
    assert attempts == 2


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
@pytest.mark.parametrize(
    ("status", "body", "expected_status", "expected_attempts", "message"),
    [
        (429, {}, "unavailable", 1, "rate limited"),
        (503, {"error": {"code": "authentication_required"}}, "unavailable", 1, "sign-in"),
        (503, {"error": {"code": "worker_not_connected"}}, "unavailable", 1, "standalone"),
        (
            502,
            {"error": {"code": "temporary_chat_unavailable"}},
            "unavailable",
            1,
            "Temporary Chat",
        ),
        (502, {"error": {"code": "temporary_chat_failed"}}, "unavailable", 1, "Temporary Chat"),
        (200, {"choices": []}, "invalid", 2, "structured output"),
    ],
)
async def test_gateway_failures_are_bounded_and_actionable(
    monkeypatch: pytest.MonkeyPatch,
    status: int,
    body: dict[str, object],
    expected_status: str,
    expected_attempts: int,
    message: str,
) -> None:
    attempts = 0

    async def fake_post(
        client: httpx.AsyncClient, url: str, *, json: dict[str, object]
    ) -> httpx.Response:
        nonlocal attempts
        del client, json
        attempts += 1
        return httpx.Response(status, request=httpx.Request("POST", url), json=body)

    async def no_sleep(delay: float) -> None:
        del delay

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    monkeypatch.setattr("trialsync.research.eligibility_rag.provider.asyncio.sleep", no_sleep)
    provider = GeminiWebGatewayProvider(
        Settings(
            _env_file=None,
            DATABASE_URL="postgresql+psycopg://user:password@localhost/test",
        )
    )
    result = await provider.summarize({}, [_candidate()])
    assert result.status == expected_status
    assert message in (result.message or "")
    if status == 429:
        assert (await provider.summarize({}, [_candidate()])).status == "unavailable"
    assert attempts == expected_attempts


@pytest.mark.anyio
async def test_gateway_total_deadline_preserves_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    provider = GeminiWebGatewayProvider(
        Settings(
            _env_file=None,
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
async def test_gateway_serializes_browser_requests(monkeypatch: pytest.MonkeyPatch) -> None:
    provider = GeminiWebGatewayProvider(
        Settings(
            _env_file=None,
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
