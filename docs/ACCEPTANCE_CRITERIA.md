# Acceptance Criteria

Each scenario is a requirement-level acceptance criterion. Test types are Unit, Live, Browser, Network, Device, and Soak.

The acceptance environment must record browser version, operating system, media fixture, network type, participant count, and whether each result is measured or simulated.

## FR-01 Room creation

### FR-01-AC1 Unique room

**Given** no room exists for the requested name
**When** an authenticated host sends a create-room request
**Then** the server creates one room and returns a unique room ID and invite link
**Test:** Live room lifecycle test

### FR-01-AC2 Duplicate room

**Given** a room name/ID already exists
**When** another participant requests creation
**Then** the server does not replace or merge the existing room
**Test:** Live room lifecycle test

## FR-02 Room joining

### FR-02-AC1 Invite join

**Given** a valid invite link
**When** a guest opens it and submits a display name
**Then** the guest receives JOINED_ROOM and appears once in the participant roster
**Test:** Browser invite-link test

### FR-02-AC2 Invalid invite

**Given** an unknown or expired room
**When** a guest submits the invite
**Then** the application shows a clear unknown-room or expired-room error
**Test:** Live and browser negative test

## FR-03 Room isolation

### FR-03-AC1 Peer isolation

**Given** peers in room A and room B
**When** room A sends signaling, chunk, chat, or playback traffic
**Then** room B receives none of it
**Test:** Live three-peer isolation test

### FR-03-AC2 State isolation

**Given** two simultaneously active rooms
**When** one room shares metadata or media
**Then** the other room does not initialize or display that media
**Test:** Browser multi-room test

## FR-04 Media selection

### FR-04-AC1 Supported file

**Given** a host selected a supported MP4 or WebM file
**When** metadata is published
**Then** every guest receives size, name, MIME type, chunk size, and chunk count
**Test:** Browser transfer test

### FR-04-AC2 Unsupported file

**Given** an unsupported container or codec
**When** the host attempts to share it
**Then** the application explains the unsupported format and does not label the media ready
**Test:** Browser negative test

## FR-05 P2P chunk transfer

### FR-05-AC1 Bulk transfer

**Given** a host and two guests
**When** the host and eligible guests exchange 64 KiB chunks
**Then** transfer occurs through the bulk WebRTC channel and not the signaling WebSocket
**Test:** Browser packet/data-channel instrumentation

### FR-05-AC2 Mesh completion

**Given** at least one complete and one partial peer
**When** the scheduler runs
**Then** every missing peer can receive every chunk from an eligible source within the network-recovery target
**Test:** Browser chunk recovery test

## FR-06 Cryptographic media integrity

### FR-06-AC1 Exact manifest

**Given** a host-signed or authenticated manifest with one hash per chunk
**When** a chunk is received
**Then** the chunk is stored and seeded only if index and cryptographic hash match
**Test:** Unit and browser corruption test

### FR-06-AC2 Forged checksum

**Given** an attacker supplies a correct Adler-32 value for arbitrary bytes
**When** the payload is received
**Then** cryptographic verification rejects it and it is never marked owned
**Test:** Browser malicious-peer test

### FR-06-AC3 Reconstruction

**Given** all received chunks are verified
**When** the file is reconstructed
**Then** the result is byte-for-byte equal to the host file
**Test:** Browser range and byte comparison test

## FR-07 Progressive playback

### FR-07-AC1 Before completion

**Given** a guest with only the initial metadata and playable prefix
**When** the media is browser-validated as playable
**Then** playback can begin before the guest owns every chunk
**Test:** Browser progressive-playback test

### FR-07-AC2 Missing future data

**Given** playback reaches a range not yet owned
**When** no eligible source completes the range promptly
**Then** the UI enters buffering/recovery rather than silently returning stale or zero-byte media
**Test:** Browser delayed-range test

## FR-08 Host playback authority

### FR-08-AC1 Forged control

**Given** a guest or modified peer sends a playback command
**When** another guest receives it
**Then** the guest rejects it unless the sender is the authenticated current host
**Test:** Browser malicious-peer test

### FR-08-AC2 Valid control

**Given** an authenticated host issues play, pause, or seek
**When** the corresponding guest channel delivers it
**Then** the guest applies the action and host timeline
**Test:** Browser two/three-peer playback test

## FR-09 Late joining

### FR-09-AC1 Timeline catch-up

**Given** playback is active and a new guest joins
**When** it receives metadata and the current host beacon
**Then** it starts within 1000 ms of the host timeline after enough chunks are playable
**Test:** Browser late-join test

### FR-09-AC2 Late participant isolation

**Given** a new guest joins an active room
**When** old room messages or peer state arrive
**Then** stale data does not change the current timeline or room membership
**Test:** Browser late-join/reconnect test

## FR-10 Smooth drift correction

### FR-10-AC1 Deadband

**Given** absolute drift is below 30 ms
**When** synchronization runs
**Then** playback rate returns to 1.00×
**Test:** Unit real-controller test

### FR-10-AC2 Rate correction

**Given** absolute drift is from 30 ms to 1000 ms
**When** synchronization runs
**Then** playback rate is proportional and remains between 0.92× and 1.08×
**Test:** Unit and 30-minute browser/network test

### FR-10-AC3 No seek for small drift

**Given** absolute drift remains below 1000 ms
**When** rate correction operates
**Then** no hard seek is executed
**Test:** Unit and browser drift test

## FR-11 Hard seek

### FR-11-AC1 Large drift

**Given** absolute drift is above 1000 ms
**When** target chunks are available and re-seek cooldown is elapsed
**Then** one hard seek occurs and playback resumes at 1.00×
**Test:** Browser drift test

### FR-11-AC2 Unavailable target

**Given** absolute drift is above 1000 ms but target chunks are unavailable
**When** synchronization runs
**Then** no seek occurs and urgent retrieval is started
**Test:** Browser partial-transfer test

## FR-12 Multi-peer seeding

### FR-12-AC1 Piece announcement

**Given** a guest verifies a chunk
**When** storage completes
**Then** eligible peers receive a HAVE_PIECE announcement
**Test:** Browser data-channel test

### FR-12-AC2 Guest seed

**Given** guest A owns chunks and guest B needs them
**When** the host is unavailable
**Then** guest B receives the chunks from guest A
**Test:** Browser host-removal test

## FR-13 Chunk scheduling

### FR-13-AC1 Urgent first

**Given** missing chunks in the player's active range
**When** scheduling runs
**Then** urgent chunks are assigned before background chunks
**Test:** Unit scheduler test

### FR-13-AC2 Rarest-first

**Given** no urgent chunks
**When** background chunks are selected
**Then** lower swarm availability is preferred for first assignment
**Test:** Unit scheduler test

## FR-14 Chunk retry and backpressure

### FR-14-AC1 Timeout retry

**Given** a chunk request passes REQUEST_TIMEOUT_MS
**When** an alternate source exists
**Then** the request moves to that source and does not remain duplicate-inflight
**Test:** Browser chunk stall test

### FR-14-AC2 Backpressure

**Given** bulk bufferedAmount reaches the high watermark
**When** additional responses are ready
**Then** sending pauses until bufferedAmount reaches the low watermark
**Test:** Unit/mock-channel and browser backpressure test

### FR-14-AC3 Deduplication

**Given** duplicate chunk requests or duplicate payload announcements occur
**When** queues drain
**Then** only one owned copy is stored and each payload is sent once when already queued
**Test:** Unit and browser backpressure test

## FR-15 Dual data channels

### FR-15-AC1 Channel separation

**Given** a WebRTC peer connection
**When** negotiation completes
**Then** sync-stream and bulk-stream channels are open and carry their separate message classes
**Test:** Browser WebRTC test

### FR-15-AC2 Sync independence

**Given** bulk sending is at high watermark
**When** the host sends an authorized control
**Then** sync-stream delivery is not blocked behind bulk payload queueing
**Test:** Browser backpressure/control test

## FR-16 WebRTC negotiation and ICE

### FR-16-AC1 Candidate queue

**Given** ICE candidates arrive before remote description
**When** remote description is set
**Then** all valid candidates are applied
**Test:** Browser signaling test

### FR-16-AC2 ICE restart

**Given** ICE failure or persistent disconnection
**When** reconnection runs
**Then** new ICE credentials are negotiated within the recovery target
**Test:** Browser fault-injection test

### FR-16-AC3 Path detection

**Given** a selected candidate pair exists
**When** diagnostics are queried
**Then** direct or TURN-relayed status matches getStats selected candidates
**Test:** Network and browser test

## FR-17 Temporary reconnection

### FR-17-AC1 Signaling reconnect

**Given** signaling socket closes unexpectedly
**When** the client reconnects
**Then** the client rejoins its previously valid room without duplicate membership
**Test:** Browser WebSocket fault test

### FR-17-AC2 Peer reconnect

**Given** peer ICE is temporarily disconnected
**When** it returns within 15 seconds
**Then** no peer departure is fabricated and chunk state resumes
**Test:** Browser/network fault test

### FR-17-AC3 Failed peer

**Given** peer state remains failed
**When** bounded reconnect attempts finish
**Then** the user sees reconnecting/failed and can rejoin
**Test:** Browser/network fault test

## FR-18 Chat

### FR-18-AC1 Room-local delivery

**Given** a participant in room A
**When** they send a text message
**Then** only room A participants receive it and it is timestamped
**Test:** Live and browser chat test

### FR-18-AC2 Safe rendering

**Given** chat text or a display name contains HTML characters
**When** rendered
**Then** it is displayed literally and executes no markup
**Test:** Browser XSS-safe rendering test

### FR-18-AC3 Sender identity

**Given** a participant sends a caller-supplied sender field
**When** the server broadcasts it
**Then** the server derives sender identity from its peer record
**Test:** Live spoofing test

## FR-19 Adaptive compaction

### FR-19-AC1 RTT tiers

**Given** RTT enters configured low, medium, or high tiers
**When** low-priority updates arrive
**Then** coalescing windows adapt within documented 250 ms to 3000 ms bounds
**Test:** Unit/state-engine test

### FR-19-AC2 Critical losslessness

**Given** a JOINED, HOST_CHANGED, playback control, or chunk-integrity event
**When** telemetry is compacted
**Then** the critical event is never dropped
**Test:** Unit/state-engine test

## FR-20 Persistence

### FR-20-AC1 Controlled restart

**Given** room and state records exist
**When** the server restarts deliberately
**Then** only records not marked expired are restored
**Test:** Live SQLite restart test

### FR-20-AC2 Conflict resolution

**Given** two concurrent writes carry version vectors
**When** state is reconciled
**Then** LWW rules are deterministic and documented
**Test:** Unit persistence concurrency test

### FR-20-AC3 Media exemption

**Given** the browser cache does not persist media
**When** room state is restored
**Then** no stale media bytes are assumed available
**Test:** Live/persistence test

## FR-21 Diagnostics

### FR-21-AC1 Actual peer metrics

**Given** peers are connected
**When** diagnostics refresh
**Then** path, channel state, bytes, chunks, skew, and RTT represent the live state
**Test:** Browser diagnostics test

### FR-21-AC2 No fake results

**Given** no selected candidate pair or completed measurement exists
**When** the UI renders
**Then** it shows unknown/checking rather than guessed Direct P2P or TURN status
**Test:** Browser state test

## FR-22 Error handling

### FR-22-AC1 Recoverable error

**Given** a recoverable transfer failure
**When** the UI receives it
**Then** the UI offers retry/rejoin and logs a bounded actionable error
**Test:** Browser fault test

### FR-22-AC2 Terminal error

**Given** no supported source or unsupported media remains
**When** the error is terminal
**Then** the application does not claim playback or room health
**Test:** Browser negative test

## NFR-01 Room capacity

### NFR-01-AC1 Reliable four participants

**Given** a healthy LAN and 2–4 participants
**When** each joins and performs play/pause/chat/chunk transfer
**Then** no unrecoverable failure occurs in a 30-minute session
**Test:** Device/Browser soak

### NFR-01-AC2 Ninth participant (expanded room limit)

**Given** eight participants already occupy a room
**When** a ninth joins
**Then** it receives a documented capacity/upgrade response rather than an undefined mesh
**Test:** Browser capacity test

## NFR-02 Startup time

### NFR-02-AC1 Guest playable within target

**Given** a healthy network and defined supported fixture
**When** a guest opens the invite and joins
**Then** the guest reaches playable state within 5 seconds
**Test:** Browser measured test, 10 samples

## NFR-03 Median steady-state drift

### NFR-03-AC1 Median drift

**Given** a 30-minute healthy-network 2–4 participant session
**When** absolute drift samples are analyzed
**Then** the median remains below 100 ms
**Test:** Real-browser/network measured test

## NFR-04 95th percentile drift

### NFR-04-AC1 P95 drift

**Given** the same 30-minute healthy-network session
**When** absolute drift samples are analyzed
**Then** P95 remains below 300 ms
**Test:** Real-browser/network measured test

## NFR-05 Playback-rate bounds

### NFR-05-AC1 Automated rate

**Given** any automatic synchronization correction
**When** playback is measured
**Then** the HTML5 playbackRate remains 0.92×–1.08× inclusive
**Test:** Unit and browser measured test

## NFR-06 Session duration

### NFR-06-AC1 30-minute soak

**Given** 2–4 participants and healthy network
**When** the room runs for 30 minutes
**Then** no unrecoverable freeze, disconnection, integrity failure, or memory growth stops operation
**Test:** Browser/device soak

## NFR-07 Media integrity

### NFR-07-AC1 Exact reconstruction

**Given** a host file and completed peer reconstruction
**When** SHA-256 or byte comparison is performed
**Then** every peer reconstruction is identical to the host file
**Test:** Browser byte/hash test

## NFR-08 Signaling media isolation

### NFR-08-AC1 Zero media payload

**Given** packet capture or server instrumentation
**When** media transfer occurs
**Then** signaling server traffic contains zero video/audio payload bytes
**Test:** Network capture and live server test

## NFR-09 Network recovery

### NFR-09-AC1 Recoverable interruption

**Given** signaling or peer network is interrupted for a recoverable interval
**When** it returns
**Then** stable operation resumes within 15 seconds or a retry/rejoin state is explicit
**Test:** Network fault test

## NFR-10 Security isolation

### NFR-10-AC1 Cross-room denial

**Given** two rooms exist
**When** any peer uses guessing or crafted traffic to reach the other room
**Then** the server and peers deny it
**Test:** Security/live negative test

## NFR-11 Host security

### NFR-11-AC1 Unauthorized command denial

**Given** a non-host sender and a victim guest
**When** forged play/pause/seek is received
**Then** the victim ignores it
**Test:** Security/browser negative test

## NFR-12 Availability

### NFR-12-AC1 Cleanup

**Given** every participant disconnects
**When** close and heartbeat cleanup complete
**Then** room and peer state are removed
**Test:** Live lifecycle test

### NFR-12-AC2 Host failover

**Given** the host disconnects
**When** failover is approved
**Then** exactly one valid authority is selected or the room enters explicit no-authority state
**Test:** Live/browser failover test

## NFR-13 Browser compatibility

### NFR-13-AC1 Supported browser

**Given** the documented supported Chrome/Edge versions
**When** room/media tests execute
**Then** required features pass
**Test:** Browser matrix

### NFR-13-AC2 Unsupported browser

**Given** WebRTC/data channels/service workers are unavailable
**When** the application loads
**Then** unsupported features are disclosed before room use
**Test:** Browser negative test

## NFR-14 Observability

### NFR-14-AC1 Evidence labels

**Given** any CSV or benchmark report
**When** it is viewed
**Then** each metric identifies measured or simulated source, environment, sample count, and limitations
**Test:** Documentation/benchmark inspection

## NFR-15 Resource bounds

### NFR-15-AC1 Queue bounds

**Given** a faulty peer or repeated requests
**When** 30-minute operation or 100 reconnect cycles complete
**Then** telemetry, inflight, send, and retry structures remain at documented bounds
**Test:** Browser/soak unit test

## SM-01 Supported containers

### SM-01-AC1 MP4/WebM support

**Given** a browser and a declared MP4 or WebM fixture
**When** the browser capability check runs
**Then** only codecs/container combinations that pass `canPlayType` and a real decode probe are offered
**Test:** Browser capability matrix

## SM-02 Initial supported-test profile

### SM-02-AC1 Reference fixture

**Given** the approved fixture is fast-start MP4 or WebM with one audio track and under 1080p
**When** the room runs in the healthy-network profile
**Then** startup and transfer targets are measured against that fixture
**Test:** Browser measured test

## SM-03 Explicit exclusions

### SM-03-AC1 Unsupported feature disclosure

**Given** a DASH/HLS, DRM, encrypted, MPEG-TS, or transcoding requirement
**When** a user attempts to use it
**Then** the product rejects or clearly labels it outside MVP scope
**Test:** Browser negative test

## SM-04 Network assumptions

### SM-04-AC1 Healthy network evidence

**Given** a healthy test LAN/WAN with direct, STUN, or configured TURN connectivity
**When** required metrics are recorded
**Then** the report identifies NAT type, relay/direct path, bandwidth, loss, and latency
**Test:** Network and device measured test

## ER-01 No supported peers

### ER-01-AC1 Unavailable source state

**Given** no peer advertises a required chunk
**When** a guest requests it
**Then** the guest sees unavailable-source/retry status and does not claim complete media
**Test:** Browser partial-source test

## ER-02 Missing chunk

### ER-02-AC1 Alternate-source retry

**Given** a missing chunk times out
**When** another source advertises it
**Then** the request is retried from that source
**Test:** Browser chunk recovery test

## ER-03 Corrupt chunk

### ER-03-AC1 Reject and re-request

**Given** a received chunk fails cryptographic verification
**When** it is processed
**Then** it is removed/rejected, not seeded, and re-requested from another source
**Test:** Browser corrupt-payload test

## ER-04 Service-worker restart

### ER-04-AC1 Page fallback

**Given** a service worker restarts
**When** a range request is made
**Then** verified pieces are retrievable from the owning page without stale worker metadata
**Test:** Browser worker-stop/range test

## ER-05 Signaling disconnect

### ER-05-AC1 Rejoin once

**Given** signaling disconnect occurs
**When** the client reconnects
**Then** membership is rejoined once and duplicate peer membership is absent
**Test:** Browser WebSocket reconnect test

## ER-06 ICE disconnected

### ER-06-AC1 Graceful reconnect window

**Given** a peer enters ICE disconnected
**When** the connection returns within 15 seconds
**Then** no false PEER_LEFT or room departure is emitted
**Test:** Browser ICE fault test

## ER-07 ICE failed

### ER-07-AC1 Bounded rebuild

**Given** ICE reaches failed
**When** restart/rebuild completes or its bound expires
**Then** the UI reports connected or explicit reconnect/failed state
**Test:** Browser ICE fault test

## ER-08 Host disconnect

### ER-08-AC1 No unauthorized promotion

**Given** the host disconnects
**When** failover is considered
**Then** exactly one authenticated valid host is promoted or the room enters no-authority state
**Test:** Live/browser failover test

## ER-09 Autoplay blocked

### ER-09-AC1 Activation control

**Given** browser autoplay policy rejects playback
**When** the guest receives play authorization
**Then** an explicit activation control is shown and playback starts only after the gesture
**Test:** Browser autoplay test

## ER-10 Browser unsupported

### ER-10-AC1 Feature disclosure

**Given** required WebRTC, service-worker, or codec support is absent
**When** the application loads
**Then** the user receives a specific unsupported-feature message
**Test:** Browser capability negative test

## DR-01 through DR-09 Documented decisions

### DR-AC1 Requirement precedence

**Given** README, synopsis, implementation, or benchmark text conflicts
**When** work is planned or reported
**Then** DR-01 through DR-09 govern the decision and any deviation is explicitly documented
**Test:** Requirements and documentation review

### DR-AC2 Contradiction compliance

**Given** an implementation or test
**When** it claims 16 KiB, ±15%, 4000 ms hard-seek, unlimited scale, or physical-device evidence
**Then** it must either use the superseding PRD decisions or record a separately approved requirement change
**Test:** Source, test, and documentation audit
