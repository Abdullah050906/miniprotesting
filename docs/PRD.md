# Product Requirements Document

## 2026-12-13 playback amendment

The current playback milestone limits supported media to the documented H.264 MP4 fixtures with front or trailing indexes and optional AAC audio in the README. This supersedes the wider container requirements below for this milestone. A trusted HTTPS origin or local loopback is required for the guest player.

## 2026-12-13 capacity amendment

The requested expansion supersedes the four-person admission cap below. The server admits up to eight participants including the host and rejects the ninth. The original 2?4 person performance targets remain the baseline. Larger rooms are experimental pending WAN, device and soak measurements.

## 1. Product Summary

The P2P Watch Party is a room-based web application that lets one participant share a local video, lets up to four participants form a browser-to-browser media mesh, and keeps playback synchronized around a host-authoritative timeline.

The signaling server carries room membership, signaling, clock samples, and chat. It must not carry video payload bytes. Video is transferred in chunks over WebRTC data channels.

This document is normative for scope and requirements. The implementation, README, synopsis, and audit must comply with the decisions below or document a deviation.

## 2. Primary User Journeys

### 2.1 Host journey

1. Open the application.
2. Enter a display name and create or open a room.
3. Receive a unique room ID and invite link.
4. Select a supported local video.
5. Wait for at least one guest peer or start playback locally.
6. Establish P2P links and send/seed available chunks.
7. Start, pause, and seek the shared timeline.
8. Chat and observe room/peer diagnostics.
9. Recover from temporary signaling or peer-network interruption.

### 2.2 Guest journey

1. Open the host invite link.
2. Enter a display name and join the named room.
3. Establish P2P links with the host and eligible peers.
4. Receive and verify an initial portion of the media metadata and chunks.
5. Start playback when enough progressive data is playable.
6. Follow authorized host play, pause, and seek commands.
7. Smoothly correct small drift within the configured playback-rate limits.
8. Continue playback by receiving chunks from multiple peers.
9. Reconnect or catch up after a temporary network interruption.
10. Chat and inspect non-sensitive diagnostics.

## 3. Scope Decisions

### MVP

- Authenticated room membership for the target deployment model
- Room creation, invite joining, isolation, and host authority
- Supported local MP4 and WebM selection
- P2P chunk transfer with cryptographic verification
- Progressive playback before complete transfer
- Host play/pause/seek controls
- Late joining against the current host timeline
- Smooth rate stretching from 30 ms to 1000 ms
- Peer seeding, retry, and backpressure
- Chat
- Connection/recovery states
- Basic persisted room and participant state
- Honest diagnostics and test evidence

### Synopsis-specific research features

- 64 KiB uniform chunking under the resolved MVP decision
- Rarest-first scheduling and deadline-aware urgent scheduling
- NTP-style clock estimation over WebSockets
- Proportional playback-rate controller
- Adaptive telemetry compaction
- SQLite-backed transactional room/state persistence
- TURN/direct connection classification
- Benchmarks using repeatable real-browser and simulated workloads

### Optional enhancements

- Public internet hosting and production authentication
- Room passwords or owner accounts
- Browser-native persistent cache across room sessions
- Multi-host failover where the promoted peer is not a complete media source
- Voice/chat moderation and message history search
- Larger mesh or hierarchical topology beyond four reliable participants
- Adaptive bitrate or transcoding
- Mobile application packaging

## 4. Contradiction Resolution

| ID | Decision | Rationale |
|---|---|---|
| DR-01 | `PRD.md`, `ACCEPTANCE_CRITERIA.md`, and project invariants supersede marketing text and old README claims. | Requirements must have testable scope. |
| DR-02 | Room capacity is 2–4 participants for the MVP. No behavior is promised for 5 or more participants. | This is the measured NFR. |
| DR-03 | A 64 KiB uniform chunk size is adopted. The synopsis's 16 KiB proposal is superseded for the MVP. | It matches the implementation and test fixtures; it can be revisited after an evidence-based benchmark. |
| DR-04 | Normal playback-rate correction is limited to 0.92×–1.08×. | This preserves the README and project invariant over the implementation's conflicting ±15% configuration. |
| DR-05 | Hard seek is reserved for drift greater than 1000 ms, subject to available future chunks. | This matches the synopsis; the implementation's 4000 ms threshold is a defect. |
| DR-06 | Adler-32 is corruption detection only and is not sufficient as media integrity evidence. | The implementation must use a cryptographic manifest/hash. |
| DR-07 | SQLite persistence is required for defined room state, but user media chunks need not be persisted by default. | The synopsis requires SQLite; the MVP does not require indefinite browser media caching. |
| DR-08 | Public STUN/TURN availability is unguaranteed unless configured and tested. | Public relay services are dependencies, not verified infrastructure. |
| DR-09 | Local browser results are not evidence of physical WAN or mobile behavior. | Test claims must identify environment and fixture. |

## 5. Supported Media and Network Assumptions

### SM-01 Supported containers

- MP4: browser-supported H.264/AVC or VP9/AV1 where playback capability is confirmed
- WebM: VP8/VP9/AV1 in a browser-supported container
- The selected file must expose progressive metadata and be playable with HTML5 range requests

### SM-02 Initial supported-test profile

- One fixed, known-size media file
- A 64 KiB chunk-aligned transfer model
- Fast-start MP4 or WebM metadata near the beginning
- Stereo audio and under 1080p for MVP reliability testing

### SM-03 Explicit exclusions

- MPEG-TS, DASH/HLS manifests, DRM, encrypted media, and transcoding
- Multiple audio tracks or subtitles in the MVP
- Guaranteed support for every codec and container browser vendors claim to read

### SM-04 Network assumptions

- IPv4 or IPv6 LAN/WAN connectivity
- One signaling WebSocket connection
- STUN for NAT discovery
- Configured TURN for environments that cannot establish direct peer links
- 2–4 participants in a healthy-network test
- No claim of progress with packet loss, NAT, or device sleep outside tested recovery limits

## 6. Functional Requirements

### FR-01 Room creation

The host creates a unique room, receives an invite link, and becomes the only initial authority.

### FR-02 Room joining

Guests join a room by invite link or room ID and receive membership confirmation.

### FR-03 Room isolation

Messages, chunks, metadata, chat, and playback state from one room cannot reach another room.

### FR-04 Media selection

The host selects one supported local video and publishes verified metadata.

### FR-05 P2P chunk transfer

The host and guests exchange 64 KiB binary chunks through WebRTC bulk data channels.

### FR-06 Cryptographic media integrity

Every chunk is verified against a host-signed or otherwise authenticated cryptographic manifest before storage or seeding.

### FR-07 Progressive playback

A guest may start playback after enough initial data is available and the browser validates it as playable.

### FR-08 Host playback authority

Only the authenticated host may issue authoritative play, pause, and seek commands.

### FR-09 Late joining

A guest joining during playback receives the current timeline and enough media before synchronization and playback resume.

### FR-10 Smooth drift correction

Small drift uses proportional playback-rate stretching while normal playback remains between 0.92× and 1.08×.

### FR-11 Hard seek

Drift over 1000 ms may trigger one hard seek only after target chunks are available and the seek is host-safe.

### FR-12 Multi-peer seeding

Guests advertise and seed chunks they have verified to eligible peers.

### FR-13 Chunk scheduling

Urgent playback ranges precede background scheduling; background scheduling uses rarest-first behavior.

### FR-14 Chunk retry and backpressure

Missing or timed-out chunk requests are retried, inflight work is bounded, duplicate sends are avoided, and bulk channel pressure is respected.

### FR-15 Dual data channels

The sync channel carries low-latency playback telemetry/control; the bulk channel carries media and chunk metadata.

### FR-16 WebRTC negotiation and ICE

Peers exchange SDP and ICE candidates, preserve candidates received before remote descriptions, and distinguish direct and relayed paths.

### FR-17 Temporary reconnection

Temporary signaling, ICE, and peer failures enter a bounded reconnect/restart path instead of immediately destroying healthy sessions.

### FR-18 Chat

Participants send and receive room-local text messages without HTML interpretation.

### FR-19 Adaptive compaction

Low-importance repeated telemetry or state updates are coalesced according to measured network health while critical playback and room events remain lossless.

### FR-20 Persistence

Defined room, participant, and state records survive a controlled server restart and are reconstructed deterministically.

### FR-21 Diagnostics

The UI reports actual peer state, direct/relay path, RTT, skew, playback rate, chunk availability, and transfer progress.

### FR-22 Error handling

The UI exposes retryable and terminal media/network errors and does not silently continue with corrupted, stale, or cross-room state.

## 7. Non-Functional Requirements

### NFR-01 Room capacity

The system must support 2–4 participants reliably in the defined healthy-network test.

### NFR-02 Startup time

A guest in a healthy LAN test must reach playable state within 5 seconds of joining with the defined supported test file.

### NFR-03 Median steady-state drift

The median absolute playback drift for each guest must be below 100 ms over a 30-minute steady-state healthy-network session.

### NFR-04 95th percentile drift

The 95th percentile absolute playback drift must remain below 300 ms over the same 30-minute healthy-network session.

### NFR-05 Playback-rate bounds

Normal synchronization correction must remain within 0.92×–1.08×. Manual changes are outside automatic synchronization.

### NFR-06 Session duration

A healthy 2–4 participant room must remain usable for 30 minutes without unrecoverable failure.

### NFR-07 Media integrity

The reconstructed file must be exact byte-for-byte equal to the host file.

### NFR-08 Signaling media isolation

The signaling server must carry zero video or audio payload bytes.

### NFR-09 Network recovery

A recoverable signaling or peer connection interruption must reach stable connected/open state within 15 seconds or present a clear retry/rejoin state.

### NFR-10 Security isolation

One room's participant must not access another room's media, chat, SDP, ICE, or playback controls.

### NFR-11 Host security

A playback command must be accepted only from an authenticated, current room host.

### NFR-12 Availability

Room cleanup and host failover must not leave stale membership or orphan signaling records after controlled disconnect.

### NFR-13 Browser compatibility

The MVP must state and test supported Chrome/Edge versions for WebRTC data channels, service workers, range requests, and media playback.

### NFR-14 Observability

Exported performance data must be labeled measured or simulated and must include sample count and test environment.

### NFR-15 Resource bounds

The client must have bounded telemetry history, chunk inflight queues, chunk maps, send queues, and reconnect timers.

## 8. Error and Recovery Behavior

### ER-01 No supported peers

The UI tells the guest that required chunks are unavailable and provides retry/rejoin actions.

### ER-02 Missing chunk

The requesting peer marks the request stale, retries another source, and pauses target-area synchronization until enough future chunks exist.

### ER-03 Corrupt chunk

The peer rejects and does not store or advertise it, retries it from another source, and records an integrity failure.

### ER-04 Service-worker restart

Range reads may read pieces from the owning page until the worker is initialized or recoverable.

### ER-05 Signaling disconnect

The client reconnects with exponential backoff and rejoins the previously known room.

### ER-06 ICE disconnected

The peer remains visible during a short grace period and receives ICE restart or peer reconstruction.

### ER-07 ICE failed

The peer is marked reconnecting; TURN is attempted when configured and a bounded rebuild is allowed.

### ER-08 Host disconnect

The server promotes only according to an explicit policy. A promoted guest is not called Host unless its media/authority state is valid.

### ER-09 Autoplay blocked

The guest sees an explicit play/activation control and remains synchronized once playback starts.

### ER-10 Browser unsupported

The UI identifies unsupported WebRTC, service-worker, or media-codec requirements instead of presenting a false live state.

## 9. Requirement Priorities

### Essential MVP

FR-01 through FR-18, FR-21, FR-22, and NFR-01 through NFR-13 where applicable.

### Research features

FR-19 and FR-20; rarest-first/urgent scheduling under FR-13; clock estimation under FR-16/FR-10; NFR-14 benchmark evidence.

### Optional enhancements

Production account systems, room passwords, persistent browser cache, advanced moderation, HLS/DASH, transcoding, and scale beyond 4 participants.

## 10. Out of Scope

- Unlimited room capacity
- Guaranteed zero latency or zero buffering
- CDN/media-server ingestion
- Streaming encrypted DRM content
- Transcoding or adaptive bitrate delivery
- A distributed database across signaling servers
