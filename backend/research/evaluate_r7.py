from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from trialsync.research.eligibility_rag.contracts import (
    CandidateSummary,
    CriterionChunk,
    ProviderResult,
)
from trialsync.research.eligibility_rag.provider import PROMPT_VERSION
from trialsync.research.eligibility_rag.retriever import INDEX_VERSION, RETRIEVER_VERSION
from trialsync.research.eligibility_rag.service import rank_candidates, validate_provider_result

ROOT = Path(__file__).parents[1]
FIXTURE = ROOT / "evaluation" / "r7_synthetic.json"
REPORT = Path(__file__).parent / "reports" / "r7_evaluation.json"


def evaluate(payload: dict[str, Any], *, k: int = 2) -> dict[str, object]:
    chunks = [
        CriterionChunk(
            trial_version_id=item["trial_version_id"],
            trial_id=item["trial_version_id"],
            trial_title=item["trial_version_id"],
            registry_id=item["trial_version_id"],
            criterion_id=item["criterion_id"],
            kind=item["kind"],
            order=item["order"],
            source_text=item["text"],
            checksum=hashlib.sha256(item["text"].encode()).hexdigest(),
            index_version=INDEX_VERSION,
        )
        for item in payload["criteria"]
    ]
    recalls: list[float] = []
    reciprocal_ranks: list[float] = []
    criterion_recalls: list[float] = []
    expansion_checks: list[bool] = []
    deterministic_checks: list[bool] = []
    no_match_checks: list[bool] = []
    for query in payload["queries"]:
        candidates = rank_candidates(
            chunks,
            query["text"],
            retrieval_top_k=20,
            max_candidates=k,
            max_context_chars=30_000,
            patient={},
        )
        repeated = rank_candidates(
            chunks,
            query["text"],
            retrieval_top_k=20,
            max_candidates=k,
            max_context_chars=30_000,
            patient={},
        )
        deterministic_checks.append(candidates == repeated)
        ranked_trials = [candidate.trial_version_id for candidate in candidates]
        expected_trials = set(query["expected_trial_versions"])
        if expected_trials:
            recalls.append(len(expected_trials.intersection(ranked_trials)) / len(expected_trials))
            first_rank = next(
                (index for index, value in enumerate(ranked_trials, 1) if value in expected_trials),
                0,
            )
            reciprocal_ranks.append(1 / first_rank if first_rank else 0)
            retrieved_criteria = {
                item.criterion_id for candidate in candidates for item in candidate.matched_criteria
            }
            expected_criteria = set(query["expected_criteria"])
            criterion_recalls.append(
                len(expected_criteria.intersection(retrieved_criteria)) / len(expected_criteria)
            )
        else:
            no_match_checks.append(not candidates)
        for candidate in candidates:
            expected = sorted(
                (chunk for chunk in chunks if chunk.trial_version_id == candidate.trial_version_id),
                key=lambda chunk: chunk.order,
            )
            expansion_checks.append(candidate.criteria == expected)

    schema_valid = 0
    citation_valid = 0
    contract_checks: list[bool] = []
    for case in payload["summary_cases"]:
        case_candidates = rank_candidates(
            [chunk for chunk in chunks if chunk.trial_version_id == case["trial_version_id"]],
            case["query"],
            retrieval_top_k=20,
            max_candidates=1,
            max_context_chars=30_000,
            patient={},
        )
        try:
            summary = CandidateSummary(
                trial_version_id=case["trial_version_id"],
                summary=case["text"],
                summary_criterion_ids=case["criterion_ids"],
                matched_items=[],
                conflicting_items=[],
                missing_information_items=[],
                model="fixture-provider",
                prompt_version=PROMPT_VERSION,
            )
            schema_valid += 1
            result = validate_provider_result(
                ProviderResult(status="validated", summaries=[summary]), case_candidates
            )
            valid = result.status == "validated"
            citation_valid += int(valid)
        except ValidationError:
            valid = False
        contract_checks.append(valid == case["expected_valid"])

    return {
        "evaluation_version": payload["version"],
        "dataset_notice": payload["notice"],
        "retriever_version": RETRIEVER_VERSION,
        "query_count": len(payload["queries"]),
        f"trial_recall_at_{k}": sum(recalls) / len(recalls),
        "mean_reciprocal_rank": sum(reciprocal_ranks) / len(reciprocal_ranks),
        "criterion_recall": sum(criterion_recalls) / len(criterion_recalls),
        "complete_criteria_expansion_coverage": sum(expansion_checks) / len(expansion_checks),
        "retrieval_determinism_rate": sum(deterministic_checks) / len(deterministic_checks),
        "no_match_accuracy": sum(no_match_checks) / len(no_match_checks),
        "summary_contract_case_count": len(contract_checks),
        "summary_contract_accuracy": sum(contract_checks) / len(contract_checks),
        "fixture_schema_validity_rate": schema_valid / len(contract_checks),
        "fixture_citation_validity_rate": citation_valid / schema_valid,
        "summary_evaluation_source": "Authored contract fixtures, not live generation.",
        "grounded_claim_precision": None,
        "unsupported_claim_count": None,
        "generation_grounding_note": "Not measured by offline contract fixtures.",
    }


def main() -> None:
    payload = json.loads(FIXTURE.read_text())
    report = evaluate(payload)
    REPORT.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    print(json.dumps(report, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
