# Architecture Decision Records

Status: proposed decisions for architecture review. Approval is required before implementation of significant protocol/security/storage changes.

## ADR-001: Add a separate reliable ordered control DataChannel

- **Status:** Proposed
- **Context:** Current implementation has `sync-stream` for both playback controls and beacons, while `bulk-stream` carries media. The sync channel is unordered and `maxRetransmits: 0`; host play/pause/seek can be lost. Bulk is reliable but can accumulate large media queues.
- **Decision:** Add `control-stream`, ordered and reliable, dedicated to state-changing playback commands, media announcements/replacement, and room playback snapshots. Keep `sync-stream` unordered/unreliable for frequent latest-wins beacons. Keep `bulk-stream` reliable for chunks, requests, and availability.
- **Trade-offs:** One additional DataChannel per peer increases channel negotiation, SCTP stream use, state tracking, and tests. Reliable ordered control may wait behind earlier control messages and retransmission can increase command latency under loss. Keeping it separate from bulk prevents application-level bulk queue head-of-line and keeps the fast beacon path lossy/low-latency, but all channels share one PeerConnection/network congestion path and do not guarantee priority or zero delay.
- **Alternatives considered:** (1) Keep controls on lossy sync channel: rejected because commands may be dropped. (2) Put controls on bulk: rejected because chunk backpressure and ordered transfers can delay state transitions. (3) Route controls through WebSocket only: viable fallback, but introduces signaling-server availability dependency for live controls and violates the intended direct peer control path.
- **Consequences:** Channel must be negotiated with protocol capability/version. Playback authority, epoch/sequence validation, reconnect snapshots, and closed-channel UX are prerequisites. Do not add the channel until the backlog's protocol and authority tasks pass.

## ADR-002: Retain current Node/Express/ws and browser WebRTC stack

- **Status:** Proposed
- **Context:** Existing room lifecycle, static hosting, WebSocket signaling, browser PeerConnections, service worker, and chunk data path have working behavior and local test coverage.
- **Decision:** Refactor behind modules and tests rather than replace the stack.
- **Trade-offs:** Existing code has substantial coupling and the tests contain duplicate/mock logic; extraction needs migration work. This is less risky than a full rewrite but may preserve some legacy constraints.
- **Consequences:** Keep root `server.js` compatibility entry and migrate one boundary at a time.

## ADR-003: Server-issued room authority and host epochs

- **Status:** Proposed
- **Context:** Current host role is assigned by first arrival and client playback listeners do not verify message source.
- **Decision:** Room manager assigns host and increments `hostEpoch`; room creation returns host capability and guest invitations are scoped/expiring. DataChannel sender identity is bound to the peer record created from server membership. Controls are accepted only from current `hostId` and `hostEpoch`.
- **Trade-offs:** Invite/capability lifecycle and recovery become more complex; a compromised room creator remains authoritative until a valid transfer. Epochs do not defend against compromised host clients.
- **Consequences:** Client-supplied role is ignored; host departure enters explicit eligibility-based failover or `NO_AUTHORITY`.

## ADR-004: Versioned messages with media IDs, host epoch, sequence and idempotency

- **Status:** Proposed
- **Context:** Existing messages lack consistent version, room/media binding, ordering and stale-message rejection.
- **Decision:** All critical messages use the common envelope in `PROTOCOL.md`. Reliable control sequence is monotonic per host epoch; media messages carry `mediaId`; retries carry `messageId`/`requestId`.
- **Trade-offs:** More bytes and validation code; coordinated rollout required.
- **Consequences:** Start with protocol negotiation and dual-version compatibility; reject unknown major versions rather than guess.

## ADR-005: Cryptographic chunk manifest replaces Adler-32 as trust boundary

- **Status:** Proposed
- **Context:** Adler-32 detects accidental corruption but a malicious peer can generate matching checksums for altered payloads.
- **Decision:** Host authenticates manifest metadata and SHA-256 hashes per chunk, or a Merkle root with per-chunk proofs. A piece is stored, advertised, served, or used by the player only after verification.
- **Trade-offs:** Manifest generation/storage cost scales with chunk count; whole-file signing takes time before announce. Merkle proof reduces metadata transfer but adds proof code.
- **Consequences:** Use a manifest digest bound to `mediaId` and host authority. Retain Adler-32 only as a low-cost diagnostic if useful, never as acceptance/authenticity.

## ADR-006: SQLite persistence is for room/control state, not media bytes

- **Status:** Proposed
- **Context:** Synopsis requires transactional SQLite and state survival; storing media bytes in SQLite is not necessary and would inflate database and I/O costs.
- **Decision:** Persist room metadata, host epoch, media manifest digest, durable control/state snapshots, critical event IDs and expiry. Do not persist live sockets, ICE, secrets, or media chunks.
- **Trade-offs:** Restart restores room/control metadata but guests may need to rejoin and media source may be unavailable. A database event log grows unless compacted and expired.
- **Consequences:** Recovery must verify active host/source availability before resuming; use migrations, transactions and expiry policies.

## ADR-007: Compact only replaceable low-priority state

- **Status:** Proposed
- **Context:** Research synopsis specifies 250–3000 ms adaptive delta-compaction windows but critical commands/membership must not be lost.
- **Decision:** Coalesce telemetry and replaceable state by room/media/peer/type; critical room lifecycle, host epoch, media replacement, and playback commands bypass compaction and persist transactionally.
- **Trade-offs:** Compaction reduces writes but snapshots may be delayed up to the configured upper bound. Incorrect classification risks lost events.
- **Consequences:** Every message type needs a documented criticality and compaction key. Tests prove critical events survive batching and restart.

## ADR-008: Keep service worker stateless with page-owned verified chunk store

- **Status:** Proposed
- **Context:** A worker may restart at any time and its memory is not durable; current page fallback already exists.
- **Decision:** Page `ChunkStore` is authoritative for verified media pieces. Service worker handles validated single-range HTTP responses and asks the owning page for pieces. Worker memory may cache but is disposable.
- **Trade-offs:** MessageChannel round trips per piece and page lifetime coupling; no playback source if owning page is terminated.
- **Consequences:** Add bounded wait/cancel behavior and explicit unavailable-page handling; never infer verified availability from worker cache alone.

## ADR-009: Constrain MVP to four participants

- **Status:** Proposed
- **Context:** PRD sets 2–4 participant reliable capacity and mesh costs grow with peer count.
- **Decision:** Enforce or clearly signal the four-participant room cap. Evaluate larger groups only with measured mesh cost and a topology proposal.
- **Trade-offs:** Restricts demonstrations but avoids unsupported scalability claims.
- **Consequences:** Capacity failure needs a clear UI/protocol response.

## ADR-010: Existing 64 KiB chunk and playback limits from PRD remain normative

- **Status:** Proposed
- **Context:** Code, synopsis, README, and tests conflict.
- **Decision:** Follow approved PRD: 64 KiB chunks; auto playback rate 0.92×–1.08×; deadband <30 ms; smooth correction through 1000 ms; hard-seek only above 1000 ms when data is ready.
- **Trade-offs:** Changes will be needed in current code. Chunk size should be revisited only with measured benchmark evidence and an approved requirement revision.
- **Consequences:** Real controller tests must import the actual module. Legacy benchmark/simulation labels must not imply these requirements have been met.

## ADR-006/007 implementation contract - 2026-12-13

One Node signaling process owns a local better-sqlite3 database (data/rooms.sqlite under p2p-watch-party, WATCH_DB overrides it). Keep it outside public and version control. Use WAL, foreign keys, FULL synchronization, user_version migrations and synchronous transactions. No external service or browser database is involved.

| Fields | Author | Retention and conflict rule |
|---|---|---|
| Room generation, creation, expiry, membership, roles, peer identity, host and epoch | Server only, after admission or departure | Durable snapshot and append-only transition in one transaction. Room version orders membership. Fresh generation on name reuse. |
| Display name, chat text | Admitted sender for self only | Durable membership and chat events. Server supplies identity and receipt time. Deduplicate by generation, peer and v1 message ID. Identical text with a new ID is a new message. |
| Media ID, SHA-256 of concatenated lowercase per-piece hashes, playback action, position, rate, state | Current host only | Durable metadata and ordered commands or snapshots. Check epoch, current media and increasing sequence. WebRTC remains authoritative for live delivery. Never replay a historical command into a new live epoch. |
| Integrity failure index | Reporting member, for current media only | Durable observation, never proof against another peer. Server records authorization failures separately. |
| Download count and buffered milliseconds | Each admitted peer for itself | Replaceable diagnostic snapshot per room generation, media, peer and type. Retain highest sequence and covered receipt interval. No client may write another peer's fields. |
| Sockets, SDP/ICE, raw invites and resume tokens, live RTT, clock samples, pending diagnostic windows, beacons, chunk maps, media and keys | Live transports and local players | Ephemeral. Only one-way verifiers of random resume capabilities survive for restart. No files, chunks or hash pages enter SQLite. |

A version vector compares component counters to identify causal dominance, equality or concurrency. Only mergeable metadata can use this rule. Preserve concurrent candidates and choose one deterministically by a logical last-write-wins (LWW) order of logical timestamp then author ID. Duplicate dots are idempotent, conflicting reuse is invalid. Single-author diagnostics reduce to one sequence. Never use client wall clocks or LWW for host authority, chat, membership or commands.

Replace only diagnostic snapshots. Measure WebSocket ping/pong RTT on the server. Use 250 ms below 100 ms, 1000 ms below 300 ms and 3000 ms otherwise, anchored at first pending receipt. Critical events commit independently before server publication. No batching of WebRTC controls, signaling, chat or security events. A crash can lose an uncommitted diagnostic window. A failed durable write must be visible and must not publish success.

On startup recover unexpired rooms as disconnected metadata, fence old authority by advancing epoch and require fresh connections with valid resume proof. Rotate invites. Do not infer a media source, issue playback commands or auto-promote a media host from stored state. Expire abandoned recovery records and prune closed generations according to retention. Last committed control is historical. No offline delivery guarantee for unacknowledged client events.

Schema v1 uses a unique open name per random room generation. Each room mutation compares the database revision as well as membership version. Event ordinals order committed records. Diagnostics upsert only on higher sequence. The metadata repository stores concurrent vector maxima and chooses the highest logical stamp, breaking ties by lexically greatest author ID. This is an internal API. No live multi-author field or arbitrary vector mutation is exposed to browsers.

Active snapshots have a 24-hour lease refreshed before the final 12 hours. Disconnected peers have 15 seconds to resume, including after recovery of an active snapshot. A room with only disconnected members expires with the last proof. Closed generations retain events for 24 hours, with minute-based cleanup. Startup removes expired generations, including abandoned rooms, and cascades to dependent rows. A clean departure already fences the host. Recovery increments the host epoch only if a host is still recorded.

## 2026-12-14 - Optional encrypted media relay

The user approved an additional, independent WebSocket relay behind its own Cloudflare tunnel after confirmed guest admission with no usable ICE media path. WebRTC is primary. This decision permits the additional transport for failed links only. The room signaling service still carries no media. There is no file upload, disk cache or media HTTP endpoint on the relay.

Plan and trust boundary

1. Require reciprocal requests from current members of the same room. Bind short-lived, single-use lane tickets to an unpredictable pair. Keep the shared signing secret in the two processes and never persist tickets or key material in room history.
2. Exchange ephemeral P-256 public keys through authenticated room signaling. Protect each ordered browser-to-browser record with AES-GCM and bind it to the pair, participants, direction, lane and sequence. Signaling remains trusted for peer identity, as with SDP. A passive relay can observe traffic volume and timing.
3. Use separate bulk and timing sockets with bounded queues. Preserve the existing chunk size, hashes, media identity, host authority and playback checks. Close failed or superseded pairs and expose the actual route.
4. Test real browsers with ICE deliberately denied, a separate relay process, unauthorized clients, channel failure, integrity, playback and normal direct operation. Measure the public route separately from loopback. Temporary tunnels require the serving PC to stay online.
