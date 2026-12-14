# Room management and signaling verification

On 2026-12-12 the room and WebSocket scope was repaired in the existing RoomManager, signaling handler and browser client. The task list supplied the implementation details. IMPLEMENTATION_PLAN.md was empty.

## Test evidence

| Run | Observed result |
| --- | --- |
| `npm test` on Windows, Node 26.12.0 | 23 tests passed, zero failed, skipped or cancelled. The existing benchmark script also finished. |
| `tests/live_rooms.test.js` against an ephemeral HTTP/WebSocket server | Independent clients exercised concurrent admissions, duplicate joins, duplicate creation, spoofed role/name, room capacity, cross-room targets and room mismatch. Malformed JSON, binary data, unsupported versions and invalid signal shapes returned errors. A 65,537-byte frame closed with code 1009. The expiry case advanced the in-memory invite deadline. |
| Reconnect and authority integration | Abrupt host loss promoted the earliest remaining member and advanced the epoch. A returning host received guest authority. A second scenario resumed before the original socket closed. Replay of the old credential failed and only two memberships remained. Host departure after MEDIA_ACTIVE left the host ID null. Explicit departures emptied the server. |
| `node tests/browser_rooms.cjs <app-origin> <chrome-debug-origin>` against an empty local server | Headless Chrome 158.0.8127.108, four isolated browser contexts, two rooms, no video selected. Clicks exercised create, share, invite admission, chat and leave. The browser rejected admission without the capability. A guest socket interruption rejoined automatically. Refreshing the host created a fresh peer ID, hid its host controls and retained the promoted host. Closing that host promoted the next guest. The other room saw no chat or peers from the first. Final room count and captured browser errors were both zero. |

The browser harness creates a separate storage, permission and service-worker context per participant using a dedicated Chrome debugging endpoint. Run the server with `npm start` and pass its origin and the Chrome debugging origin to the command above.

## Media compatibility and limits

File selection sends a host-only MEDIA_ACTIVE flag over WebSocket. Existing WebRTC play commands and beacons check their sender against the current signaling host, and loss of signaling clears local authority. Chunk transfer, clock estimation and drift correction retain their existing implementations. The media-active departure case exercised the server transition directly. This browser run measured room behavior without a file.

Room state and resume credentials live in server memory. Recovery across process restarts, verified complete-seeder promotion and media playback sequencing remain separate backlog tasks.

### Host button follow-up

The process serving port 3000 returned an unversioned WebSocket WELCOME while its static browser client sent v1 CREATE_ROOM. The room dialog now enables admission after a compatible handshake and explains how to recover from an incompatible server. Chrome verified a real Host Room click with blank fields on the updated localhost server, followed by an explicit leave. The browser regression covers the incompatible handshake and retries creation with a generated ID after an occupied name. All 23 Node tests passed.

### Guest invite follow-up

On 2026-12-12, a host on localhost:3000 copied an invitation with Share Room. A separate Chrome private context opened that exact URL, kept its prefilled room ID and joined as Guest. The host roster showed the guest before either participant selected media. The UI now confirms a successful copy and gives recovery instructions for invalid or expired invites. The four-context browser regression and all 23 Node tests passed.

### Share Room follow-up

Share Room now opens a dialog immediately, displays the complete server-issued invite and keeps it selectable when automatic copy fails. The four-context Chrome test covered successful clipboard copying, an explicitly denied clipboard write, and guest admission using the visible link from the denied case. It completed with zero browser errors. All 23 Node tests passed.

# Two-peer binary transfer verification

2026-12-13. The plan was to retain existing signaling and scheduling, verify chunks before storage and test reconstruction independently of video. Run `npm test` and `node tests/run_binary.cjs` from p2p-watch-party. CHROME_PATH overrides the default Windows Chrome path. Two separate Chrome 158.0.8127.108 processes and profiles on Windows used real local WebRTC. The guest video source stayed empty. A Blob reconstructed in index order from the actual ChunkStore matched the original SHA-256 in each case. Random bytes change on every run.

| Bytes | Chunks | Matching SHA-256 from one measured run |
| ---: | ---: | --- |
| 17 | 1 | c2aba268918fd88bf526f486411bf5dd45955d3a2e84fe0a707aaae2bea7b37d |
| 65536 | 1 | ff9823873698bb446ffe905b488f5305496d8143321eed75254dbbb39c714cd8 |
| 196619 | 4 | e96075db4253f541f62187119deb73e57f9f47512a18cf7daa3d2172da909c6a |
| 16777253 | 257 | 3f74a52095de5190899aadcf074e3fb7909ead2a601b98e6dd44a345b9cfd852 |

The four-piece case delayed index 0 by 6800 ms, flipped a byte in index 1 and duplicated the request and response for index 2. Only 0 and 1 needed retries. Four chunks were stored exactly once even after the stale response arrived. The larger file completed on a replacement channel after a forced close. Both participants left explicitly and the room regression passed with zero browser errors.

Node 24.21.0 passed 27 tests including metadata, segmentation, stale verification, corruption and forced queue saturation. A separate browser_playback.cjs run passed play, pause and resume with a temporary one-chunk 9.16-second VP8 WebM generated in Chrome. WAN, TURN, physical devices, 1 GiB memory use and long reconnect soaks remain unverified. Hosts prehash files and receivers keep pieces in memory. Both clients need the updated bulk protocol.

# Eight-person room extension, 2026-12-13

The plan was to expand admission, bound aggregate requests, recover stalled startup pieces, then test real browser playback and public admission separately. Run node tests/run_binary.cjs --eight from p2p-watch-party. On Windows, two Chrome 158 processes hosted eight isolated browser contexts. All seven guests completed a generated 20-chunk VP8 WebM. One guest deliberately dropped five requests for chunk zero and recovered on the sixth without leaving. After transfer, each guest reported 28 frames during the playback check. No browser errors were captured. The normal binary and room regression runner passed, as did 27 Node tests.

The new temporary public HTTPS endpoint returned 200. A secure WebSocket test admitted the host and seven guests and returned ROOM_FULL for the ninth client. The original four-person room was left running. These measurements do not verify simultaneous progressive playback on eight physical devices, long sessions, restricted NAT networks or TURN relay availability.

# Progressive MP4 playback verification, 2026-12-13

Plan and baseline. First prove incomplete playback, then isolate worker requests by owning page, session and media generation, prioritize real player reads and repeat with faults. Before changing playback, the guest presented frames 5 through 26 while the verified store remained at 32/178 chunks. The former worker trusted URL dimensions, kept a separate shared cache and polled forever for missing data. The new worker only requests verified page-owned pieces, with no global file cache. The source attaches on the first verified piece.

Measured on Windows in two Chrome 158.0.8127.108 processes with independent profiles, real WebRTC, service worker and HTML video. FFmpeg 9.0.2 generated fast-start H.264/AAC fixtures of 48 seconds (11,607,731 bytes, 178 chunks) and 2 seconds (460,899 bytes, 8 chunks). See both READMEs for generation and tests. Set PLAYBACK_ORIGIN to the trusted HTTPS deployment to repeat the public-origin run.

| Check | Observed result |
| --- | --- |
| Local progressive run | With requests at index 32 and above withheld, guest presentation callbacks advanced from 6 to 27 and media time from 0.252 to 1.191 seconds. Verified ownership rose from 20 to 32 of 178. |
| Public HTTPS origin | Guest advanced from 5 to 26 frames, 0.221 to 1.111 seconds, with 24 to 32 of 178 pieces. The complete progressive suite passed with no unexpected browser errors. |
| Seek and recovery | At 36 seconds the browser requested missing chunk 132. The scheduler sent a matching request before delayed traffic was released. The guest resumed past 36.4 seconds. |
| HTTP and restart | Verified SHA-256, MIME, lengths and range headers for full 200 and 206 cross-boundary, suffix, open-ended and clipped EOF reads. Five malformed or unsatisfiable ranges returned 416 with the file size. Chrome stopped all workers in the guest context and subsequent reads succeeded. |
| Missing reads | AbortError and cancellation on the page message port were observed. A separate withheld read returned 503. Chrome may delay abort notification before headers. Worker deadlines are four seconds for ordinary fetches and 15 seconds for video pieces. After headers, missing data errors the stream. |
| Isolation and replacement | A second tab in the same browser profile and the old URL after replacement returned 410. The new two-second file matched its source and reached ended at 2.0 seconds. A malformed MP4 was rejected. |
| Activation | An injected NotAllowedError exposed the activation button. A real click used the native player to resume. Browser policy rejection was simulated. |
| Regressions | 29 Node tests passed. The binary and room suites passed. The eight-person MP4 run recovered the missing first piece on attempt six, then all seven guests decoded frames without browser errors. This extra run tested delayed startup, not incomplete playback. |

The HTTPS test used a public tunnel for the page and signaling. Both Chrome processes ran on one computer. Physical phones, distinct access networks, other browser engines and additional codecs remain unverified.

## MP4 compatibility follow-up, 2026-12-13

The previous probe required both avc1 and mp4a strings within a leading 4 MiB scan. The revised host reads top-level box headers, checks boundaries and probes the video in the browser. A validated movie-index offset and size let guests prioritize the corresponding verified pieces without rewriting the source file.

Chrome 158 on Windows, separate local host and guest processes. With interior chunks withheld, the generated trailing-index file presented 16 frames with 34/178 pieces and the silent file presented 18 frames with 33/166 pieces. The original progressive, seek, range, restart, replacement, activation and EOF checks passed. All 31 Node tests passed. The public site served the updated reader. Individual failing user files were unavailable for diagnosis.

# Clock and predictive playback audit, 2026-12-13

The prior browser mixed monotonic and wall-clock timestamps, used a 4-second threshold and 15 percent rate deviation, and sent play, pause and seek over an unordered channel without retransmission. Correction was split between a helper and DOM handlers. The implementation plan was to replace the clock and extract timeline validation and decisions into the runtime controller, isolate critical actions on reliable delivery, test the mathematics and then measure decoded playback independently.

## Measured desktop browser run

Windows, two independent Chrome 158.0.8127.108 processes, loopback signaling with four timestamps, two participants, generated 48-second H.264/AAC MP4, 178 chunks. The guest joined while the host was playing. We waited for transfer completion before injecting jumps to isolate clock and controller behavior from buffering. This is a short, controlled measurement on one computer. It does not measure physical-device drift, network throughput, large-room performance or the 30-minute acceptance targets.

Run node tests/run_binary.cjs --sync in p2p-watch-party with MP4_FIXTURES set as in the README. Set SYNC_RESULTS to a JSON output file for raw samples. [Paired measurements](SYNC_MEASUREMENTS.csv) include all 173 samples from the final run. Browser clocks share the test computer's time base. We sampled both video.currentTime values concurrently about every 100 ms, projected the host by the sampling time difference, and subtracted that from guest time. These are player timeline measurements, not camera measurements of displays. Browser seek delay and pre-existing drift explain why the first measured value differs from the requested jump.

Convergence is elapsed time from injection to the first of ten consecutive readings with absolute drift below 50 ms, both players ready and playing, neither seeking, paired readings less than 30 ms apart. The controller deadband is independently set to 30 ms. Each row is one injection. Final median and maximum use the ten qualifying readings. The seek column counts automatic hard corrections only.

| Jump ms | First drift ms | Samples | Convergence s | Whole-run median absolute ms | Final median absolute ms | Final max absolute ms | Corrective seeks |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| +450 | +307.55 | 52 | 4.694 | 97.38 | 40.34 | 47.60 | 0 |
| -450 | -486.77 | 90 | 8.811 | 128.83 | 39.23 | 49.22 | 0 |
| +1500 | +1378.36 | 31 | 2.416 | 52.21 | 32.21 | 49.29 | 1 |

Rates remained within 0.92 to 1.08. After suppressing all unreliable beacons, pause, seek to 8 seconds and resume passed using the ordered channel. Host departure paused the guest in the server's no-authority state. Promotion during active media remains disabled by the existing room policy. The progressive regression also passed replacement, incomplete playback, delayed pieces, blocked activation, seeking and EOF. A first run exposed a guest paused 3.8 ms before EOF, fixed by honoring terminal pause even inside the deadband.

## Deterministic checks

36 Node tests passed. Timestamp offset, jitter, processing delay, outliers, reordering, host and epoch changes, stale media, direction, convergence, activation, buffering, cooldown and EOF use the runtime modules. Mathematical tests are synthetic. They do not contribute samples to the browser report.

Live rollout requires refreshing all clients for playback-v1. The existing server was left running with active connections. Its one-stamp reply uses the legacy midpoint estimate until server restart. The four-timestamp test used a fresh local server. No chunk scheduling, transfer limits or admission policy changed in this pass.

# Large-file playback and distribution, 2026-12-13

The screenshots showed large differences in verified counts and players seeking despite partial downloads. The previous scheduler prioritized only 12 startup pieces plus immediate reads and could scatter the remaining requests across the file. The implementation plan was to follow the worker cursor, distribute nearby pieces among guests, bound per-viewer upload work, recover expired media reads and measure actual playback and completion with asymmetric delays.

## Local browser measurements

Windows, two headless Chrome 158.0.8127.108 processes, one host plus four independent guest contexts on loopback. FFmpeg generated a 179-second 960x540 H.264/AAC MP4, 217,210,758 bytes, 3,315 pieces of up to 65,536 bytes. The test injected request delays of 0, 25, 65 and 125 ms. These are artificial delays on real WebRTC traffic, not measurements of separate networks. Times start with the host play command after file preparation and are observations at polling intervals, not exact event times.

All guests decoded frames before completion. The host then jumped to 90 seconds. Each guest resumed beyond 92 seconds and the test observed playback reach the end before all skipped pieces were backfilled. Every guest eventually held all verified pieces.

| Request delay ms | First observed playing s | Verified pieces then | Completion s | Pieces uploaded to others |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 13.963 | 233 | 148.277 | 2409 |
| 25 | 9.364 | 109 | 146.265 | 1761 |
| 65 | 13.963 | 228 | 147.270 | 1516 |
| 125 | 13.963 | 225 | 148.277 | 1643 |

In this final run the test observed all guests past the seek by 27.805 seconds from host play. At 52.8 seconds the four guests had 1,016 to 1,019 verified pieces. The first run before the final backfill adjustment observed playback at 1.0 to 2.0 seconds, then completion at 181.1 seconds on all guests. That run failed temporary profile cleanup after playback assertions passed. Cleanup was corrected and the rerun exited successfully. Host load, polling delays and code changes differed between trials, so they are not a controlled speed comparison.

The separate progressive regression withheld the target range for 18 seconds. Chrome reported a demuxer read error while waiting at 36 seconds for piece 132. On release the player reopened from verified storage and resumed without a rejoin. Worker restart, tab isolation, EOF, silent MP4 and trailing-index MP4 checks passed. All 38 Node tests passed. The existing public HTTPS site served the updated scripts. Live WAN throughput and physical device equality remain unverified.

## 2026-12-13 - Playback gate and swarm measurements

Measured on one Windows machine, Chrome 158.0.8127.108 in independent processes over local WebRTC, with a loopback signaling server. No physical-device, TURN or WAN measurements. Generate fixtures with node tests/mp4_fixtures.cjs --soak --large, set MP4_FIXTURES to its output directory, then run node tests/run_binary.cjs with each flag below separately.

Before changing swarm behavior, --progressive advanced 6 to 29 frames while blocked at 32/178 verified pieces. --sync corrected +450/-450/+1500 ms with 0/0/1 corrective seeks. --startup measured ten fresh guest contexts from join click to canplay with watch-48.mp4. All passed the 5000 ms target (1375.2, 111.7, 321.4, 236.2, 158.6, 1596.4, 157.2, 154.0, 137.6, 220.7 ms). --soak with watch-soak.mp4 sampled 1779 pairs over 1800.962 seconds after guest playback reached four seconds. Median absolute drift 33.559 ms, P95 33.751 ms (targets below 100 and 300 ms). One initial seek, no additional seeks during sampling. PLAYBACK_SOAK.csv includes the sampling gap subtracted at host rate. These are pre-change gate results.

After changes, --swarm used watch-48.mp4 (11,607,731 bytes, SHA-256 152606874fde2a7a47cb06e942334d2c0b0994844cc9c19ee4644077946122a6). One guest joined before selection. Remaining guests joined after playback exceeded two seconds. Each guest repeated a request, and the first late guest lost its first request for piece 40 and retried through a different channel. Each host File and reconstructed guest store matched directly and by SHA-256. All players reached positions within one second of each other.

| Participants | Host payload B | Guest payload B | Redundant B | Stalls | Guest completion ms | Room ms | Presented frame increases in 2 s, host first |
|---|---:|---:|---:|---:|---|---:|---|
| 3 | 16391859 | 6823603 | 0 | 0 | 2799, 3611 | 7026 | 48, 49, 47 |
| 4 | 22879923 | 11943270 | 0 | 0 | 2519, 3077, 4079 | 7072 | 53, 53, 55, 49 |

One run per size. Counted binary payload accepted by RTCDataChannel.send minus frame headers. Redundancy is payload above one full copy per receiver, excluding control messages and network retransmissions. Completion ends at final verified store insertion, starting at selection for room and first guest, or join for late guests. Stalls count waiting episodes after playing outside pause and seek through the measurement window, not the whole film. In a separate forced departure the host left with 40 missing on one guest and 60 missing on both. The former was fetched from a guest. Both reported one unavailable piece and paused without host authority.

Exact reads and MP4 startup metadata take precedence. The scheduler estimates one-second bands up to six seconds ahead of playback (128 pieces maximum), then distributes global rarest-first work across receivers. Demand uses the worker cursor, buffered duration and playback rate. A blocked exact read can move once before normal timeout if no bytes have arrived and another source has capacity. Host departure leaves only previously authenticated manifest entries usable for verification. Coverage depends on connected peer advertisements and can change.

Post-change validation passed 40 Node tests and --progressive (6 to 25 frames at 32/178 chunks, seek read 132, restart, replacement, isolation, activation and EOF). --sync measured late join drift -32.07 ms and convergence in 5182/7521/1610 ms for +450/-450/+1500 ms, with 0/0/1 corrective seeks. The 30-minute baseline was not repeated after changes.

Additional --large stress run used two Chrome processes with one host and four isolated guest contexts, request delays injected at 0/25/65/125 ms respectively. The 217,210,758-byte fixture had 3315 chunks. From host play, guest playback was observed by 1.015/2.032/1.015/2.032 seconds at 20/46/15/41 pieces. After jumping to 90 s at about 2 s elapsed, all passed position 92 s by elapsed 6.071 s. Guests reached EOF and all chunks by elapsed 107.944/109.966/110.982/110.982 s, seeding 1748/996/991/973 pieces. One-second polling. This run checked verified piece counts and playback, without a separate whole-file comparison. Direct byte and digest checks were performed in the three- and four-process runs above.

## 2026-12-13 - T14/T15 transactional state and adaptive diagnostics

Implemented the ownership contract in DECISIONS.md and the durable extension in PROTOCOL.md. Node v24.21.0, better-sqlite3 13.2.0, Windows. The 45 Node tests passed, including two SQLite connections, causal and concurrent versions, rollback by injected transaction failure, duplicate and conflicting IDs, expiry, clean restart across separate Node processes and reopening a live snapshot. The live restart test submits concurrent chat and progress from two real sockets, denies guest controls, flushes before shutdown and reopens the same temporary file. A double epoch increment after clean departure was found and fixed. Injected RTT transitions cover 250, 1000 and 3000 ms windows.

Measured by node tests/state_benchmark.cjs on two real local WebSockets with on-disk SQLite. One run per mode, 60 generated progress reports at nominal 50 ms spacing. Both sent 8773 input bytes. Counts include input and both output recipients, excluding setup, WebSocket framing, transport overhead and teardown. Writes count successful diagnostic row inserts or updates, not physical disk operations. Latency is time from sending the retained sequence to its receipt at the other peer. Superseded samples have no delivery time.

| Compaction | Measured RTT ms | Output messages | Total messages | Output bytes | Total bytes | DB writes | Delivered samples | Median ms | P95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Off | 3.537 | 120 | 180 | 20084 | 28857 | 60 | 60 | 2.084 | 6.681 |
| On | 1.551 | 26 | 86 | 4352 | 13125 | 13 | 13 | 33.623 | 278.646 |

Both delivered sequence 60. Diagnostics traded additional latency for fewer broadcasts and writes. These results do not measure WAN performance or disk sync counts. Control messages bypass the coalescer.

Chrome 158 on loopback, independent browser processes, tests/run_binary.cjs. With --sync and file-backed SQLite the late guest drift was -37.77 ms. +450/-450/+1500 ms injections converged in 5318/7598/2160 ms with 0/0/1 corrective seeks. Seven ordered host control records (play, pause, seek and snapshot present) and 187 diagnostic writes were observed. --progressive advanced from 6 to 27 frames while held at 32/178 chunks, sought to chunk 132 and passed worker restart, range, replacement, activation and EOF checks. The binary and room suites passed, including injected delayed, duplicate, stale and corrupt transfers and SHA-256 checks through 16,777,253 bytes. The server accepts scalar state and a manifest digest. Files remain on peer channels. No new public deployment or cross-network performance measurement was made.

Guest playback verified on Chrome 158 with delayed initialization, failed reads, retry during host playback and active replacement. See USER_PLAYBACK_FAILURE_REPORT.md for measured results and limitations.

December 14 - Reproduced a blocked host seek after MediaError 2. Regression passed with TEST_FAILED_SEEK and TEST_MANUAL. See USER_PLAYBACK_FAILURE_REPORT.md.

2026-12-14 - Tested progressive delivery, indexed scheduling and bounded guest MP4 storage on branch large-video-delivery. Chrome 158 on one Windows machine first presented the 1 GB video at 5.555 and 5.156 s with 47 and 46 of 15,273 pieces verified. The regular-profile control took 8.781 s. Peak JS backing storage fell from 1,015 MB to 99-101 MB. Full transfer regressed from 294.166 s to 338.691 and 316.723 s. All 61 Node tests passed. Independent Chrome processes verified guest seeding and real frames, including four simultaneous participants, plus a separate shaped loopback TURN recovery test. Full seeding needs sufficient local storage. Physical WAN, device-specific MIME diagnosis and full EOF after final read-ahead and grouped writes remain unverified. See [measurements](LARGE_VIDEO_PERFORMANCE_RESULTS.md), [changes](LARGE_VIDEO_OPTIMIZATION_REPORT.md) and [diagnosis](LARGE_VIDEO_ROOT_CAUSE_REPORT.md).

## Guest reconnect | 2026-12-14

The Cloudflare log recorded an edge disconnect from 13:54:48 to 13:55:04 UTC. That exceeds both the old 10-11 second retry schedule on immediate failures and the 15-second server resume window. A separate failure was losing a submitted guest join when the socket closed before admission. On the public origin before the fix, Chrome stayed disconnected after a 16.5-second guest interruption, with a stale reconnecting media row. The log cannot establish which failure affected a particular remote device.

The client now limits connection and admission waits to eight seconds each, fences old sockets, retries with capped jittered backoff (ten attempts), and supports network-online and manual retry. A pending guest request survives disconnection. An expired resume can fall back once to the matching URL invite, subject to the original server checks. An invalid invite, missing room or full room remains an error. Timers, disconnected peer signaling and duplicate clicks are guarded. The client never replays host creation, chat or playback commands. Hosts use Share Room and guests open the full link with its invite fragment. Room ID alone is insufficient. If everyone disconnects and the room expires, create a new room and share the new invite.

Verified on Windows with Chrome 158.0.8127.108 in two independent processes and an actual Cloudflare HTTPS/WSS origin. Media used direct WebRTC on this machine. Run node tests/run_binary.cjs --join with JOIN_ORIGIN set to the app URL and MP4_FIXTURES pointing to the generated watch-48.mp4 directory. The suite creates its own temporary room. It rejected a tampered invite, dropped the first valid submission, then joined automatically. The host stayed online during the injected guest outage. The guest rejoined in the same document at 17.686 s from disconnect, appeared once, exchanged chat, opened both peer channels and advanced from 14 to 39 presented frames. Closing just its WebRTC connection recovered in 2.597 s without replacing its room membership. All 64 Node tests and the browser room and binary suites passed.

A separate loopback TURN test with jitter and 33 of 3,344 datagrams dropped advanced from 120 frames at release to 165 frames and all 11,607,731 verified bytes by 17.145 s. The public relay check returned no candidate in 12 seconds. A separate 22-second check including TCP and TLS using the same provider also yielded none. Both were still gathering with ICE 701 errors. Set CHECK_RELAY=1 with --join to require a candidate from the deployed configuration. A working TURN service is still needed where direct media paths are blocked. No external relay credentials, server authorization rules, membership deadlines or persistent data format were changed.

## 2026-12-14 - Guest playback when ICE cannot connect

The screenshot showed an admitted guest with 0/795 chunks and no open WebRTC data channels. An accessible room URL alone cannot provide a media route. With approval, the public launcher now runs an independent encrypted WebSocket relay on the serving PC through a second Cloudflare tunnel. Browsers try WebRTC first. The separate relay forwards ciphertext between paired endpoints without saving media. Room signaling authorizes tickets and authenticates ephemeral public keys. See DECISIONS.md and PROTOCOL.md for the trust boundary and limits.

Run npm run start:public from p2p-watch-party with cloudflared available. Create a fresh room at the printed app URL and send the full Share Room invite. The prior server cannot negotiate the new transport. For browser tests set JOIN_ORIGIN to that app origin and MP4_FIXTURES to the generated fixture directory. Use node tests/run_binary.cjs --fallback for watch-48.mp4. Set TEST_795=1 to use watch-795.mp4. For this run FFmpeg 9.0.2 used -stream_loop 4 -i watch-48.mp4 -t 215 -c copy -movflags +faststart watch-795.mp4. The resulting 51,952,027-byte file received a valid 137,082-byte MP4 free box (big-endian size, ASCII free, then zeros) to exercise 795 chunks with a short last chunk.

Two independent Chrome 158.0.8127.108 processes on the same Windows PC with Node 24.21 and no usable ICE candidates exercised real sockets. The harness required presented guest frames before completion, reconstructed SHA-256, host pause and resume, forced relay socket loss and continued playback after reconnection without manually rejoining.

| Route | File bytes | Verified chunks at first guest frame | Join to relay | SHA-256 match |
| --- | ---: | ---: | ---: | --- |
| Loopback relay | 11,607,731 | 122/178 | unrecorded | yes |
| Two public Cloudflare tunnels | 11,607,731 | 2/178 | 7.740 s | yes |
| Two public Cloudflare tunnels | 52,089,109 | 6/795 | 8.011 s | yes |

On the 795-chunk run the guest presented 339 frames at 253 chunks and 702 at 733 chunks. The completion check at 38.530 s from selection showed 795 host sends, 795 verified chunks and 756 guest frames. The reconstructed SHA-256 matched 09b867802ee19915cf0a1f23904094f895e5e68e2d30d00b812b21d40ef44f32. The guest reached 782 frames after recovery. Times include polling. These are generated videos and same-machine tests. The original guest, independent physical networks and concurrent relay load remain unverified. The PC must stay online and its uplink is shared by relayed traffic. Quick Tunnel addresses are temporary.

All 67 Node tests passed, including ticket reuse, origin, tampering, replay and isolation checks. On the public app --join with direct WebRTC restored membership after a 16.5 s interruption at 17.045 s, showed 12 to 39 guest frames and recovered a peer-only disconnect in 2.386 s. The --binary cases matched all four hashes under the existing fault suite. The separate --network loopback TURN regression dropped 31 of 3,165 packets during shaping. It advanced from 115 to 203 frames and reached 11,607,731 verified bytes by 19.197 s. This last test does not establish availability of public TURN.
