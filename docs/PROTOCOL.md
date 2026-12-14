# Communication Protocol

## Large-video delivery update, 2026-12-13

For video, each guest requests at most 12 pieces per source and 24 across the mesh. Binary transfers retain a 12-piece aggregate limit. The worker reports the current playback read cursor to its owning page. Outstanding reads precede startup and MP4 index pieces, then contiguous prefetch in 48-piece groups. Within each group guests favor verified copies on other viewers, then request different index subsets based on sorted viewer IDs. The assignment is a preference. A single remaining source can supply all pieces. After a seek, skipped content is backfilled by rarity with different first choices for each viewer.

Source selection accounts for outstanding work, response latency, recent timeouts and available verified copies. Progress on an identified binary segment extends its deadline. Availability announcements batch for 25 ms. Each uploader visits pending receivers in round-robin order with four concurrent reads total and up to three active responses per receiver. The sender prioritizes player demand inside each queue and bypasses congested channels. Older peers can ignore the optional request priority field. The existing SHA-256 and media generation checks still gate storage and seeding.

A guest stuck seeking or buffering for 17 seconds can reopen the same media from verified page storage when new pieces arrive. Up to two automatic recovery attempts are allowed before manual retry, reset on resumed progress. The player requests a fresh timeline after recovery. A missing source, insufficient upload bandwidth or incompatible codec can still prevent playback.


## Implemented clock and playback synchronization, 2026-12-13

NTP_PING carries a unique pending t1 from performance.timeOrigin + performance.now(). Server arrival t2 and reply t3 use epoch milliseconds. At receipt t4 the client subtracts server processing from RTT and uses the symmetric four-timestamp offset. A legacy reply without t3 uses t2 for both server stamps. Nine samples are retained, with medians over up to five lowest-delay samples. Reordered, implausible and high-delay samples are discarded. Network asymmetry remains an error source.

The initiator opens ordered reliable control-stream with the playback-v1 protocol alongside the existing lossy sync-stream. Both peers must run this version. PLAY_CONTROL carries play, pause, seek or snapshot. SYNC_REQUEST asks the current host for a snapshot after connection or stale state. Each host frame includes version, roomId, mediaId, hostEpoch, sequence, revision, sentAt, position, rate and state. Sequence increases across packets. Revision changes for critical transitions. Beacons may update only an already established matching revision and state. The receiving peer record must match the signaling host. Samples over two seconds old or more than 250 ms in the future are ignored. Losing authority pauses playback and resets the controller. Membership promotion policy remains unchanged.

The controller projects position in seconds and applies a three-sample median and proportional gain of 0.35 per second, capped at 8 percent. The 30 ms deadband uses a 10 ms release margin. Corrective seeks require sustained drift greater than one second, buffered target data and a three-second cooldown. Commanded seeks and initial timeline alignment are distinct from corrective seeks. The adapter suspends correction during seeking, buffering and autoplay activation.


## Implemented binary transfer (2026-12-13)

The existing ordered, reliable WebRTC `bulk-stream` exchanges `BULK_HELLO` with version 1, room ID, 65536-byte chunk size and maximum frame size. Both ends must support the handshake and at least 16 KiB messages. There is no fallback to unchecked legacy chunks. The smaller advertised frame limit applies. The WebSocket carries no file data or hashes.

Only the current signaling host's peer connection can supply METADATA and HASHES. The WebRTC connection authenticates the source within this room's signaling trust model. No portable signature is issued. Metadata binds a fresh UUID mediaId, filename, MIME type, size, chunk size and count. Files must be nonempty and at most 1 GiB. The host hashes the file before announcement, in batches of eight chunks. HASHES pages carry the media ID, aligned start index and up to 128 SHA-256 digests in lowercase hex. Guests accept only exact page lengths and cannot overwrite accepted hashes. The guest requests only pieces with known hashes.

REQUEST_CHUNK includes mediaId, index and a positive uint32 requestId. Each response segment starts with 36 ASCII bytes for the media UUID followed by big-endian uint32 request ID, chunk index and byte offset, then payload. Ordered contiguous segments must fill exactly the expected chunk length. The guest verifies the digest before storage or advertisement. The last piece can be short. Duplicate, unsolicited, stale and out-of-order frames do not advance the request. A new request ID invalidates delayed responses to earlier attempts.

Each peer has up to 12 outstanding requests and 12 active responses. The application queue caps at 2 MiB and 1024 frames. The browser send buffer uses 1 MiB and 256 KiB high and low watermarks. Request deadlines start at three seconds and increase up to 15 seconds, checked on scheduler ticks. The expanded mesh uses 16 KiB transport frames for the same 64 KiB chunks. Each receiver caps outstanding work at 12 across all peers, initially requests up to three pieces per source, decreases concurrency on failure and increases it on verified delivery. Retries rotate sources, extend deadlines to 15 seconds and add a five-second cooldown after five failures. GET_HAVE requests inventory after metadata arrives and HAVE_CHUNKS batches new availability every 25 ms. Channel closure clears pending work. Reconnection reannounces availability while preserving verified chunks for the same media.

## Optional encrypted relay (2026-12-14)

The later, approved fallback applies only when WebRTC cannot establish a working peer link. It does not change media authority, manifests, chunk verification or the signaling media prohibition. The two WebSocket services have separate listeners, processes and origins. The room server advertises mediaRelay in WELCOME when it has a relay broker. Clients continue to attempt WebRTC first.

* Both admitted endpoints send a version 1 RELAY_REQUEST containing the current room, target and a fresh P-256 public key. The broker matches offers within 20 seconds against live sockets in the same room generation. It sends RELAY_READY separately to each, with the authenticated peer ID, keys, side, random pair ID, secure relay origin and two one-use HMAC-SHA256 tickets. Private keys stay in the browser. Only loopback tests use ws.
* Each peer connects twice to the media origin, sends a ticket as its first message and waits for READY on both connections. The relay validates the app origin, ticket signature, expiry (20 seconds) and slot uniqueness. Slots 0 and 2 form the bulk pipe. Slots 1 and 3 form the control and beacon pipe. Closing one closes the pair. There is no arbitrary destination routing or persistent media store.
* Each ordered record carries an encrypted kind byte (bulk JSON 0, binary 1, control 2 or sync 3), the existing payload of up to 16,384 bytes and a 16-byte GCM tag. ECDH derives a fresh AES-256 key. The 12-byte nonce starts with the sending slot, then seven zeros and a big-endian 32-bit counter starting at zero. Additional authenticated data binds protocol, room, pair and ordered endpoint IDs. Invalid tags, lane mismatch or counter exhaustion close the pair. A fresh attempt uses new keys. Beacons share the ordered control socket on this path and still undergo timeline freshness checks.
* Each direction has a 2 MiB queue limit and at most 1,024 queued cryptographic operations per lane. The media service caps sockets at 128 and rejects oversized and over-budget sends. A room disconnection tears down browser relay links. Only scalar signaling state and the preexisting control journal are durable. No relay frames, tickets or ephemeral keys are journaled.

## Implemented room and signaling contract (2026-12-12)

The browser sends v1 requests with a connection-local `messageId`, `type`, `roomId` and object `payload`. A create request can omit the room ID to generate one. Room names are case-insensitive and contain up to 64 letters, digits, underscores or hyphens. The server assigns a fresh peer UUID per connection. WELCOME advertises the supported version. Server replies retain their flat message shapes for current consumers.

- CREATE_ROOM creates an unoccupied name and returns ROOM_CREATED followed by JOINED_ROOM. JOIN_ROOM admits a guest with a room-scoped invite or consumes a disconnected member's resume token. Duplicate admission on the same socket returns its current membership. Switching rooms requires leaving first.
- GET_INVITE returns the current guest capability and renews it after its 15-minute expiry. Share Room puts it in the URL fragment. The room ID alone cannot admit a guest. The expanded room limit is eight sockets including the host (2026-12-13).
- ROOM_PEERS carries roles, host ID, host epoch and membership version. The server derives chat sender names and relay sender IDs. SIGNAL_OFFER, SIGNAL_ANSWER and SIGNAL_ICE carry a target and their corresponding description or candidate in the payload. Legacy flat SIGNAL, clock and chat messages use the same membership and validation checks where applicable. Reconnect and ICE-restart requests use SIGNAL.
- LEAVE_ROOM acknowledges with LEFT_ROOM. Unexpected closure removes the socket immediately and allows a single-use resume for 15 seconds. The tab keeps its resume token in session storage across reloads. It grants re-entry with a fresh peer ID, never the previous role. A disconnected last member can resume the otherwise empty room within that window.
- Before media selection the earliest remaining member becomes host. Departure of the current host increments the epoch. MEDIA_ACTIVE records the current host's file selection without sending file details or bytes. After media selection, host departure sets the host ID to null because verified media-source eligibility is unavailable.
- Frames are limited to 64 KiB and 200 messages per socket per second. Protocol errors carry a bounded code. Oversized frames close with 1009 and rate violations close with 1008.

The sections below describe the broader target protocol, including future media and control work.


Status: proposed versioned protocol for review. Existing messages remain legacy/unversioned until migration tasks are approved and implemented.

## 1. Transport Assignment

| Transport | Message families | Delivery |
|---|---|---|
| WebSocket | WELCOME, room create/join/leave, peer roster, SDP/ICE, clock exchange, room membership/host-authority snapshot, chat | Reliable and ordered |
| `control-stream` (proposed) | PLAY_CONTROL, MEDIA_ANNOUNCE, MEDIA_REPLACE, playback STATE_SNAPSHOT, CONTROL_ACK, SYNC_REQUEST | Reliable and ordered |
| `sync-stream` | SYNC_BEACON, PEER_TELEMETRY | Unordered, no retransmission; receivers accept loss and keep newest valid sample |
| `bulk-stream` | CHUNK_REQUEST, CHUNK_RESPONSE frames, HAVE_SNAPSHOT, HAVE_DELTA, transfer cancellation | Reliable and ordered with application backpressure |
| State layer | validated events, compacted snapshots, durable critical events | Internal API; not a network transport |

Signaling/WebSocket must never carry video/audio chunk bytes. Control and bulk channels are separate but share one PeerConnection and underlying path; control is not guaranteed to preempt browser/SCTP or network congestion.

## 2. Protocol Envelope and Identifiers

All JSON messages on WebSocket/control/sync/bulk text frames use a common envelope:

```json
{
  "type": "PLAY_CONTROL",
  "version": 1,
  "roomId": "movie-night",
  "mediaId": "video-001",
  "hostEpoch": 2,
  "sequence": 42,
  "messageId": "c1b384be-3e8d-4c37-958a-1e0f6f362e26",
  "sentAt": 1797072000000,
  "payload": {
    "action": "play",
    "position": 12.5,
    "timestamp": 1797072000000
  }
}
```

Rules:

- `version` is a supported protocol major. Unknown major versions are rejected with a bounded `PROTOCOL_ERROR`.
- `roomId` is mandatory after room admission and must match the transport's current room.
- `mediaId` is mandatory for media/playback messages. Room-only messages use `null`.
- `hostEpoch` is mandatory for host-authoritative state. It increases when authority changes and is server-issued.
- `sequence` is a positive safe integer. Reliable controls are strictly increasing per `(roomId, hostEpoch)`; clients reject duplicate or lower values. Sequence gaps are allowed after reconnect because the next snapshot repairs current state.
- `messageId` makes retries idempotent. A receiver caches a bounded recent ID window.
- `sentAt` is informational epoch milliseconds, not a substitute for a synchronized monotonic clock.
- Sender identity is bound to the WebSocket membership or the PeerConnection's authenticated peer record, never accepted from a caller-supplied `sender` field.
- Parsers validate types, range, size, allowed keys, epoch and identifier binding before mutation.

## 3. Message Families

### 3.1 WebSocket room and signaling messages

**Client -> server `CREATE_ROOM`**

```json
{"type":"CREATE_ROOM","version":1,"messageId":"...","payload":{"displayName":"Alice"}}
```

Response: `ROOM_CREATED` with `roomId`, `selfId`, `hostId`, `hostEpoch`, `inviteToken`, and `expiresAt`. The invite token is an unguessable bearer capability with bounded expiry and scope; do not persist a reusable host secret in a URL.

**Client -> server `JOIN_ROOM`**

```json
{"type":"JOIN_ROOM","version":1,"messageId":"...","payload":{"roomId":"movie-night","inviteToken":"...","displayName":"Bob"}}
```

Response: `JOINED_ROOM` with server-assigned role, `hostId`, `hostEpoch`, `roomVersion`, `mediaId` or null, and peer roster. Client-requested role is ignored.

**Server -> room `ROOM_PEERS`**

Carries sanitized member IDs, roles, display names, current host ID/epoch, and room version. No WebSocket objects, tokens, ICE credentials, or media bytes.

**WebSocket `SIGNAL_OFFER`, `SIGNAL_ANSWER`, `SIGNAL_ICE`**

Each includes `roomId`, `from`, `target`, `negotiationId`, protocol version, and bounded SDP/candidate payload. Server derives `from`, verifies both peers are current room members, and relays only to `target`. Candidate queueing and glare policy are client-side.

**Clock exchange**

Client sends `CLOCK_PING {requestId, clientSendEpochMs}`. Server records `serverReceiveEpochMs` and sends `CLOCK_PONG {requestId, clientSendEpochMs, serverReceiveEpochMs, serverSendEpochMs}`. Client records `clientReceiveEpochMs` (`t4`). Using epoch timestamps `t1` (client send), `t2` (server receive), `t3` (server send), and `t4` (client receive), it computes offset `((t2 - t1) + (t3 - t4)) / 2` and RTT `(t4 - t1) - (t3 - t2)`, rejects negative/implausible RTT, and keeps a bounded set of low-RTT samples. Epoch time changes reset or invalidate samples. This estimate assumes bounded clock-rate change over one exchange; it is not sub-millisecond guaranteed.

**`ROOM_CHAT`**

Carries message ID, room ID, text (bounded length), and server timestamp. Server derives sender ID/name from membership and escapes only at rendering boundary.

### 3.2 Reliable control channel

The proposed additional `control-stream` is ordered/reliable and carries:

- `MEDIA_ANNOUNCE`: host-authoritative media metadata and authenticated manifest reference.
- `MEDIA_REPLACE`: new `mediaId`, manifest digest, and state reset.
- `PLAY_CONTROL`: play, pause, seek; current position, host timestamp, playback rate/state.
- `STATE_SNAPSHOT`: current epoch, media ID, latest control sequence, current playback state.
- `SYNC_REQUEST`: guest asks for current snapshot after joining/reconnect.
- `CONTROL_ACK`: optional delivery/application acknowledgement; ack does not imply media buffering.

Example `PLAY_CONTROL`:

```json
{
  "type":"PLAY_CONTROL",
  "version":1,
  "roomId":"movie-night",
  "mediaId":"video-001",
  "hostEpoch":2,
  "sequence":42,
  "messageId":"c1b384be-3e8d-4c37-958a-1e0f6f362e26",
  "sentAt":1797072000000,
  "payload":{
    "action":"play",
    "position":12.5,
    "timestamp":1797072000000,
    "playbackRate":1.0
  }
}
```

Controls are accepted only from the current host peer record and only for the current host epoch and media ID. `pause` and `seek` are reliable state transitions, not beacons. Duplicate `messageId`/sequence is idempotently ignored.

### 3.3 Unreliable sync channel

`SYNC_BEACON` is deliberately compact and sent periodically. It includes `roomId`, `mediaId`, `hostEpoch`, `sequence`, `sentAt`, and payload `{position, playbackRate, state}`. It may be lost, reordered, or superseded. The receiver accepts only a newer beacon for the current epoch/media from the current host. It must never apply a beacon as a command to change media generation or host.

`PEER_TELEMETRY` is non-authoritative; it may be sampled or dropped. Telemetry is not persisted as a critical event.

### 3.4 Bulk channel and media manifest

**`MEDIA_ANNOUNCE.payload`**

```json
{
  "name":"movie.mp4",
  "mimeType":"video/mp4",
  "size":73400320,
  "chunkSize":65536,
  "chunkCount":1120,
  "manifestAlgorithm":"sha-256",
  "manifestDigest":"base64-or-hex-digest",
  "manifestProofType":"signed-manifest",
  "durationMs":120000,
  "capabilities":{"progressive":true}
}
```

The manifest is authenticated to the room's authorized host and media ID. It contains per-chunk hashes or a Merkle root/proofs. Receivers validate dimensions, file-size cap, count consistency, allowed MIME, digest and authority before scheduling chunks. `durationMs` and codec labels are hints until decoded by a browser.

**`CHUNK_REQUEST`**

```json
{
  "type":"CHUNK_REQUEST","version":1,"roomId":"movie-night","mediaId":"video-001",
  "requestId":"req-82","sequence":91,
  "payload":{"index":17,"offset":0,"length":65536,"priority":"playback"}
}
```

Request is valid only for current room/media, valid chunk index/byte bounds, and a peer advertising that verified piece. Request limits and per-peer inflight caps apply.

**`CHUNK_RESPONSE`**

JSON header includes `requestId`, `mediaId`, `index`, `totalLength`, `manifestDigest`, and proof metadata, followed by the binary payload on the same ordered bulk channel. The receiver binds the next binary frame to the outstanding request header, validates exact length and cryptographic proof, then stores and advertises. Since 64 KiB data plus frame overhead can exceed a negotiated channel limit, implementations must check `pc.sctp.maxMessageSize`; if necessary, use binary segments carrying `transferId`, `offset`, `segmentLength`, and `final`, with an explicit reassembly cap and timeout.

**Availability**

- `HAVE_SNAPSHOT`: bounded list/bitmap or ranges plus `mediaId` and snapshot revision.
- `HAVE_DELTA`: indices added/removed, monotonically increasing availability revision.
- Availability means cryptographically verified and currently servable, not merely requested or cached.
- On reconnect, exchange a snapshot; old media/revision announcements are discarded.

### 3.5 State-management events

Normalized internal event shape:

```json
{
  "eventId":"...",
  "roomId":"movie-night",
  "mediaId":"video-001",
  "hostEpoch":2,
  "sequence":42,
  "kind":"PLAY_CONTROL",
  "critical":true,
  "occurredAt":1797072000000,
  "payload":{"action":"play","position":12.5}
}
```

Critical events are written transactionally and never coalesced away. Replaceable telemetry/state updates are keyed by room/media/peer/type; only the highest valid sequence is retained per coalescing window. Compacted snapshot stores the last included sequence and covered time interval.

## 4. Ordering, Epochs and Idempotency

- Server is authoritative for membership and host epoch. On host departure it atomically increments epoch and either promotes an eligible complete verified source or records `NO_AUTHORITY`.
- Host's reliable control sequence increases monotonically within an epoch. Media replacement changes `mediaId`; it does not make old messages valid.
- A receiver checks room, peer binding, host ID/epoch, media ID, protocol version, sequence and message ID before state mutation.
- New epoch requires a `STATE_SNAPSHOT`; prior-epoch controls/beacons are rejected.
- `MEDIA_REPLACE` aborts old requests and clears active media ownership before accepting new media.
- Sequence gaps in reliable messages require snapshot/replay recovery; beacon gaps are normal.
- Persisted event replay is idempotent by event ID and must respect current epoch.

## 5. Error Responses and Limits

`PROTOCOL_ERROR` includes an error code, request/message ID when available, retryable boolean, and bounded safe description. It must not echo secrets or arbitrary payloads.

Reject:

- unsupported protocol major/type;
- room/member mismatch;
- invalid epoch/media/sequence;
- payloads over configured WebSocket/DataChannel limits;
- invalid chunk index/length/proof;
- out-of-range byte range or unsafe integer;
- rate or queue limit violations.

Initial configurable limits (to be measured/reviewed before release):

- room: maximum 8 participants including the host;
- WebSocket JSON message: maximum 64 KiB;
- control/sync JSON: maximum 16 KiB;
- chunk: nominal 64 KiB, segmentation bounded by negotiated `maxMessageSize`;
- maximum in-flight chunk requests: 12 per peer (current baseline);
- bulk queue high/low watermarks: provisional 1 MiB / 256 KiB;
- one active media per room; file size cap is deployment-configured and must be displayed;
- chat: maximum 2 KiB UTF-8 per message and rate-limited per member.

## 6. Compatibility and Migration

- Existing unversioned `JOIN_ROOM`, `SIGNAL`, `NTP_PING`, `ROOM_CHAT`, `METADATA`, `HAVE_CHUNKS`, `HAVE_PIECE`, `REQUEST_CHUNK`, `CHUNK_HEADER`, and `SYNC_BEACON` are legacy protocol.
- Do not silently reinterpret legacy payloads. During migration, server negotiates `protocolVersion` and browser advertises supported DataChannel labels.
- Add `control-stream` only after a channel capability handshake; peers without it remain on a documented compatibility path temporarily.
- Introduce versioned envelopes for room/signaling first, then control, then bulk, and remove legacy support only after integration/browser tests demonstrate both sides upgrade together.

## Durable signaling extension v1

WELCOME advertises durableState=1. The authenticated WebSocket supplies the peer ID and room generation. The browser uses the existing version, messageId, type, roomId and payload envelope. All payloads below are scalar and validated. Binary signaling is rejected.

* MEDIA_ACTIVE supplies mediaId, digest (SHA-256 of ordered lowercase hex chunk hashes joined without delimiters), sequence and hostEpoch. Legacy empty announcements mark a room as media-active without supplying a recoverable digest.
* PLAY_CONTROL journals the current host's action (play, pause, seek or snapshot), state, position in seconds, rate, mediaId, hostEpoch and sequence. The reliable peer channel sends first. This journal never sends playback orders to guests. The host sequence spans replacements and can skip ephemeral beacons.
* CHUNK_INTEGRITY reports a verification failure by mediaId and index. ROOM_CHAT retains each distinct submitted message. These and the preceding two event types receive COMMITTED with the original messageId after commit. Same-generation, same-socket duplicate IDs with identical content are acknowledged without replay. Conflicting reuse fails. Legacy unnumbered events receive fresh IDs. The browser shows rejection or a missing acknowledgement after ten seconds.
* PEER_PROGRESS carries mediaId, increasing sequence, chunks and bufferedMs. Only these observations enter the online coalescer. Results include peerId and value. They cannot authorize pieces, alter the playhead or set host state. Socket RTT comes from nonce-matched WebSocket ping/pong using monotonic time, initially and at each 30-second heartbeat. The server polls due windows every 20 ms. Queueing, scheduling, storage and the network add latency beyond a configured window.
* Membership messages retain their existing confirmations. State transitions commit before publication. On a controlled close, membership departures and pending diagnostic windows flush. A crash can leave an active snapshot. On restart active members become disconnected, invites rotate and the server revokes any still-named host. Resume proofs are single-use and hashed. The live client must obtain a new snapshot from an authorized media source. Historical playback state never supplies authority.

## Optional bulk request feedback

BULK_HELLO version 1 advertises feedback=true. Only send feedback to peers that advertise support. Both messages carry the current mediaId, index and requestId over the reliable bulk channel. CANCEL_CHUNK removes a matching pending response. Bytes already committed to SCTP can still arrive and cannot authorize a different request. CHUNK_REFUSED ends a matching outstanding request before verification and lets the receiver reschedule. Only missing=true withdraws the source's ownership claim. With older peers timeouts still apply. Manifest authentication assumptions, chunk layout, per-piece verification, playback commands and signaling persistence are unchanged.
