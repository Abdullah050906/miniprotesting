# Streaming audit | Phases A and B

Reviewed revision b6b8ecd. No application edits, deployment or production tests. See [baseline](PERFORMANCE_BASELINE.md) and [proposed plan](OPTIMIZATION_PLAN.md). All paths below are relative to p2p-watch-party. The December playback and capacity amendments supersede the earlier WebM and four-member admission language. The original two-to-four participant performance targets remain. The old AUDIT and BUGS findings predate several repairs. IMPLEMENTATION_PLAN and TEST_PLAN were empty. The two CSVs and PROGRESS are historical evidence.

## What the recording establishes

The 82.87-second WhatsApp clip is a recording of the UI, not the original 2:59 MP4. Both visible players are guests. A host playhead, original file, selected ICE pair counters and packet capture are absent. Times below refer to the recording. No invitation, user identifier or screenshot is reproduced.

| Recording time | Observation |
|---|---|
| 00:00 | Left player at 0:53, 1,018/3,314 pieces, zero seconds buffered, one retry. The host advertises every piece but its row shows 0.00 MB received. A guest row shows 62.65 MB received. The player offers retry. |
| 00:08.5 | Both guests show 1,065 pieces, zero buffer, two retries and Waiting for timeline. The right guest shows a third guest unavailable with closed bulk. Host links appear open. |
| 00:33 | Left remains at 0:53, right black at 0:46. Both show 1.00x and +0 ms. This is a seven-second difference between displayed guest positions, not a measured offset from the host. |
| 00:58 | The right player shows a frame at 0:00 and Ready - Paused. The left still offers retry. |
| 01:06–01:14 | Right seeks around 2:17. At 01:14 the left shows 2:12 and needs piece 2,413. The right needs 2,503. Both report zero buffer and three retries. The right row for one guest shows 76.28 MB received, against 0.44 MB from the host. |
| 01:21.9 | Both have 1,312 pieces. The left shows 0:00 paused with three buffered seconds. The right still has zero seconds and four retries. |

The left gained 294 × 65,536 bytes over 81.9 s, about 0.235 MB/s. At 3,314 pieces over 179 s the file needs roughly 1.21 MB/s on average, or 18.5 pieces/s. The observed gain is about 19% of that rate. These are estimates from rounded UI readings assuming the same media and store. Local bitrate varies. Missing contiguous bytes matter more than the aggregate percentage. A larger initial buffer alone cannot sustain that deficit. Guest seeding is visibly substantial. The recording cannot establish why host delivery was low, whether any traffic crossed TURN, or whether the two guests shared a network bottleneck.

## End-to-end trace and findings

### 1. The host delays the first announcement — confirmed

In public/js/app.js the picker awaits checkMp4, prepareFile and a manifest digest before resetTransfer, announce and host object URL assignment. player-stream.js skips declared MP4 boxes to find moov, rejects fragmented moof, checks mdat and probes browser decoding. Front and tail index pieces plus the initial 12 pieces are urgent. Only documented H.264 MP4 with optional AAC is in scope. Successful probing on the host does not guarantee guest codec support.

binary-transfer.js reads eight 64 KiB pieces per batch, slices copies and hashes every piece before a guest can request any. The 1 GB selection took 13.444 s to first metadata versus 0.702 s more to a presented guest frame. This measures the whole pre-announcement path, not isolated CPU hashing. A separate late guest joining an already prepared file presented in 1.364 s. The file-wide verification barrier, not a whole-file guest download, explains most of the local cold startup.

### 2. Urgent work competes with existing work — confirmed behavior, WAN impact unmeasured

app.js creates one RTCPeerConnection per peer, using a deterministic offerer and buffered ICE candidates. Bulk is ordered reliable, control is ordered reliable playback-v1, sync is unordered with no retransmits. They share transport capacity. BULK_HELLO limits messages to 16,384 bytes or smaller. A 48-byte header leaves 16,336 payload bytes, so a 64 KiB piece uses five messages, the last carrying 192 bytes. Host-only hash pages carry 128 hashes. receiveFrame checks media, request, offset, length and digest before ChunkStore.add. Only verified guests advertise HAVE_CHUNKS, batched for 25 ms, with inventories on join. The Node server handles signaling, state and time, never chunk transfer.

triggerSwarmScheduler runs on progress and a 500 ms tick. Exact pending reads precede startup and index pieces. ChunkScheduler.deadlines estimates six seconds minus buffered time, capped at 128 pieces, using mean bitrate and playback rate. The normal call passes deadlines, superseding the older 48-piece description. videoOrder distributes within bands and can scan the entire file for rare background pieces on each refill. Multiple worker reads share a single cursor, even though pending requests have independent ports. A new seek can leave older reads competing with the new range.

Each source starts at three outstanding pieces and grows toward 12. Video has a mesh cap of 24. There is no reserved slot for a new read once background work fills the window. chooseSource considers latency, penalties and load but has no measured goodput, delivery-time prediction or remaining buffer deadline. A blocked unstarted exact request can switch once if a spare alternate exists. Normal retries halve a source window. Segment progress extends timeouts. A 3 s base timeout can grow to 15 s plus backoff, and an in-flight partial response is ineligible for early switching. This can exceed the worker's read lifetime. Rebuilding a peer disposes in-flight state but retains the verified store. Three exhausted rebuilds can produce the rejoin label seen on one link.

pumpUploads rotates receivers with four outstanding reads globally, three responses per peer and a bounded outgoing map. It checks 512 KiB channel and 256 KiB JS thresholds. BulkQueue stops at 1 MiB buffered, resumes at 256 KiB and bounds JS data to 2 MiB or 1,024 items. Priority is applied before enqueue. A queued response cannot jump earlier reliable data. Reads and HAVE/REQUEST share the bulk FIFO. Failed or duplicate serving requests can return without a negative response, leaving a requester waiting for timeout. No proof of queue overflow in the healthy baseline. The main thread also pays for inventory scans, per-piece copying, hashing and rendering. Profile before attributing slowdown to CPU. ChunkStore retains all received buffers for seeding. The 1 GB run reached about 1,020 MB in guest backing storage.

### 3. A missing range can break an otherwise live timeline — reproduced

public/sw.js scopes requests by owning client, player session and media ID. byte-range.js produces 200 for a full request, 206 for a valid single range including suffix or open-ended and 416 with bytes */size for invalid ranges. The worker serves video/mp4 with exact length and range headers. It reads only the requested pieces in order. Its state is reconstructed from the page per fetch. Cancellation closes the port and removes the pending read. First-piece timeout can return 503. A later timeout must error an already committed body. The worker waits 15 s per video read, the page 16 s, and the app watchdog checks at 17 s. No evidence of an arithmetic range defect in this recording.

With request delivery withheld from piece 32, the guest froze at 197 frames despite continued acceptance of host updates. A media network error and the recording's retry message followed. app.js markStall and the watchdog compare total pieces since stall, not availability of the blocking range. Unrelated pieces can cause an unhelpful reload. A retry resets the controller, clears the worker session, and reattaches a fresh URL without preserving a playable position. It depends on a new snapshot and can show zero before chasing the host into another hole. The observed zero-time resets are consistent with that path. The recording cannot distinguish automatic reloads from manual retries.

### 4. 1.00x during a stall is expected. +0 ms can be misleading

RoomClock estimates four-timestamp offset and RTT from filtered server exchanges. This RTT is not per-peer chunk latency. sendTimeline sends 150 ms beacons and reliable actions. accept enforces room, epoch, host, media, revision, sequence and timestamp. Beacons cannot establish a missing revision. Lost or stale state prompts a reliable snapshot request, throttled to 750 ms. The mesh UI shows sync and bulk but not the reliable control channel. A green sync row does not prove a current timeline.

projectedPosition adds elapsed time times host rate for playing frames. The internal skew is guest minus target, the inverse of the requested diagnostic sign. The controller compensates with the opposite sign. It uses a three-sample median, 30 ms deadband, hysteresis and bounded proportional correction. It aims around 1x even for a non-unit host rate. Automatic seeks require sustained drift over 1 s, a buffered target and cooldown. Snapshots, explicit seeks and paused alignment bypass those checks. Repeated snapshots can therefore cause seeks without increasing the corrective seek counter.

Waiting, pause and seeking reset the rate. applyTimeline returns early on playerFailure. resetTimeline and decisions without a skew display zero even when no estimate exists. TelemetryStore omits these periods and lacks predicted target, freshness, desired vs actual rate, blocking index and reason. A waiting label can outlast a change of conditions. With playable media the real browser reached 0.92x after +450 ms injection. No persistent 1x fault was reproduced on healthy transport. No evidence establishes decoder overload or incorrect offset as the cause of the clip.

### 5. Route attribution is insufficient

detectConnectionType reads only the remote candidate, may use any succeeded pair and defaults to Direct on error. A local relay or unknown route can be misclassified. peer-manager.js configures STUN and a public TURN endpoint, which does not establish relay availability. A public HTTPS tunnel carries signaling and assets. It does not increase WebRTC media capacity. Verify both selected candidates and per-path byte deltas before comparing routes.
