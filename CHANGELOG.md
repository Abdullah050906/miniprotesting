# Testing clone changelog

## 2026-12-12 — Browser room management

Preserved the active host on a second host request, standardized whitespace defaults, rendered peer names literally, corrected the room label and supplied a favicon. Added a repeatable Chrome room lifecycle runner using Node’s native WebSocket client. Verified four local tabs and reran the existing Node suite (13 passed, 0 failed).

Playback follow-up. Fixed guest startup overlay, delayed range reads, MIME type and readiness checks. Added host Play/Pause and guest autoplay activation controls, plus a two-browser playback regression.
Three-peer follow-up. Updated WebRTC recovery, early candidate handling and stale channel-close handling. Added browser_late_join.cjs. Verified late joins, restart negotiation and host controls.
Added transfer retry backoff, alternate-source selection, periodic retry progress and backpressure queue deduplication. Guest byte-range reads can recover from the verified page copy after worker eviction. Diagnostics distinguish bulk channel state and total chunk sends. Added browser_chunk_recovery.cjs.
Fixed stale host progress display on guest piece announcements. Confirmed guest and host counters agree after completion.
