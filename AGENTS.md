# TrialSync Agent Instructions

Repository-level agent guidance is maintained in
[`agent-docs/AGENTS.md`](agent-docs/AGENTS.md). Read that file before making changes. The rest of
`agent-docs/` contains active plans and supporting documentation.

# AGENTS.md – Anti Over-Engineering

Core principle: Use the smallest solution that fully solves the current task.
If a design or test cannot be proven necessary, do not do it.

## Rules
- First restate: real goal, scope, non-goals, and acceptance criteria.
- Planning can be thorough. Execution must stay light and direct.
- Never default to high reasoning, multi-agent, heavy skills, or complex architecture.
- Prefer reading the actual code over searching or guessing.
- Only change the minimum files needed.
- No new abstractions, compatibility layers, future-proofing, or dual implementations unless strictly required right now.
- Tests: only add what is needed to verify this specific change. Prefer existing tests. Never expand test scope or add infrastructure.
- Diff must stay small. No leftover debug code or extra files.
- Any irreversible action requires explicit user confirmation first.
- Git operations (rollback, branch, etc.) are allowed without confirmation.

## Before finishing
- Is this the minimal solution?
- Did I only touch what was required?
- Are there zero unnecessary abstractions or tests?

## Shared Gemini Web Gateway
- Treat `~/nothing/gemini-web-gateway` as an external, user-managed service.
- Never start, stop, restart, configure, or otherwise manage the gateway server. Always ask the user to start it manually.
- Never modify any file or browser profile in the gateway repository.
- Make all TrialSync-specific provider, configuration, and integration changes only in this repository.
