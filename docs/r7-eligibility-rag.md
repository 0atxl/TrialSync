# R7 eligibility-criteria RAG

R7 is a research-assisted discovery layer over TrialSync's owner-scoped, approved trial versions.
It is not an eligibility classifier. Only the existing deterministic screening engine creates
criterion `pass`, `fail`, or `unknown` results and the overall eligibility state.

## Runtime flow

1. The coordinator uses TrialSync's existing patient upload/review workflow or selects an existing
   reviewed patient. `POST /api/v1/eligibility-rag/match` accepts its owned `patient_id` and creates
   or reuses the immutable content-addressed patient snapshot. Existing integrations may instead
   submit an owned `patient_snapshot_id`; exactly one identifier is required.
2. A deterministic local BM25-style retriever implementing LangChain's `BaseRetriever` contract
   ranks approved criterion chunks. Each chunk retains trial-version ID, criterion ID, kind,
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

The current selected path is the direct Google Gemini API, verified on 2026-10-27 with one
fictional asthma patient and both inclusion/exclusion criteria. `gemini-3.5-flash-lite` returned a
schema-valid, citation-valid summary in 2.68 seconds, identifying pregnancy status as missing.
The previously configured `gemini-3.7-flash` exceeded the 30-second request budget on the same
case. Local `.env` and `.env.production` now select `gemini` and `gemini-3.5-flash-lite`; their keys
remain backend-only and ignored by Git. No Geminicon process or browser session is required.

Set `TRIALSYNC_ELIGIBILITY_RAG_PROVIDER=gemini` and provide `GEMINI_API_KEY` to enable summaries.
The default is `disabled`; `TRIALSYNC_GEMINI_MODEL` defaults to `gemini-3.5-flash-lite`. Retrieval top-k,
candidate count, total context characters, and the single request timeout are bounded by the R7
settings in `.env.example`. Transient provider failures receive at most one retry, and rate limits
immediately activate a 30-second in-process cooldown without another request. The timeout is a
total budget across all candidate summaries, retries, and waiting for the single provider
concurrency slot. Ranked retrieval is returned when generation fails or reaches that deadline.
Automated tests use disabled or fake providers and never call external services.
Authentication, missing-worker, and Temporary Chat failures require gateway intervention and are
not retried. TrialSync presents a bounded, actionable message while retaining ranked criteria.

An unchanged request can reuse an already validated summary from the same owner's stored runs.
The patient snapshot, complete candidate payload, corpus checksum, index/retriever/prompt versions,
provider, and model must all match. Failed summaries are never cached as successful results.

For the optional local **Geminicon** (`gemini-web-gateway`), manually start the service in
standalone local mode; no Chrome extension is needed. Verify its `GET /health` response first,
then set `TRIALSYNC_ELIGIBILITY_RAG_PROVIDER=gemini_web_gateway`. A host-run
TrialSync backend uses the default `http://127.0.0.1:8765/v1/chat/completions`; the production
Compose backend uses `http://host.docker.internal:8765/v1/chat/completions`. For Compose, the
gateway must listen on a host interface reachable from Docker. Its endpoint has no authentication,
so restrict it to the local machine/firewall and never expose it publicly. TrialSync sends one
complete candidate at a time, accepts only schema-valid output, validates all criterion citations,
and falls back to ranked local retrieval on gateway failure. Browser profiles, cookies, and login
state remain entirely outside TrialSync.

Start the already installed gateway manually in a separate terminal:

```bash
cd ~/nothing/gemini-web-gateway
GEMINICON_MODE=local npm start
curl http://127.0.0.1:8765/health
```

If health reports `authentication_required`, start it manually with
`GEMINICON_MODE=local HEADLESS=false npm start` and sign in through its standalone browser.
A successful HTTP listener alone does not prove Gemini generation works; health must report a
ready browser/Gemini session and an actual structured-summary request must validate. TrialSync
does not start, stop, configure, or modify the gateway or its browser profile.

The 2026-10-27 live check found that the `minimal` branch can report healthy while completions
return HTTP 502 `temporary_chat_unavailable`, before any prompt is submitted. This is a gateway
Temporary Chat interaction failure, not a schema-validation or TrialSync eligibility failure.
Repair that external service before treating healthy status as proof that RAG generation works.

Then configure a host-run TrialSync backend with:

```dotenv
TRIALSYNC_ELIGIBILITY_RAG_PROVIDER=gemini_web_gateway
TRIALSYNC_GEMINI_WEB_GATEWAY_URL=http://127.0.0.1:8765/v1/chat/completions
TRIALSYNC_GEMINI_WEB_GATEWAY_TIMEOUT_SECONDS=180
```

When TrialSync runs in Compose, use `host.docker.internal` as shown in
`.env.production.example` and manually bind the gateway to a host interface reachable by Docker.
A gateway bound only to host `127.0.0.1` is not reachable through Docker's host-gateway address.
Compose takes the provider and endpoint from `.env.production` without forcing a provider override.
Do not enable its `LOG_CONTENT` option because R7 prompts contain the approved synthetic patient summary.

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

Visual review uses only mocked responses for this route, without a running backend or live
provider. It covers light/dark themes, desktop/narrow layouts, long text, keyboard focus,
reduced motion, and initial/loading/empty/no-match/error/degraded states.

Focused checks (use a migrated, isolated `TEST_DATABASE_URL` for the API file):

```bash
backend/.venv/bin/python -m pytest backend/tests/research/test_r7_retrieval.py backend/tests/research/test_r7_api.py -q
npm --prefix web test -- --run src/test/research-pages.test.tsx
```
