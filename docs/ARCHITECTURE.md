# Target Architecture

Status: proposed for review; not implemented by this document.

## 1. Design Goals and Constraints

- Evolve the current Express/ws server and browser WebRTC application incrementally.
- Preserve the tested local room lifecycle, current static hosting, browser service worker, and working chunk transfer while replacing untested mock-only behavior with real-module tests.
- Keep all media bytes off the signaling server.
- Keep each room's control, membership, and media state isolated.
- Make current host authority, current media, sequence ordering, and stale-message rejection explicit.
- Use a reliable ordered control channel independently of media bulk transfer and unreliable frequent beacons.
- Make control state transitions durable where required; make telemetry compactable without dropping critical events.
- Keep browser queues, WebRTC buffers, persisted history, and reconnect attempts bounded.
- No claim is made for unlimited scale, zero latency, or zero buffering.

## 2. Current Stack to Retain

| Existing component | Target role |
|---|---|
| Node.js + Express static server | Retain as the small application/API host. |
| `ws` WebSocket server | Retain for room membership, signaling, clock exchanges, and compact state/persistence coordination. Never use it for media payloads. |
| `server/room-manager.js` | Retain and harden as the room membership and host-epoch authority. |
| `server/signaling.js` | Retain as schema-validated WebSocket message routing. |
| Browser WebRTC peer mesh | Retain for direct or TURN-relayed peer-to-peer paths. |
| Browser service worker | Retain as `/stream` range-response adapter, not as the authoritative chunk store. |
| `public/js/app.js` | Reduce to composition/root wiring; move behavior to focused modules. |
| `ChunkStore`, `ChunkScheduler`, `SyncController`, `TelemetryStore` | Retain as pure/testable modules; evolve interfaces behind tests. |
| `server/database.js` in-memory adapter | Keep only as a temporary compatibility adapter. Replace through an explicit SQLite task, not by implying persistence exists. |

## 3. Component Boundaries

### Server

- `server/index.js`: dependency construction, HTTP/WebSocket server setup, graceful shutdown, health endpoint.
- `server/signaling.js`: WebSocket envelope decoding/validation and dispatch; does not own room policy.
- `server/room-manager.js`: room lifecycle, membership, current host, host epoch, media generation, invite authorization, peer lookup, room-scoped fan-out.
- `server/clock-sync.js`: timestamp protocol and server clock sample generation; no playback decisions.
- `server/database.js`: SQLite connection, schema migrations, transactions, repository interface, and expiry.
- `server/state-compaction.js`: coalesce eligible low-priority state and emit persistence batches; critical events bypass compaction.

### Browser

- `public/js/app.js`: create dependencies, wire UI events to application services, and render top-level state only.
- `signaling-client.js`: WebSocket lifecycle, bounded reconnect/backoff, JSON envelopes and server messages.
- `peer-manager.js`: peer connection lifecycle, deterministic offerer tie-break, trickle ICE, candidate queue, ICE restart, channel creation and peer identity.
- `chunk-store.js`: verified chunk ownership and payload storage; exposes read-only availability and page-piece reads.
- `chunk-integrity.js`: hash/manifest verification; Adler-32 may remain an accidental-corruption diagnostic during migration but is not an authenticity check.
- `chunk-scheduler.js`: availability, urgency, rarity, retries, source selection, bounded inflight work, and deadlines.
- `media-player.js`: host media selection, file-generation lifecycle, MIME capability checks, object URL lifecycle, and service-worker registration/client message adapter.
- `sync-controller.js`: pure beacon projection, drift zones, rate decision, seek decision; no DOM or WebSocket dependencies.
- `telemetry.js`: bounded metrics, measured-vs-simulated tags, compaction policy inputs, and CSV serialization.
- `ui.js`: DOM-safe rendering and formatting only.
- `public/sw.js`: parse supported single byte ranges, read from its owning page's verified chunk store, request priority when missing, and cancel bounded waiters on abort.

### Test layers

- `tests/unit/`: pure controller, chunk store/hash, scheduler, protocol validator, compaction and repository logic.
- `tests/integration/`: real Node server, real WebSocket messages, room isolation, SQLite transactions/restart.
- `tests/e2e/`: real browser pages with WebRTC, service worker, fixture media and fault injection.
- `tests/benchmarks/`: explicitly tagged simulations and measured runs, never conflated.
- `tests/fixtures/`: small, licensed fast-start MP4 and WebM files plus exact expected hashes.

## 4. Communication Topology

Each peer connection has three logically isolated DataChannels. Control channel addition is a proposed design decision; see `DECISIONS.md` ADR-001.

| Channel | Carries | Delivery | Authority/ordering |
|---|---|---|---|
| WebSocket | Room membership; invitation admission; SDP offers/answers; ICE candidates; clock alignment requests/responses; room roster and host-authority snapshot; chat | Reliable, ordered WebSocket | Server validates membership and routes only within the sender's active room. No video or chunk bytes. |
| `control-stream` (proposed additional channel) | Play, pause, seek; media manifest/metadata; media replacement; playback-state snapshot; explicit sync recovery requests | Reliable, ordered SCTP channel | Host-authorized state-changing events; monotonically sequenced within a host epoch. |
| `sync-stream` | Frequent playback-position/state beacons and noncritical peer telemetry | Unordered, `maxRetransmits: 0` | Latest sample wins; loss and sequence gaps are expected. Never carries the only copy of a command. |
| `bulk-stream` | Chunk request/response, hash proof, HAVE/availability deltas and optional bounded transfer diagnostics | Reliable, ordered SCTP channel with explicit application backpressure | Chunk requests are idempotent; chunks are hash-verified before advertising. |
| State-management layer | Coalescible low-priority room/telemetry updates and durable critical events | Not a transport; consumes validated events from transports and applies persistence/compaction policy | Critical events are never compacted away; compacted snapshots retain last sequence/version. |

Control and bulk use separate SCTP streams, so a large bulk queue does not intentionally queue control messages in application code. They still share the same peer connection, network path, congestion control and browser resources; the design does not promise zero transport-level contention.

## 5. State Machines

### 5.1 Room state machine

`EMPTY -> CREATED -> ACTIVE -> DEGRADED -> ACTIVE`

- `EMPTY`: no live or unexpired persisted room.
- `CREATED`: room record exists, creator assigned as host with `hostEpoch = 1`.
- `ACTIVE`: at least one authorized host and active membership; media may be `NONE`, `READY`, or `PLAYING`.
- `DEGRADED`: host unavailable, signaling recovering, or no eligible media source; guests may remain connected but controls are not authoritative.
- `CLOSED`: explicit close or expiry. Membership tokens and media generation are invalidated.

Room transitions are server-owned. A reconnecting peer must revalidate its invite/member capability. The room record includes room ID, lifecycle status, member IDs/roles, host ID, host epoch, current media ID, version, timestamps and expiry. It does not persist live sockets or ICE credentials.

### 5.2 Peer-connection state machine

`ABSENT -> NEGOTIATING -> CONNECTED -> DISCONNECTED_GRACE -> RESTARTING -> CONNECTED`

- `FAILED` enters bounded ICE restart/rebuild; it is not equivalent to a transient `disconnected`.
- `CLOSED` occurs only on confirmed room departure, explicit teardown, terminal reconnect exhaustion, or media/peer lifecycle replacement.
- Offerer selection is deterministic by stable peer ID. Perfect negotiation/rollback handles glare.
- Candidates arriving before remote description are queued; candidates are applied after the description is set.
- Channels have independent states. Playback control can be reported unavailable while bulk transfer remains open or vice versa.

### 5.3 Media generation state machine

`NONE -> SELECTED -> MANIFESTING -> ANNOUNCED -> AVAILABLE -> REPLACING -> NONE`

- Each selected file receives a new unpredictable `mediaId`, byte size, MIME, chunk size/count and manifest digest.
- Host computes the authenticated manifest before announcing a file. If manifest preparation is too slow for product UX, initial announcement remains `MANIFESTING` and playback cannot claim verified status until valid proofs exist.
- A media replacement increments generation/revision, sends a reliable control event, aborts old range requests, rejects old `mediaId` chunks, clears old ownership, updates the service worker and revokes old object URLs.
- Browser support is determined by codec/container capability and a decode/playability probe; file extension alone is insufficient.

### 5.4 Playback state machine

`NO_MEDIA -> PAUSED -> BUFFERING -> PLAYING -> PAUSED/SEEKING -> ENDED`

- Host is the single state authority for one `(roomId, hostEpoch, mediaId)`.
- Guests apply only current-epoch, current-media, increasing-sequence reliable controls from the peer authenticated as the current host.
- Beacons provide a lossy estimate of current host time, not an authoritative state transition.
- A guest with insufficient buffered data moves to `BUFFERING`; it never simulates that it is synchronized merely because a beacon arrived.
- A new host epoch pauses guest control application until a current authority snapshot is received.

## 6. WebSocket Signaling and Negotiation

1. Client opens `ws(s)://<origin>`; server returns `WELCOME` with protocol versions and a client ID scoped to the connection.
2. Host requests room creation and receives a room ID, host epoch, and invite capability/link. Guest submits the invite capability and requested room.
3. Server assigns membership/role; client receives `JOINED_ROOM` with `roomId`, `selfId`, `hostId`, `hostEpoch`, `roomVersion`, and sanitized peer roster.
4. `ROOM_PEERS` changes cause the peer manager to create/destroy peer connections. A peer ID identifies a particular authorized member; client-provided role fields are ignored.
5. Peer manager creates `sync-stream`, `bulk-stream`, and the proposed `control-stream` on the deterministic offerer. Offer, answer, and ICE envelopes are relayed through WebSocket only to a current member of that room.
6. Signal handlers validate target membership and message type/size. SDP/ICE are not persisted.
7. ICE restart is negotiated on existing peer state where possible; bounded peer reconstruction is fallback.
8. WebSocket clock exchanges produce server-clock offset and RTT estimates. The protocol uses a defined clock domain and four timestamps; do not combine `performance.now()` with server epoch values without conversion.

## 7. Chunk, Scheduling, Flow Control and Integrity

- Chunk size is 64 KiB as resolved in the PRD; final chunks may be smaller. If negotiated `maxMessageSize` cannot carry a chunk frame, payload fragmentation uses explicit transfer ID, chunk index, byte offset and total length, reassembled under a byte cap before hash verification.
- Chunks are immutable under `(roomId, mediaId, chunkIndex)`.
- The host-authenticated manifest commits to size, MIME, chunk size/count and SHA-256 hashes (or a Merkle root with proofs) for every chunk. The manifest digest is bound to the reliable `MEDIA_ANNOUNCE` and media ID.
- A peer may set availability only after a chunk's manifest proof verifies. An Adler-32 value from the sender is not an authenticity proof.
- `chunk-scheduler.js` tracks `missing`, `requested`, `inflight`, `verified`, and `failed` states. A chunk has at most one active request by default; a slow request can be cancelled/reassigned after a source timeout.
- Schedule urgent playback range first; background chunks use rarest-first with deterministic/randomized tie break. Avoid starving background chunks by applying a bounded urgent quota.
- Request IDs are unique. Responses echo request ID, media ID, index, length and integrity proof. Duplicate responses are idempotently discarded.
- Bulk send queue is bounded in bytes and items. Stop enqueueing to the RTCDataChannel at the configured high watermark; resume at low watermark. Initial values are provisional: 1 MiB high / 256 KiB low, not a performance claim. Track per-peer queued bytes, active request count, and last progress.
- On channel close, discard peer-specific send queues and reassign outstanding requests. Verified chunks remain available across peer reconnects for the active media generation.

## 8. Service Worker and Range Requests

- The service worker is an HTTP adapter. The owning page's `ChunkStore` is the authoritative verified piece source. Worker global maps are cache hints only and can be rebuilt.
- Use secure origins (HTTPS or localhost). Register one versioned worker and wait for `controllerchange` before attaching `/stream`.
- `/stream` serves only a validated single byte range (`200` without Range, `206` with a satisfiable range, `416` with `Content-Range: bytes */size` when invalid); reject unsupported multi-range requests deterministically.
- Validate safe integer size, start/end, media ID, and content type. Do not trust URL-supplied values that disagree with the active media manifest.
- A range read asks the owning page for a verified piece through a `MessageChannel`; a missing piece generates a priority request to the scheduler.
- Each read has an AbortSignal/cancel path and bounded wait/retry time. Cancellation releases timers, message ports, and scheduler demand references.
- `Content-Length`, `Content-Range`, and `Content-Type` match the exact requested bytes and active manifest.
- On worker update/restart, claim clients only after code activation; page storage remains authoritative. Old media IDs cannot be served after replacement.

## 9. Predictive Synchronization

- Clock estimator maintains bounded recent valid offset/RTT samples; calculations use a single documented epoch/monotonic conversion and discard implausible outliers.
- Host emits beacons at a configurable interval on `sync-stream`. Each includes host timeline position, host playback rate/state, send timestamp, and identifiers. Beacon loss is tolerated; next beacon supersedes it.
- Guests project host position to local receive time using the measured offset and bounded transit estimate.
- `sync-controller.js` is pure: drift <30 ms returns 1.00×; 30–1000 ms uses proportional correction capped to 0.92×–1.08×; >1000 ms requests target chunks and hard-seeks only when media is seekable and required data is ready.
- Do not apply correction while seeking, paused by the user, waiting for data, or lacking a valid current host snapshot.
- Control messages are not emitted as unreliable beacons. Reliable control sequence and beacon sequence are distinct.
- Validate NFR-03/04 with the fixed healthy-network setup for 30 minutes and report median/P95 per guest, not a simulation alone.

## 10. State Compaction and SQLite

- State-management layer consumes normalized events after transport-level validation.
- Critical durable events include room create/close, member/role/host-epoch changes, media replacement/manifest digest, playback commands/snapshots needed for restart, and integrity/security events. They are never dropped by coalescing.
- High-frequency beacons and low-priority diagnostics are ephemeral by default. Coalesce only replaceable state keyed by `(roomId, mediaId, peerId, stateType)`; keep the latest value and its highest sequence.
- Adaptive coalescing window begins at 250 ms and may grow to 3000 ms in configured RTT/congestion tiers. It must not delay reliable playback controls or room lifecycle events.
- SQLite persistence stores durable room metadata, compacted snapshots, selected critical events, host epoch, media ID/manifest digest, and expiry. It does not store peer sockets, SDP/ICE, secrets, or media bytes.
- Use migrations, parameterized statements, WAL where supported, bounded transactions, and a single repository API. On recovery, expire stale rooms and never resurrect a live authority solely from an old socket record.
- Version-vector/LWW merge semantics are limited to explicitly mergeable metadata; host authority and playback controls use server epoch/sequence validation, not generic LWW.

## 11. Recovery and Security

- Signaling reconnect uses capped exponential backoff with jitter. Rejoin is idempotent and cannot create duplicate membership.
- A temporary ICE `disconnected` state receives a grace period. Persistent failure triggers ICE restart, then bounded peer rebuild; recovery deadline is 15 seconds for the defined recoverable test.
- If control channel closes but the peer connection survives, guests show stale control state and do not accept new playback actions; reconnect or snapshot is required.
- If bulk closes, pause/retry outstanding chunk requests and continue only from verified buffered media.
- Host departure increments `hostEpoch`. Server promotes only an eligible verified complete seeder according to an approved policy; otherwise room enters `DEGRADED/NO_AUTHORITY`. No client may claim host by sending `role: host`.
- Old host commands are rejected by epoch; old media responses by `mediaId`; duplicate/old reliable control by sequence.
- Replacing media invalidates prior requests, manifest, piece ownership, player source, and service-worker reads atomically at the page/application level.
- Authenticate room creation/invites; use unguessable short-lived bearer invite tokens for guests and server-authoritative role assignment. Avoid placing persistent host secrets in URLs or browser storage.
- Validate every WebSocket and DataChannel message schema, protocol version, room/media/peer binding, length, sequence and rate. Set WebSocket max payload, per-peer message rates, in-flight request limits, queue byte caps, allowed file-size cap, and room participant cap.
- Escape all user text at rendering boundaries. Never render remote chat/name/filename through untrusted HTML.
- Integrity hashes are cryptographic and bound to an authenticated host manifest. TURN credentials are short lived and supplied by configuration/service; public hard-coded relay credentials are not production credentials.

## 12. Incremental Migration

1. Treat current 24-test state as baseline; keep root `server.js` as compatibility entrypoint.
2. Test `RoomManager`, signaling envelopes, controller, chunk store, and scheduler through real modules before moving logic.
3. Introduce protocol validation/envelopes and host epoch while retaining existing message handlers behind a versioned compatibility boundary.
4. Add and test control channel negotiation before moving play/media metadata messages to it. Keep old routing until both sides negotiate capability.
5. Move availability/chunk request messages to the module and then implement authenticated manifest verification.
6. Tighten service-worker ranges and cancellation against real fixtures.
7. Add persistence and compaction only after event categories and recovery policy are approved.
8. Remove duplicate mock implementations only after equivalent real-module tests pass.

Each step is independently reviewable; no repository-wide rewrite is planned.
