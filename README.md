# TrialSync

TrialSync is an academic workspace for patient–trial matching and dropout prediction.
Review patient records and trial criteria, discover relevant trials, and inspect the evidence
behind every screening. Deterministic rules produce the eligibility result. Research tools
add dropout estimates, cohort comparisons, and cited trial summaries.

The project uses synthetic research data. It has no clinical validation.

## Prerequisites

- Python 3.12 (tested)
- Node.js 20.19 or newer and npm
- Docker Engine with Docker Compose
- Tesseract OCR and Poppler (`tesseract-ocr` and `poppler-utils` on Debian/Ubuntu)

## First-time setup

Run these commands from the repository root:

```bash
cp .env.example .env
```

The copied values are local placeholders. Change `POSTGRES_PASSWORD`, the matching password inside `DATABASE_URL`, and `TRIALSYNC_AUTH_SECRET` if this database is accessible beyond your machine. The auth secret must contain at least 32 characters.

Start PostgreSQL and wait for its health check:

```bash
docker compose config --quiet
docker compose up -d --wait db
```

Create the backend environment, install the pinned project dependencies, and apply migrations:

```bash
python3 -m venv backend/.venv
backend/.venv/bin/python -m pip install --upgrade pip
backend/.venv/bin/python -m pip install -e './backend[dev,research,research-r6,research-risk]'
backend/.venv/bin/alembic -c backend/alembic.ini upgrade head
```

Install the frontend dependencies from the checked-in lockfile:

```bash
npm --prefix web ci
```

## Run locally

Use two terminals from the repository root.

Backend:

```bash
backend/.venv/bin/uvicorn trialsync.main:create_app --factory --app-dir backend/src --reload
```

Frontend:

```bash
npm --prefix web run dev
```

Open `http://localhost:5173` (or `http://127.0.0.1:5173`). The API documentation is at `http://localhost:8000/docs`. Health endpoints are:

- `GET http://localhost:8000/health/live` — process liveness only.
- `GET http://localhost:8000/health/ready` — database connectivity and migration status.

The browser API base URL comes from `VITE_API_BASE_URL` in the root `.env`; backend settings come from `DATABASE_URL` and `TRIALSYNC_*` variables. No credentials belong in Git.

## Current capabilities

The current workspace supports the evidence-backed matching workflow:

- Match a patient against trial criteria and inspect the evidence behind every result.
- Identify missing facts that block a confident match and preserve immutable screening evidence.
- Review imported synthetic text or PDFs before approving structured facts and criteria.
- Ask evidence-grounded questions about one stored screening without changing its outcome.
- Download a canonical, provider-free PDF report for any saved screening; it is assembled from
  the stored snapshot, approved trial version, and persisted criterion evaluations.

## Research tools

- **Trial discovery** ranks approved criteria locally with LangChain and BM25.
  To enable cited summaries, set `TRIALSYNC_ELIGIBILITY_RAG_PROVIDER=gemini` and
  `GEMINI_API_KEY` in the backend environment. The direct Google API uses
  `gemini-3.5-flash-lite`. If generation fails, the shortlist and deterministic screening
  stay available. Groq handles document extraction and screening chat separately.
  See [Trial discovery](docs/r7-eligibility-rag.md).
- **Dropout prediction** uses the day-30 snapshot and the checksum-verified
  `dropout-xgboost-06-v1` model to estimate day-90 risk. See the
  [dataset](docs/nemo-dropout-dataset-generation.md), [model comparison](docs/r4-dropout-model-experiment.md)
  and [runtime contract](docs/r5-risk-backend.md). The validation comparison and active
  model use different datasets.
- **Cohort Atlas** projects saved screenings onto a fixed 750-member reference cohort.
  DBSCAN provides group context and FAISS finds similar records. See the
  [cohort methodology](docs/r6-cohort-analysis.md) and [data map](docs/research-analysis-data-map.md).

For local research inference, install `./backend[research-runtime,research-risk]` in the backend
environment and configure the artifact locations and active versions described in
[the integration contract](docs/research-integration-contract.md). Research results never change
the screening decision.

## Production deployment

The development `compose.yaml` intentionally runs only PostgreSQL. The full
production stack is defined in `compose.prod.yaml`: Nginx serves the compiled
frontend and proxies the API at the same origin, PostgreSQL remains private to
Compose, and only `127.0.0.1:8081` is published for Cloudflare Tunnel. See
[`agent-docs/DEPLOYMENT.md`](agent-docs/DEPLOYMENT.md) for first deployment, migrations, backup,
restore, upgrades, and the required `trialsync.atuls.me` tunnel origin.

GitHub Actions CI is defined in `.github/workflows/ci.yml` and runs the same backend/frontend
verification gate plus credential-free container builds. Automated CD is intentionally deferred;
manual deployment remains `git pull --ff-only` followed by the health-checked Compose rollout.

## Core workflow

1. Register a demo account at `/register` or sign in at `/login`.
2. Search patient records at `/patients` or use **Add patient**, choose manual entry or document import, and review the profile and clinical details before saving.
3. Search trials at `/trials` or use **Add trial**, choose manual entry or document import, and review inclusion and exclusion criteria before saving.

All patient and trial queries are scoped to the authenticated owner. List endpoints are intentionally limited to 100 records for the semester demo. Only synthetic data may be entered.

Patient and trial references are generated by the server when `external_id` or
`registry_id` is omitted. An exact case-insensitive patient-name match returns
`PATIENT_NAME_REVIEW_REQUIRED`; resubmit with `confirm_duplicate_name: true` only
after confirming it represents a distinct synthetic person. Detail pages provide
confirmed delete actions. Patient deletion preserves immutable screening snapshots,
while trials referenced by screening history remain protected from deletion.

## Deterministic eligibility engine

The pure package at `backend/src/trialsync/domain` evaluates immutable typed inputs without importing FastAPI, SQLAlchemy, PostgreSQL drivers, hosted providers, ML packages, or the system clock. Callers supply the screening date explicitly:

```python
from trialsync.domain import screen

result = screen(patient_snapshot, approved_trial_version, screening_context)
```

The versioned `1.0` rule DSL supports:

- `and`, `or`, and `not` with three-valued logic.
- `present`, `absent`, `concept_is`, and `concept_in`.
- `eq`, `lt`, `lte`, `gt`, `gte`, and inclusive `between` comparisons.
- `current` and `within_before` temporal wrappers.
- `latest` and `any` numeric selection.

Missing, stale, conflicting, unsupported, or unit-incompatible evidence returns `unknown`; it never silently passes. Inclusion and exclusion criteria share the same raw truth evaluation but convert truth to results according to criterion kind. Any required failure produces `likely_ineligible`, all required passes produce `potentially_eligible`, and every other required-result combination produces `needs_review`.

The API uses JSON bearer-token authentication:

```text
POST /api/v1/auth/register
POST /api/v1/auth/login
GET  /api/v1/auth/me

GET                /api/v1/overview

GET|POST           /api/v1/patients
GET|PATCH|DELETE   /api/v1/patients/{patient_id}
GET                /api/v1/patient-fact-catalog
GET                /api/v1/patient-fact-catalog/suggestions
GET                /api/v1/patients/{patient_id}/activity
GET|POST           /api/v1/clinical-concepts
GET                /api/v1/clinical-concepts/suggestions
PATCH              /api/v1/clinical-concepts/{concept_id}
POST               /api/v1/clinical-concepts/{concept_id}/retire
POST               /api/v1/clinical-concepts/{concept_id}/restore
POST               /api/v1/patients/{patient_id}/facts
PATCH|DELETE       /api/v1/patients/{patient_id}/facts/{fact_id}
POST               /api/v1/patients/{patient_id}/facts/{fact_id}/restore
POST               /api/v1/patients/{patient_id}/unsupported-details
PATCH|DELETE       /api/v1/patients/{patient_id}/unsupported-details/{detail_id}

GET|POST           /api/v1/trials
GET|PATCH|DELETE   /api/v1/trials/{trial_id}
POST               /api/v1/trials/{trial_id}/versions
POST               /api/v1/trials/{trial_id}/versions/draft
PUT|DELETE         /api/v1/trials/{trial_id}/versions/{version_id}
POST               /api/v1/trials/{trial_id}/versions/{version_id}/criteria
POST               /api/v1/trials/{trial_id}/versions/{version_id}/guided-criteria
PUT                /api/v1/trials/{trial_id}/versions/{version_id}/guided-criteria/{criterion_id}
POST               /api/v1/trials/{trial_id}/versions/{version_id}/unsupported-criteria
PUT|DELETE         /api/v1/trials/{trial_id}/versions/{version_id}/criteria/{criterion_id}

POST               /api/v1/screenings
GET                /api/v1/screenings[?patient_id=&trial_id=]
GET                /api/v1/screenings/{screening_id}
GET                /api/v1/screenings/{screening_id}/report.pdf
POST               /api/v1/screening-batches
GET                /api/v1/screening-batches
GET                /api/v1/screening-batches/{batch_id}

POST               /api/v1/imports
GET|PUT|DELETE     /api/v1/imports/{import_id}
POST               /api/v1/imports/{import_id}/approve

GET                /api/v1/screenings/{screening_id}/conversation
POST               /api/v1/screenings/{screening_id}/conversation/messages
DELETE             /api/v1/screenings/{screening_id}/conversation
```

The authenticated patient-fact catalog is a PostgreSQL-backed semantic source for
routine clinical-detail and trial-criterion entry. It is seeded with the demo
catalog during migration and returned to the client for searchable, dynamic
controls rather than being hard-coded into either form. Fact creation accepts a catalog key plus a tagged
`status`, `pregnancy_status`, or `numeric` value; fact updates accept the tagged
value and the loaded fact revision. The server derives canonical concept codes,
fact types, fixed units, and source labels rather than accepting those fields
from the routine client. Details that are not in the catalog can be retained as
separate review items, but they are never patient facts or screening evidence.
Pregnancy status is also checked against the recorded biological sex: a Male and
Pregnant combination is blocked by the API, while Pregnant with biological sex
not recorded is allowed with a review warning. Patient reads expose stable
`consistency_issues` so legacy conflicts remain visible and resolvable; TrialSync
never infers pregnancy absence or rewrites either value automatically.

See [Clinical Catalog Management](agent-docs/clinical-catalog-management.md) for
the database schema, administrator lifecycle, optional condition/RxNorm/LOINC suggestions,
configuration, safety boundaries, and the staged follow-up plan.

The trial workspace likewise uses the same catalog for guided demographic,
condition, medication, and observation criteria. Routine users work with one
current protocol: **Edit criteria**, make the changes, then **Save protocol**.
The implementation retains immutable internal copies so saved screenings stay
reproducible, but it does not expose draft, revision, ordering, or protocol-history
controls in routine UI. Unsupported criterion wording can be saved for mapping
review, but blocks saving until it is mapped to a supported rule or removed.
Every rule is also recursively validated against the active catalog at criterion
save, import review, and version approval boundaries. Misspelled operators,
unknown fact paths, incompatible units, malformed nested expressions, and
unsupported fact types return a structured validation error rather than becoming
an approved rule. Screening execution still treats invalid or unsupported rules
as `unknown` defensively, and the screening UI distinguishes that trial
configuration problem from missing patient evidence.

## Saved screening history

`POST /api/v1/screenings` accepts a user-owned `patient_id`, an approved
`trial_version_id`, and an optional ISO screening date. It creates or reuses an
immutable patient snapshot, runs the same deterministic engine, and stores every
criterion result, evidence reference, rejected evidence item, missing-information
requirement, and version field in one transaction.

Deleting a patient after screening detaches the identity record but keeps its
immutable snapshot and screening history. A trial referenced by a saved screening
cannot be deleted. Editing current patient or trial labels never rewrites a stored
criterion outcome.

`GET /api/v1/screenings` remains owner-scoped and returns the latest 100 matching records. Optional
`patient_id` and `trial_id` filters support reliable related-screening sections on record details;
the response shape is unchanged.

`POST /api/v1/screening-batches` accepts unique or repeated current `patient_ids`
or existing `patient_snapshot_ids`, plus approved `trial_version_ids`. Current
patients are snapshotted transactionally before screening. IDs are deduplicated before
the configured limits are checked (50 snapshots, 10 trial versions, and 500 pairs).
The bounded Cartesian product runs synchronously with one screening date and one
engine version, and the whole batch rolls back on unexpected persistence failure.
The response includes state totals, the total unknown-criterion count, and a normal
evidence-backed screening ID for every matrix cell.

## Screening workspace

After creating structured synthetic patients and approving a trial version, use the
workspace dashboard to run a single screening. The result page leads with patient and trial names
and the unchanged deterministic eligibility result. Complete criteria are grouped into not-met,
review, and satisfied evidence, while engine and rule metadata are available through **Technical
details**. **Download report** produces a canonical PDF from that
same saved screening; it does not call an LLM or recalculate eligibility. The PDF
includes report schema/template versions and a generation timestamp, so the source
screening remains the authority while the downloaded artifact is easy to identify.

`/screenings` provides searchable, filterable history. `/batches/new` lists all
current patients and all trials, clearly disabling trials that have no approved
version. It previews the bounded Cartesian pair count and creates a synchronous
batch. Each batch matrix cell links back to the ordinary evidence-rich screening
detail page.

## Reviewed imports

Patient and trial list pages link to a review-first import flow for pasted text and
PDFs. Pasted text is limited to 1 MB and PDFs to 5 MB/10 pages. Encrypted,
malformed, empty, and wrong-type PDFs are rejected with explicit error codes. When a
PDF has insufficient embedded text, TrialSync rasterizes it locally and uses
Tesseract OCR (`tesseract-ocr` plus Poppler's `pdftoppm`) with bounded per-page and
whole-document timeouts. OCR text is visibly labelled in the review UI, retains
page-local provenance, and remains unapproved candidate data; poor scans fail
explicitly and manual entry remains available.

Deterministic parsing proposes profile fields, patient facts, trial criteria, and a
small supported subset of rule structures. Every candidate remains editable and
unapproved, with page and character-span provenance, until the authenticated owner
explicitly approves the review. Patient candidates are matched against the same active
clinical catalog used by manual entry: canonical concepts and fixed units are applied
only after review, while unmatched or incomplete candidates become review-only
unsupported details with visible warnings rather than screening evidence. Patient
approval creates current structured facts and patient activity events.
Trial approval opens the current criteria for editing and then saves the protocol
through the same simple workflow used by manual authoring. Unsupported criterion prose stays visible for manual review
and is never silently converted into an eligibility rule. Hosted NLP remains
optional review assistance and cannot approve or change the deterministic rule.

## Bounded NLP and explanation conversation

Reviewed import uses Groq-assisted extraction by default (`TRIALSYNC_EXTRACTION_PROVIDER=groq`).
With a configured `GROQ_API_KEY`, Groq may propose schema-validated patient facts or
trial criteria from deterministic or local-OCR source text; every proposal must retain an
exact verified source quotation and remains unapproved until human review. Timeout,
rate-limit, invalid-schema, or provider failures fall back visibly to deterministic
candidates and record the provider transition in review metadata.

Saved screening details include a short explanation conversation scoped to that one
authenticated result. The server reloads authoritative evaluations every turn,
validates criterion/evaluation/evidence citations, persists at most the latest 10
messages, and supports chat-only clearing. Previous messages are continuity context,
never patient facts or screening evidence. Advice, diagnosis, enrollment guidance,
cross-record requests, unsupported questions, and prompt injection fail safely.
Canonical explanations and deterministic screening remain available during every
provider failure and cannot be modified through the assistant.

The conversation UI keeps a stable internally scrolling transcript, shows the submitted
question and an accessible typing indicator immediately, and supports Enter to send or
Shift+Enter for a new line. Suggestions are evenly arranged, locally deduplicated, and
topic-bounded. Focus returns to the composer after a response or recoverable error;
citation links focus the referenced criterion and provide a visible route back to the
assistant. Confirmed provider failures preserve the question and expose an explicit retry;
ambiguous connection failures require reloading history first to avoid duplicate
persistence. Server logs
record privacy-safe chat latency, provider/model/prompt version, validation outcome, answer
state, and citation count without recording question text, document text, raw provider
payloads, or secrets.

The default hosted model is configurable through `TRIALSYNC_GROQ_MODEL`. As verified
in the official [Groq supported-model list](https://console.groq.com/docs/models) and
[structured-output guide](https://console.groq.com/docs/structured-outputs) on
2026-07-29, `openai/gpt-oss-20b` is a production model supporting strict JSON-schema
output. Set `TRIALSYNC_EXTRACTION_PROVIDER` to `auto`, `rule_based`, `groq`, or
`disabled`; set `TRIALSYNC_SCREENING_CHAT_PROVIDER` to `auto`, `canonical`, `groq`,
or `disabled`. Never send real patient data. The held-out synthetic evaluation and
its live-provider limitations are documented in
`backend/evaluation/PHASE7_EVALUATION.md`.

Patient and trial entry search the supported catalog and live terminology sources from the same
field. Condition suggestions use NLM Clinical Tables, medication suggestions use RxNav's active
approximate-match API, and observation suggestions use LOINC's Search API when
`TRIALSYNC_LOINC_USERNAME` and `TRIALSYNC_LOINC_PASSWORD` are configured. A free LOINC website
login supplies those two values; there is no separate API key for this Search API integration.
LOINC uses HTTP Basic Authentication and currently describes the Search API as a pilot, so the app
treats all external sources as best-effort lookup only. See the official
[LOINC API authentication guidance](https://loinc.org/kb/api/auth). An external patient match can
be retained as a record-only review item, while an external trial match remains unresolved until
it is mapped to a supported screening concept. Neither changes deterministic screening logic.
Selecting a new match opens a compact category/unit setup dialog. Catalog administrators can
explicitly add it to the supported catalog there and continue directly into the normal value or
criterion editor; routine users retain the review-only path. Set
`TRIALSYNC_TERMINOLOGY_SUGGESTIONS_ENABLED=false` to disable
external lookup entirely.

## Admin workspace

After migrating a local development database, run:

```bash
make seed
```

For a development instance running entirely in Compose, run
`docker compose --env-file .env.production -f compose.prod.yaml exec backend python -m trialsync.demo seed`.
The command creates one catalog administrator, 20 patients, 15 approved trials and 300 screenings.
It leaves an existing admin workspace and all other accounts untouched. Production mode disables seeding.

Sign in as `admin@trialsync.example` with `AdminWorkspace2026!`.
On localhost, **Fill admin login** fills both fields for the seeded account. Vite development
and Compose builds with `TRIALSYNC_ENVIRONMENT=development` include these public fixture
credentials. Use a production build for shared deployments.

Open **Catalog administration** from the account menu to search by name, code, unit or guidance.
Use **Add term** to look up a condition, medication or lab result. **Edit** changes the display
name, entry guidance or trial availability. Filter by **Retired** to restore a term. Retiring a concept only
stops new entry; it never rewrites saved facts, criteria, or screening evidence.

The `/help` route summarizes the supported workflow, data boundary, and keyboard
shortcuts. Reproduce the machine-readable measurements with `make evaluate`; the
detailed results and live-provider limitations are in
`backend/evaluation/PHASE8_EVALUATION.md`. Extraction measurements describe
reviewable candidate structures, never eligibility confidence.

Browser tests use system Chromium and ports 8002 and 5175. Test preparation restores a separate
browser fixture account and creates a machine-readable PDF under `/tmp`. Gemini and Groq are
disabled for these tests.

## Verification

Run verification against a separate disposable PostgreSQL database. Set `TEST_DATABASE_URL`
to its SQLAlchemy URL (`postgresql+psycopg://…`). Both migrations and the browser fixtures
must target that same test database. Run the commands from the repository root.

```bash
DATABASE_URL="${TEST_DATABASE_URL:?Set an isolated test URL}" TRIALSYNC_ENVIRONMENT=test make verify
DATABASE_URL="${TEST_DATABASE_URL:?Set an isolated test URL}" TRIALSYNC_ENVIRONMENT=test make test-e2e
make audit
```

`make verify-backend` and `make verify-frontend` provide narrower full-suite gates.
`make audit` checks installed Python packages and the locked npm tree against current
advisory data, so it requires network access.

See [dependency exceptions](agent-docs/dependency-security-exceptions.md) for the bounded audit exception.

The backend import is intentionally side-effect free: it does not connect to PostgreSQL, create tables, or load models. Schema changes are made only through Alembic.

## License

TrialSync is available under the [MIT License](LICENSE).
