# Comprehensive Read-Only Codebase Audit

Audit date: 2026-12-12

Scope: repository documentation, application source, tests, benchmarks, and browser scripts. This audit did not change application source or configuration.

## Executive Summary

The implementation is a usable local multi-tab demonstration with real WebSocket room lifecycle support and partial P2P media transfer logic. It is not a production-ready or fully verified implementation of the synopsis.

The highest-risk defects are unauthenticated host authority, peer-sourced media chunks with non-cryptographic integrity checks, and a broken clock-estimation implementation. The most important missing requirements are SQLite persistence and adaptive delta compaction. The documentation also overstates 16 KB chunks, 8% rate stretching, 1-second hard-seek thresholds, and test/benchmark verification.

## Verification Performed

- Executed `npm test` in `p2p-watch-party`.
- Result: 13/13 Node tests passed, 0 failed.
- Executed `node tests/run_all_benchmarks.js` through `npm test`; output was generated successfully.
- Executed the real-browser room lifecycle runner against Chrome 158 in one local profile.
- Result: room lifecycle passed, including host failover and zero captured browser errors.
- Attempted no additional browser suites because the repository contains no MP4/WebM fixtures.
- Chrome 158 and Node live-room tests verify only local/loopback behavior. They do not verify mobile devices, WAN/NAT traversal, TURN, Wi-Fi/cellular handoff, or independent physical browsers.

The browser runner is real Chrome CDP coverage, but the Node unit tests are not. `signaling_rooms.test.js`, `chunk_scheduler_seeding.test.js`, and `adaptive_playout_controller.test.js` are implemented as mock classes or duplicate algorithms rather than importing `server.js` or browser application functions.

## Synopsis Requirement Matrix

| Synopsis requirement | Classification | Evidence and limitation |
|---|---|---|
| Decentralized WebRTC P2P mesh; zero server media bytes | IMPLEMENTED BUT UNVERIFIED | Direct data channels and multi-peer mesh exist in `public/app.js`; no cross-network, TURN, or physical-device test was run. |
| Uniform 16 KB progressive binary chunk slicer | BROKEN | Implementation uses 64 KB in `public/app.js:16` and `public/sw.js:11`; synopsis and PRD require 16 KB. |
| Predictive playback rate stretching within ±8% | BROKEN | Actual config is ±15%, 4-second hard-seek threshold; test controller duplicates ±8% and 1-second behavior. |
| Proportional hard-seek/deadband behavior | PARTIALLY IMPLEMENTED | Browser logic exists, but timeout/clock/chunk readiness behavior and real-device drift are unverified. |
| Network RTT monitor with WebSocket ping/pong | PARTIALLY IMPLEMENTED | Ping/pong and rolling median code exists, but it mixes `performance.now()` with `Date.now()` and uses a nonstandard midpoint calculation. |
| Adaptive 250 ms–3000 ms delta-compaction windows | MISSING | No adaptive compaction module or configurable window exists. |
| SQLite/better-sqlite3, triggers, version-vector LWW | MISSING | `package.json` has only Express and ws; no SQLite dependency or persistence implementation exists. |
| Chunk integrity, retry, deduplication, backpressure | PARTIALLY IMPLEMENTED | Retry, backpressure, and queued-piece deduplication exist; integrity is Adler-32 and is forgeable. |
| Rarest-first and guest seeding | IMPLEMENTED BUT UNVERIFIED | Scheduler code exists and Node mock tests pass; browser chunk completion was not rerun in this audit. |
| HTTP Range/service-worker progressive playback | IMPLEMENTED BUT UNVERIFIED | Range and page-piece fallback code exists; no media fixture or browser playback run was available for this audit. |
| Host-authoritative playback commands | BROKEN | Guests accept beacons/control messages from any P2P peer; no sender or host capability authentication exists. |
| Room partitioning and host failover | IMPLEMENTED AND VERIFIED | Live Node and real Chrome room tests passed isolation and failover. Empty-room host election is unauthenticated. |
| STUN/TURN fallback and connection diagnostics | IMPLEMENTED BUT UNVERIFIED | STUN/TURN config and selected-candidate diagnostics exist; relay and cross-NAT behavior are unverified. |
| ICE candidate queueing/restart/reconnect | IMPLEMENTED BUT UNVERIFIED | Candidate queue and reconnect code exist and historical browser fault-injection reports claim passing; no fixture run was available in this audit. |
| Telemetry and CSV export | IMPLEMENTED BUT UNVERIFIED | In-memory 5000-row ring and CSV export exist. No real measured drift, bandwidth, or latency benchmark was performed. |
| ACID/local state resilience | MISSING | There is no persistence database or crash/restart state recovery. |

## Architecture and Data Flow

### Entrypoints and dependencies

- `p2p-watch-party/server.js` creates Express and ws servers on port 3000 or `PORT`.
- Static browser assets are served from `public/`.
- `public/app.js` owns room joining, signaling, WebRTC, chunk swarm, service-worker communication, clock estimation, playback synchronization, and diagnostics.
- `public/sw.js` owns `/stream` range responses and piece retrieval fallback.
- Dependencies are only `express` and `ws`; no SQLite or browser P2P framework is used.

### Room lifecycle

1. Browser opens a WebSocket and receives `WELCOME` with a random client ID.
2. Browser sends `JOIN_ROOM` with room ID, role, and display name.
3. Server creates or retrieves a room, assigns host status to the first peer, and sends `JOINED_ROOM` plus `ROOM_PEERS`.
4. Browser creates a mesh based on peer-ID tie-breaking and relays SDP/ICE through `SIGNAL`.
5. The server promotes the first peer in the room Map on host disconnect.
6. WebSocket close/error/heartbeat removes membership and cleans empty rooms.

### Media lifecycle

1. Host selects a local file.
2. Host marks every 64 KB slice as owned and sends metadata/HAVE messages.
3. Browser peer receives metadata and asks the service worker to serve `/stream?size=...&type=...`.
4. Range requests are sent to the page, where missing pieces are requested over bulk channels.
5. Host and guests serve requested pieces, verify Adler-32, store them in memory, and broadcast HAVE_PIECE.
6. A scheduler prioritizes urgent ranges and otherwise schedules rarest pieces under per-peer inflight limits.
7. Playback is synchronized from host beacon/control messages with a guest-side rate-stretching controller.

## Prioritized Findings

### 1. CRITICAL — Host authority is client-controlled and unauthenticated

- Files/functions: `server.js` `JOIN_ROOM`/host promotion; `public/app.js` `setupSyncChannel`, `handleSyncBeacon`, `handlePlayControl`.
- Evidence: Any peer can send `PLAY_CONTROL` or `SYNC_BEACON` on a WebRTC channel. The receiver checks only whether its own local role is host, not whether the sender is the host. The server makes the first peer host and promotes the first remaining peer without authorization.
- Reproduction: Join a room, establish a peer connection as a third participant, send a pause/seek/beacon JSON frame, and observe that a guest applies it.
- Root cause/hypothesis: Host authority is modeled only as a client boolean/arrival order rather than a cryptographically or server-authenticated capability.
- Recommended fix: Server-issued room/host capability or authenticated invite; bind host ID to every control frame and reject all sync/control frames from non-host peer records.
- Regression test: Modified peer sends forged play/pause/seek/beacon and asserts victim playback is unchanged; second peer cannot claim host; failover requires explicit policy.

### 2. CRITICAL — Chunk authenticity is not cryptographically protected

- Files/functions: `public/app.js` `computeAdler32`, `setupBulkChannel.onmessage`, `sendBulkBuffer`; `public/sw.js` piece serving.
- Evidence: A peer sends an attacker-controlled CHUNK_HEADER checksum; the receiver compares the bytes with its own Adler-32 calculation and then advertises/stores them. Adler-32 detects accidental corruption, not deliberate substitution.
- Reproduction: Send CHUNK_HEADER for a chunk with checksum of arbitrary attacker payload, then send that payload. It will be stored and seeded if myChunks does not yet contain the index.
- Root cause/hypothesis: Integrity is based on an unauthenticated checksum and there is no chunk manifest or host signature.
- Recommended fix: Add host-signed metadata with SHA-256 (or stronger) hash for every chunk, verify index/hash before cache/store, and never seed unverified pieces.
- Regression test: Forge Adler-32-valid corrupt bytes and assert the chunk is rejected, removed from myChunks/HAVE state, and never served.

### 3. HIGH — Clock and RTT estimate is technically unsound

- Files/functions: `public/app.js` `runNtpSync`, `handleNtpPong`, `getSynchronizedGlobalTime`.
- Evidence: `t1/t3` come from `performance.now()`, while `t2` comes from `Date.now()` and the midpoint calculation uses a new `Date.now()` after the round trip. The code compares/arithmetically combines incompatible clock domains.
- Reproduction: Log one pong sample and compare the calculated offset under a browser clock-change or scheduler delay; sample offset will track receive-wall-time rather than a stable origin.
- Root cause/hypothesis: Missing client receive timestamp from the epoch clock and no consistent monotonic/epoch protocol design.
- Recommended fix: Use WebSocket epoch timestamps t1/t2/t3/t4 or a well-defined monotonic RTT plus one epoch midpoint; filter RTT/offset together and reject implausible samples.
- Regression test: Synthetic four-timestamp exchanges assert known RTT/offset; one-sided clock jump, delay spike, and sample reordering are rejected or bounded.

### 4. HIGH — Room signaling accepts untrusted, unbounded, unauthenticated state

- Files/functions: `server.js` `JOIN_ROOM`, `ROOM_CHAT`, generic target/payload relay.
- Evidence: Room ID and display name are not length/type/character validated; chat sender is caller supplied; WebSocket payload size/rate limits and authentication are absent.
- Reproduction: Send a numeric roomId to crash `.trim()` handling, spoof `sender`, or flood messages through the generic relay/chat path.
- Root cause/hypothesis: The server is a trust-free input relay with no schema validation or abuse controls.
- Recommended fix: Validate message schemas and size; normalize string-only fields and reject invalid values; derive sender from server peer state; add per-client rate limits and authentication for privileged operations.
- Regression test: Malformed messages cannot terminate/poison the server; spoofed sender fields are ignored; chat/signaling flood is bounded.

### 5. HIGH — Playback requirements disagree with implementation

- Files/functions: `public/app.js` CONFIG block and `handleSyncBeacon`; unit test/adaptive copy.
- Evidence: Synopsis/README claim 64 KB? Synopsis says 16 KB and ±8%/1-second; implementation uses 64 KB, ±15%, and 4-second threshold. `adaptive_playout_controller.test.js` reimplements its own ±8% and 1-second controller instead of importing browser code.
- Reproduction: A real guest drift of 500 ms uses an adjustment of up to 1.875% but actual config yields up to 1.875? `/4 *0.15=1.875%`, not ±8. At 4 seconds threshold it never smooth-stretches more than 15%.
- Root cause/hypothesis: Documentation and implementation evolved independently, and tests validate a duplicate algorithm.
- Recommended fix: Choose one specification and share controller code between browser and tests; implement and export a pure controller module that is imported by the browser.
- Regression test: Integration test drives the real controller across 30 ms, 1-second, 4-second, and >4-second drift; assert 0.92–1.08 unless specification is intentionally changed.

### 6. HIGH — NTP/beacon authority and host failover do not produce robust playback

- Files/functions: `public/app.js` host beacon interval, `handleSyncBeacon`, `handlePlayControl`, `broadcastHostPlayControl`; `server.js` host promotion.
- Evidence: 150 ms unreliable sync channel can drop beacons; explicit controls are unreliable/unacked; promoted guest may have incomplete chunks and no original host file handle.
- Reproduction: Drop the sync channel or disconnect host. Guest receives promotion and host controls but may lack a complete file.
- Root cause/hypothesis: Room failover is implemented for signaling roles but not media authority or state transfer.
- Recommended fix: Establish deterministic media/source authority, transfer metadata/full availability, and use reliable ordered control for state-changing commands or sequence/reconcile over bulk/sync channels.
- Regression test: Kill host mid-playback with both full and partial guest availability; assert at most one valid authority and correct promoted state.

### 7. HIGH — SQLite and adaptive compaction are entirely absent

- Files/functions: no implementation modules; `package.json` dependencies.
- Evidence: No better-sqlite3 dependency, database file, trigger, version-vector/LWW, or adaptive window implementation exists.
- Reproduction: Restart server and observe no persistent room state or compaction; inspect package manifest and repository.
- Root cause: Project remained Express/ws plus browser memory.
- Recommended fix: Implement only if SQLite is a real requirement: versioned state records, transaction/wal configuration, LWW vector rules, snapshot/restore, and RTT-tiered compaction.
- Regression test: Crash/restart persistence and concurrency LWW tests; network tier changes coalescing window 250 ms–3000 ms.

### 8. MEDIUM — Progressive HTTP range serving has failure and worker edge cases

- Files/functions: `public/sw.js` `servePageStream`, `fetch` fallback.
- Evidence: `/stream?size` waits indefinitely for missing pieces while `pull()` loops; old fallback waits up to 10 seconds and may return truncated/invalid ranges; range parsing does not fully validate suffix/multi-range syntax.
- Reproduction: Request a range for a missing piece and hold data indefinitely; cancel fetch and verify no service-worker leak; send malformed/unsupported ranges.
- Root cause/hypothesis: The stream wait loop and range parser rely on happy-path browser behavior.
- Recommended fix: Return bounded 503/408 or retry protocol, support only valid single byte ranges, set 416 correctly, and cancel timers/read requests promptly.
- Regression test: Missing piece timeout, range suffix/open-ended/malformed range, stream cancellation, and worker restart recovery.

### 9. MEDIUM — Bulk send/receive state can desynchronize or leak memory

- Files/functions: `public/app.js` `sendBulkBuffer`, `drainSendQueue`, `setupBulkChannel.onmessage`, scheduler sets/maps.
- Evidence: Send queue, queuedPieces, inflight, retries, and telemetry maps are retained across peer lifecycle changes; some errors leave stale `retries`; failed sends are not all surfaced in UI.
- Reproduction: Hold bulk channel at high bufferedAmount, disconnect/reconnect, and repeatedly request/check pieces.
- Root cause/hypothesis: Lifecycle cleanup is incomplete and several independent maps duplicate chunk request state.
- Recommended fix: Centralize chunk request state, clear queues/timeouts on close/rebuild, cap queue/map sizes, and add one send/receive error path.
- Regression test: Repeated reconnect, backpressure, and timeout soak verify no inflight growth, duplicate payload sends, or stale peer state.

### 10. MEDIUM — TURN/STUN claims are not production-verified

- Files/functions: `public/app.js` CONFIG.ICE_SERVERS; README cross-network instructions.
- Evidence: Public OpenRelay credentials are hardcoded and may be restricted or unavailable; Twilio is not configured as TURN. TURN-selected candidate detection is browser-stat dependent.
- Reproduction: Disable host and server reflexive candidates behind symmetric NAT and verify media still connects.
- Root cause/hypothesis: Public relay dependency and no managed credential lifecycle/fallback SLA.
- Recommended fix: Use managed TURN with short-lived credentials and server-issued iceServers, test TCP/TLS443 relay and IPv6/cellular.
- Regression test: Symmetric-NAT and physical mobile two-device test through a live TURN server.

## Browser, Test, and Benchmark Assessment

| Artifact | Nature | Result |
|---|---|---|
| `npm test` Node suites | Unit/mock/live server mix | 13 passed |
| `tests/signaling_rooms.test.js` | In-memory duplicate server logic | Passes mock implementation, not `server.js` |
| `tests/live_rooms.test.js` | Real WebSocket/HTTP against `server.js` | 1 suite passed |
| `tests/chunk_scheduler_seeding.test.js` | Duplicate scheduler/checksum classes | Passes simulations, not browser P2P code |
| `tests/adaptive_playout_controller.test.js` | Duplicate controller | Passes simulation, not browser `handleSyncBeacon` |
| `run_all_benchmarks.js` | Randomized assumptions and hardcoded P2P estimates | Executed; not empirical network/device evidence |
| `browser_rooms.cjs` | Real Chrome via CDP | Passed local lifecycle run |
| `browser_playback.cjs` | Real Chrome with local fixture | Not run; no fixture present |
| `browser_late_join.cjs` | Real Chrome three-profile fault injection | Not run; no fixture present |
| `browser_chunk_recovery.cjs` | Real Chrome transfer/range recovery fixture | Not run; no fixture present |

The `PERFORMANCE_RESULTS.md` correctly notes that network, bandwidth, drift, and physical-device measurements are pending. The README and synopsis benchmark tables do not distinguish simulated results from measured browser outcomes enough to avoid overstating verification.

## Module Disposition

- Retain: `server.js` room partitioning and live WebSocket routing, with substantial hardening for authentication, validation, rate limiting, and schema checks.
- Retain and refactor: `public/app.js` P2P and UI, split into signaling, peer/ICE, chunk swarm, clock, controller, persistence, and telemetry modules.
- Retain and refactor: `public/sw.js`, with strict range handling and bounded missing-piece recovery.
- Replace: mock/duplicate classes in Node tests with tests that import or drive the real implementation.
- Replace: `Adler-32` integrity boundary with a cryptographic chunk manifest.
- Replace: public relay configuration with managed short-lived TURN credentials.
- Add or replace: absent SQLite compaction implementation and persistable state model.
- Replace: benchmark assumptions with measured harnesses; retain the CSV export UI only after it records real, labeled, signed-off metrics.
