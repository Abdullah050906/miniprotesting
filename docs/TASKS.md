# Dependency-Ordered Implementation Backlog

2026-12-13 ? Large-video work for T09?T12 now includes contiguous prefetch, per-receiver upload queues, guest seeding, skipped-range backfill and seek recovery. Run node tests/mp4_fixtures.cjs --large, set MP4_FIXTURES to its output directory and run node tests/run_binary.cjs --large. Set TEST_LONG_STALL=1 with --progressive for a delayed range beyond the worker timeout. Physical network testing remains open.


2026-12-13 ? T11 and the progressive MP4, activation and replacement portions of T12 have desktop Chrome coverage. See PROGRESS.md for measured results and limitations. The verified MP4 profile includes silent files and files with trailing movie indexes. Wider format, late-join and physical-device acceptance remain separate.

2026-12-13 ? User-requested capacity extension to eight people including the host. T09/T19 now have a local eight-session video recovery test. Physical network measurements, a 30-minute soak and verified managed TURN coverage remain open.

2026-12-13 — The two-peer portions of T08–T10 now use host-supplied SHA-256 hash pages, identified requests, segmented responses and bounded queues. See PROGRESS.md for local verification. Multi-peer availability revisions, independent manifest signatures, the reconnect soak and the wider acceptance matrix remain open.

Room management and WebSocket signaling were assigned on 2026-12-12. The WebSocket portions of T02 and T03 and the room-authority transition from T16 are implemented. T04 playback sequencing, verified media-source promotion, durable recovery and the other backlog items have separate acceptance criteria. See [the verification record](PROGRESS.md).

Tasks are intentionally small. Implement in dependency order, preserving green tests before advancing. Requirements refer to `PRD.md` and `ACCEPTANCE_CRITERIA.md`.

## T01 — Establish real-module regression baseline

- **Depends on:** none
- **Scope:** Move/replace only tests that duplicate existing chunk integrity, chunk store, scheduler, controller, and room-manager behavior so tests exercise actual modules. Preserve existing behavior; no feature changes.
- **Acceptance:** Existing behaviors have assertions against imported runtime modules; full Node suite passes; browser room lifecycle remains green.
- **Verification:** `npm test`; run `tests/browser_rooms.cjs` against local server/Chrome; record baseline.

## T02 — Add protocol schema and envelope validators

- **Depends on:** T01
- **Scope:** Add pure validators for supported message types, version, required identifiers, bounds, and unknown fields. Keep current message handling through explicit legacy adapter.
- **Acceptance:** Valid legacy messages continue to pass; malformed, oversized, wrong-room and unsupported-version messages are rejected without crashing or mutating state.
- **Verification:** Unit table-driven validator tests plus live WebSocket malformed-message integration tests.

## T03 — Harden room creation, membership and invite capabilities

- **Depends on:** T02
- **Scope:** Server-owned create/join roles, short-lived room-scoped guest invites, four-peer capacity, server-derived chat identity; no database persistence yet.
- **Acceptance:** Only creator receives host authority; guest cannot claim host; invalid/expired invite and fifth member receive explicit errors; room isolation remains.
- **Verification:** Live WebSocket create/join/spoof/capacity tests and browser invite join/isolation test.

## T04 — Add host epoch, media ID and reliable control sequence

- **Depends on:** T03
- **Scope:** RoomManager owns `hostEpoch`, current `mediaId`, reliable sequence and current host ID; add pure stale/duplicate validation without moving controls to a new channel yet.
- **Acceptance:** Old epoch, old media ID, duplicate sequence and wrong-host controls are rejected; one valid increasing command is accepted.
- **Verification:** Unit transition tests and malicious-peer browser control tests.

## T05 — Correct and test clock alignment

- **Depends on:** T02
- **Scope:** Replace mixed clock-domain estimate with four-timestamp protocol; keep WebSocket transport and existing NTP refresh behavior.
- **Acceptance:** Synthetic known offset/RTT vectors are within 5 ms under deterministic timestamps; invalid/outlier samples do not overwrite stable estimate.
- **Verification:** Clock unit tests and live WebSocket clock exchange; report local browser sampling separately.

## T06 — Introduce negotiated reliable control DataChannel

- **Depends on:** T04, T05
- **Scope:** Negotiate `control-stream`, add capability handshake and message routing for play/pause/seek, metadata, media replacement, snapshot and acknowledgements. Keep legacy sync controls until both peers advertise support.
- **Acceptance:** Reliable controls arrive once or are idempotently ignored; bulk backpressure does not prevent application control queueing; unsupported peer capability uses explicit fallback.
- **Verification:** Browser two-peer/three-peer tests, channel close/reconnect test, bulk saturation plus play/pause test.

## T07 — Move sync beacons exclusively to unreliable sync channel

- **Depends on:** T06
- **Scope:** Ensure sync-stream carries latest-wins beacons/telemetry only; add room/media/epoch/sequence fields and stale filtering.
- **Acceptance:** Dropped/reordered old beacons do not rewind guest time or apply commands; next valid beacon restores estimate.
- **Verification:** Unit sequence tests plus browser packet-loss/reorder injection test.

## T08 — Define media manifest and authenticated chunk integrity

- **Depends on:** T02, T03
- **Scope:** Create host-bound manifest metadata and SHA-256 per-chunk or Merkle proofs; do not change scheduler policy beyond consuming verified status.
- **Acceptance:** Corrupt or mismatched chunk is never stored, advertised, served or played; completed peer bytes match the source fixture exactly.
- **Verification:** Unit hash/proof tests; malicious-peer browser test; full-file byte/hash reconstruction.

## T09 — Move chunk request/availability protocol and scheduler state

- **Depends on:** T08
- **Scope:** Introduce request IDs, media IDs, availability snapshot/revision, chunk request/response, source timeout/retry and state-machine ownership in chunk modules.
- **Acceptance:** Urgent-first and rarest-first continue; duplicates are idempotent; requests are bounded and reassign after timeout; a guest seeds verified pieces to another guest.
- **Verification:** Unit scheduler tests and three-browser chunk recovery test.

## T10 — Bound bulk queue and negotiated message sizes

- **Depends on:** T09
- **Scope:** Add byte-counted queue cap, high/low watermark flow control, channel close cleanup and segmentation if `maxMessageSize` is too small.
- **Acceptance:** Queues remain under configured limit, no piece is lost silently, no duplicate requests grow without bound, and control channel remains independent at application queue level.
- **Verification:** Mock-channel unit tests, browser backpressure test, reconnect soak of at least 100 cycles.

## T11 — Make service-worker ranges strict and cancellable

- **Depends on:** T08, T09
- **Scope:** Strict single-range parsing, active media binding, correct 200/206/416 response headers, MessageChannel cancellation/timeouts, page-owned verified store.
- **Acceptance:** Exact requested bytes match fixture for normal/suffix/open-ended ranges; malformed and unsatisfiable ranges return 416; canceled/missing piece request releases timers and waiters.
- **Verification:** Service-worker browser tests, worker-stop recovery test and byte-for-byte fixture comparison.

## T12 — Implement media/playback lifecycle and late join

- **Depends on:** T06, T08, T11
- **Scope:** Make media replacement atomic across player, chunks, worker, requests and control sequence; add late-join snapshot and current-range priority.
- **Acceptance:** Old media data cannot affect the new media; late guest begins within 1000 ms of host timeline after enough data is playable; autoplay rejection is visible.
- **Verification:** Browser media replacement, late join, play/pause/seek and autoplay tests with MP4 and WebM fixture.

## T13 — Align predictive synchronization with approved targets

- **Depends on:** T05, T06, T07, T12
- **Scope:** Use tested pure SyncController with 30 ms deadband, proportional correction to 1000 ms, 0.92×–1.08× limits, readiness guard and seek cooldown.
- **Acceptance:** Rate always remains in bounds; drift below 1000 ms causes no seek; target data unavailable blocks seek; above-threshold correction seeks only when ready.
- **Verification:** Unit boundary/property tests plus instrumented browser drift test.

## T14 — Add SQLite schema, migrations and repository

- **Depends on:** T03, T04
- **Scope:** Replace in-memory compatibility adapter with SQLite repository for approved durable room metadata and critical events; exclude sockets, ICE, secrets and media bytes.
- **Acceptance:** Transactions preserve room/host epoch/event state; migration is repeatable; expired rooms do not restore; media source is not assumed available after restart.
- **Verification:** Repository unit tests and live server restart integration tests using a temporary database.

## T15 — Add bounded adaptive state compaction

- **Depends on:** T05, T14
- **Scope:** Define event criticality and coalescing keys; implement 250–3000 ms adaptive windows for replaceable telemetry/state only.
- **Acceptance:** Critical room/media/control events survive compaction and restart; latest sequence per key is retained; window never exceeds 3000 ms or delays control channel commands.
- **Verification:** Deterministic fake-clock unit tests and SQLite batch/restart integration test.

## T16 — Host departure, failover and room recovery

- **Depends on:** T03, T04, T06, T08, T14
- **Scope:** Implement approved eligible-seeder promotion or explicit no-authority behavior, epoch increment, snapshot resync and stale-command rejection.
- **Acceptance:** Exactly one valid host or no-authority state; incomplete peers are not promoted as media hosts; old epoch cannot control playback; recovery is bounded.
- **Verification:** Live server plus three-browser host-loss tests for complete and partial seeder cases.

## T17 — Label and bound diagnostics

- **Depends on:** T05-T16 as applicable
- **Scope:** Add measurement provenance, sample/environment labels and bounded metric export to diagnostics; do not change playback or transfer behavior.
- **Acceptance:** Every exported measurement is tagged measured or simulated and records browser, OS, network, fixture, participant count and sample count; telemetry memory stays within its configured cap.
- **Verification:** Telemetry unit tests, export schema test, and browser inspection using one measured and one simulated dataset.

## T18 — Establish reproducible startup and drift measurements

- **Depends on:** T05, T13, T17
- **Scope:** Add the fixed healthy-network browser harness and report for startup latency and playback drift; no implementation tuning in this task.
- **Acceptance:** Ten startup runs and one 30-minute 2–4 participant run produce per-guest median and P95 drift, and report pass/fail against NFR-02/03/04 without hiding failed samples.
- **Verification:** Run fixture-backed browser harness and independently recompute the report from raw samples.

## T19 — Run recovery, capacity and signaling-isolation acceptance

- **Depends on:** T10, T11, T12, T16, T17
- **Scope:** Add/run repeatable four-participant capacity, recovery fault, and server-media-byte instrumentation; do not expand beyond approved room cap.
- **Acceptance:** Test report demonstrates room capacity, recovery within 15 seconds or explicit failure state, and zero video/audio payload bytes through the signaling server.
- **Verification:** Browser/device matrix, bounded disconnect/restore tests, and server/network packet capture with fixture metadata.

## Clock and predictive control update, 2026-12-13

T04 through T07 and T13 now cover server clock exchange, authority, media-bound timeline sequencing, reliable playback actions, beacon filtering and bounded correction. Short controlled measurements and limitations are in PROGRESS.md and SYNC_MEASUREMENTS.csv. The 30-minute multi-device run, verified media-host promotion and the separate large-file transfer investigation remain open.

2026-12-13 - T09, T12, T16 and T18 now have local Chrome evidence for priority scheduling, guest seeding, late joins, partial distribution on host loss, ten startups and a two-browser 30-minute run. See PROGRESS.md and PLAYBACK_SOAK.csv. Cross-network fairness and automatic promotion of a verified replacement host remain unverified.

2026-12-13 - T14 and T15 implemented for the single-process Node signaling service. SQLite WAL, schema v1, guarded revisions, server event journal, diagnostic coalescing, live restart and browser checks are covered in PROGRESS.md. No automatic media-source restoration, multi-server coordination or physical WAN validation.

Guest playback recovery and verified initialization tested locally. Original device MIME diagnosis remains open. See USER_PLAYBACK_FAILURE_REPORT.md.

Verified host seek after guest network failure in two Chrome processes. Physical guest diagnosis remains open.

2026-12-14 - Large-video delivery on large-video-delivery has partial acceptance. Indexed scheduling, verified cold seeding, demand recovery and real-browser comparisons are covered in [LARGE_VIDEO_PERFORMANCE_RESULTS.md](LARGE_VIDEO_PERFORMANCE_RESULTS.md). Open items include slower full transfers, storage-limited sessions, a full EOF repeat after grouped I/O, physical WAN tests and the original device's MIME error.

2026-12-14 - Guest admission and FR-17 reconnect regression fixed on large-video-delivery. Tested a lost join, expired resume with valid invite, no duplicate members, chat, media recovery and peer-only disconnect in separate Chrome processes through Cloudflare. See PROGRESS.md. A functioning public TURN allocation and a physical cross-network session remain unverified.

2026-12-14 - Approved encrypted media fallback implemented on large-video-delivery. Separate Cloudflare tunnels and two independent Chrome processes verified progressive playback with no usable ICE path, 795-chunk integrity, relay reconnection and direct WebRTC. Physical cross-network confirmation with the affected guest and concurrent relay capacity remain UNVERIFIED. See PROGRESS.md.
