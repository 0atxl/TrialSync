# Changelog

## Current status

- The deterministic screening workflow, evidence-backed reports, and CI are complete.
- R3's longitudinal dataset and R4's offline model comparison are accepted.
- LightGBM was selected by the original validation rule; XGBoost (`xgboost-05`) is historical. The active research runtime is XGBoost-06 (`dropout-xgboost-06-v1`), user-selected after review for directional realism without changing deterministic eligibility.
- The R5 backend packages and verifies `xgboost-06` without retraining and uses platform-owned
  enrollments, append-only dose/visit/measurement/adverse-event records, immutable day-30 snapshots,
  and source-preserved predictions.
- The R6 V3 backend projects saved screenings into the frozen patient-fact and screening-profile
  spaces for out-of-sample DBSCAN context and exact FAISS queries.
- R7 now includes owner-scoped approved-criteria retrieval, complete candidate expansion,
  validated Gemini/Geminicon summaries, stored-summary reuse, bounded provider requests, and
  deterministic screening launch. The 2026-10-27 focused unit/API/UI checks and frontend build pass;
  the user selected Google's direct Gemini API after the standalone gateway failed Temporary Chat
  activation. A live fictional summary using `gemini-3.5-flash-lite` passed schema and criterion-ID
  citation validation in 2.68 seconds. Geminicon is no longer required by the selected provider.
- Remaining roadmap work: final frontend review/polish and integrated evaluation/delivery (R8).
  R7's offline evaluation measures runtime retrieval and authored summary-contract cases; it does
  not claim to measure live generated-claim grounding.

## Milestones

- Completed the immutable, deterministic patient–trial screening workflow with batch screening, reviewed import, grounded explanations, and canonical reports.
- Accepted the R3 data contract, frozen artifacts, linkage and leakage checks, and reproducibility metadata.
- Completed the R4 comparison, uncertainty analysis, SHAP evidence, and MLflow record; retained the user’s XGBoost runtime decision separately from the historical LightGBM validation selection.
- Implemented the initial R5 checksum-verified CPU XGBoost package, immutable prediction,
  day-30 feature validation, native Tree SHAP inference, authenticated API foundation, and focused
  backend tests; approved its enrollment/event integration revision before finalizing persistence.
- Approved the sealed R6 V3 controlled cohort after DBSCAN, exact-index, neighbor-relevance, runtime-readability, and artifact-seal review. Earlier R6 experiments are retired provenance only.
- Implemented the shared ingestion-to-research integration contract covering independent dropout,
  cohort, and similarity actions from one authorized saved screening.
