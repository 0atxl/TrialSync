# Trial discovery and cited summaries

Trial discovery runs over TrialSync's owner-scoped, approved trial versions.
It is not an eligibility classifier. Only the existing deterministic screening engine creates
criterion `pass`, `fail`, or `unknown` results and the overall eligibility state.

## Runtime flow

1. The coordinator uses TrialSync's existing patient upload/review workflow or selects an existing
   reviewed patient. `POST /api/v1/eligibility-rag/match` accepts its owned `patient_id` and creates
   or reuses the immutable content-addressed patient snapshot. Existing integrations may instead
   submit an owned `patient_snapshot_id`; exactly one identifier is required.
2. A deterministic local BM25-style retriever implementing LangChain's `BaseRetriever` contract
   ranks approved criterion chunks. Only present facts supply clinical query terms. The summary receives all assertions, including absent and unknown facts. Each chunk retains trial-version ID, criterion ID, kind,
   ordered source text, checksum, and index version.
3. Matches are aggregated by trial version. Every bounded candidate is then expanded from the
   database to its complete ordered approved criteria set. A candidate is never partially sent to
   Gemini; the candidate count is reduced or the request returns `RAG_CONTEXT_BOUND_EXCEEDED`.
4. Gemini receives only the approved patient summary, complete bounded criteria, and exact IDs.
   Each bounded candidate is summarized separately to prevent cross-trial citation mixing, then
   application code validates candidate coverage and every item citation. Invalid prose is not
   persisted or presented as a validated summary.
5. `POST /api/v1/eligibility-rag/runs/{run_id}/screen/{trial_version_id}` delegates to the existing
   single-screening service and returns the canonical screening ID. The frontend opens that saved
   screening, where the existing eligibility-report PDF can be downloaded.

Runs are owner scoped and store the patient snapshot, corpus/index/retriever versions, ranked
candidates and matches, validated summaries (if any), citation status, provider/model/prompt
metadata, and timestamp. Provider reasoning and raw payloads are neither logged nor stored.

## Configuration and degraded behavior

TrialSync calls Google directly using Gemini 3.5 Flash-Lite. Groq extraction and chat are independent.

Set `TRIALSYNC_ELIGIBILITY_RAG_PROVIDER=gemini` and provide `GEMINI_API_KEY` to enable summaries.
The default is `disabled`; `TRIALSYNC_GEMINI_MODEL` defaults to `gemini-3.5-flash-lite`. Retrieval top-k,
candidate count, total context characters, and the single request timeout are bounded by the R7
settings in `.env.example`. Transient provider failures receive at most one retry, and rate limits
immediately activate a 30-second in-process cooldown without another request. The timeout is a
total budget across all candidate summaries, retries, and waiting for the single provider
concurrency slot. Ranked retrieval is returned when generation fails or reaches that deadline.
Automated tests use disabled or fake providers and never call external services.
An unchanged request can reuse an already validated summary from the same owner's stored runs.
The patient snapshot, complete candidate payload, corpus checksum, index/retriever/prompt versions,
provider, and model must all match. Failed summaries are never cached as successful results.

## Synthetic evaluation

Run `PYTHONPATH=backend/src backend/.venv/bin/python backend/research/evaluate_r7.py`. The frozen
fixture is `backend/evaluation/r7_synthetic.json`, and the checked report is
`backend/research/reports/r7_evaluation.json`. Its seven queries use the exact runtime candidate
ranking and complete-criteria expansion function to measure Recall@2, mean reciprocal rank,
criterion recall, determinism, expansion coverage, and no-match behavior. Five authored summary
contract cases measure valid-output acceptance and fabricated/cross-trial/missing citation and
invalid-schema rejection. Fixture validity rates include deliberately invalid inputs; they are not
provider generation success rates. Citation IDs alone do not establish factual grounding.

Live-generation grounded-claim precision and unsupported-claim count are explicitly `null` until
measured against actual generated summaries; the offline evaluator does not invent those results.
All fixtures are fictional academic evaluation, not clinical validation.

## Trial discovery workspace

The page uses the shared research navigation, patient-entry actions, state messages, buttons,
and theme tokens. Desktop results have a ranked shortlist beside one selected trial; narrow
layouts stack the same content. The review pane groups recorded matches, possible conflicts,
and missing information without presenting generated prose as a screening decision.

Complete criteria start collapsed. A summary citation or related-criterion link opens the
criteria and moves keyboard focus to the cited row. Screening remains the next action and opens
the existing saved result. Selection controls are disabled during launch, and a failed launch
keeps the reviewed trial available for retry. Model and run metadata share one Technical details
disclosure. Changing patients clears the previous shortlist and summary.

For visual review, check light/dark themes, desktop/narrow layouts, long text, keyboard focus,
reduced motion, and initial/loading/empty/no-match/error/degraded states.

Focused checks (use a migrated, isolated `TEST_DATABASE_URL` for the API file):

```bash
backend/.venv/bin/python -m pytest backend/tests/research/test_r7_retrieval.py backend/tests/research/test_r7_api.py -q
npm --prefix web test -- --run src/test/research-pages.test.tsx
```
