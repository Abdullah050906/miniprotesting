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
