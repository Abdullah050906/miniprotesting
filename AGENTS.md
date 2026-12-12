
# Project Engineering Instructions

## Project
Decentralized P2P Watch Party Platform with Predictive
Rate-Stretching Synchronization and Adaptive State Compaction.

## Sources of Truth
- docs/PRD.md
- docs/ARCHITECTURE.md
- docs/PROTOCOL.md
- docs/ACCEPTANCE_CRITERIA.md
- docs/DECISIONS.md
- docs/TASKS.md

## Mandatory Workflow
1. Read relevant documentation and existing code.
2. Understand the current implementation before editing.
3. Identify root causes instead of treating symptoms.
4. Produce an implementation plan for significant changes.
5. Wait for approval of significant architectural changes.
6. Implement only the assigned task.
7. Write regression tests and run relevant existing tests.
8. Verify actual application behavior in the browser.
9. Report evidence, limitations and remaining issues.
10. Update task and progress documentation.

## Constraints
- Do not rewrite the entire project without approval.
- Do not introduce unnecessary frameworks or dependencies.
- Do not change unrelated features.
- Do not remove working functionality to make tests pass.
- Do not weaken assertions or disable failing tests.
- Do not use mocked data as proof of real functionality.
- Do not fabricate performance metrics or test results.
- Do not silently swallow exceptions.
- Do not hardcode secrets or production credentials.
- Do not deploy or push directly to main without approval.

## Project Invariants
- Video bytes must not pass through the signaling server.
- Direct P2P and TURN-relayed paths must be distinguished.
- Playback commands must respect host authority.
- Small playback drift must use rate correction.
- Playback rate must remain between 0.92 and 1.08
  during normal synchronization correction.
- Critical playback and room events must not be lost
  through telemetry compaction.
- Chunk transfers must support integrity checks,
  retry, deduplication and backpressure.
- Playback must begin before complete file transfer
  for supported progressive media formats.
- All peers must remain isolated to their own rooms.

## Definition of Done
A task is complete only when:
- Its acceptance criteria are satisfied.
- Relevant tests have actually executed and passed.
- Existing functionality has not regressed.
- Evidence is recorded.
- Known limitations are disclosed.
- Changes are small enough to review.

If a task cannot be verified, mark it UNVERIFIED,
not COMPLETE.
