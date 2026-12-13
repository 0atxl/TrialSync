from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class SummaryItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, max_length=600)
    criterion_ids: list[str] = Field(min_length=1, max_length=20)


class CandidateSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    trial_version_id: str
    summary: str = Field(min_length=1, max_length=1200)
    summary_criterion_ids: list[str] = Field(min_length=1, max_length=20)
    matched_items: list[SummaryItem] = Field(max_length=20)
    conflicting_items: list[SummaryItem] = Field(max_length=20)
    missing_information_items: list[SummaryItem] = Field(max_length=20)
    model: str
    prompt_version: str


class GeminiOutput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    candidates: list[CandidateSummary] = Field(max_length=10)


class CriterionChunk(BaseModel):
    trial_version_id: str
    trial_id: str
    trial_title: str
    registry_id: str
    criterion_id: str
    kind: Literal["inclusion", "exclusion"]
    order: int
    source_text: str
    checksum: str
    index_version: str


class RankedCandidate(BaseModel):
    rank: int
    trial_version_id: str
    trial_id: str
    trial_title: str
    registry_id: str
    retrieval_score: float
    matched_criteria: list[CriterionChunk]
    criteria: list[CriterionChunk]


class ProviderResult(BaseModel):
    status: Literal["validated", "invalid", "unavailable"]
    summaries: list[CandidateSummary] | None = None
    message: str | None = None
