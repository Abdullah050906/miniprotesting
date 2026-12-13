# Performance baseline | b6b8ecd

Before any optimization. One run per size, Windows, Node 24.21.0, Chrome 158.0.8127.108 headless, independent disposable processes and profiles, local signaling with file-backed temporary SQLite, real WebRTC and service-worker MP4 playback. No WAN shaping for the size comparison. The selected ICE route was not recorded. No physical network, TURN or NAT performance claim. The recording depicts a different, apparently higher bitrate file. [Audit](STREAMING_AUDIT.md) separates those observations from local measurements.

## Cold selection with a guest already in the room

Times in seconds from initiating host file selection. Metadata is the first host METADATA send. First chunk is the first verified store insertion. Frame means the first requestVideoFrameCallback presentation, which can precede playing. The host was started at readyState ≥ 3. Initial wait is selection to first guest playing event, including host preparation.

| Decimal size | Metadata | First chunk | Host frame | Guest frame | Initial wait | Verified at guest frame | File complete | Verified MB/s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 MB | 1.000 | 1.054 | 1.331 | 1.390 | 1.446 | 24/1,530 | 18.849 | 5.633 |
| 500 MB | 4.369 | 4.522 | 4.548 | 4.955 | 5.029 | 32/7,639 | 87.840 | 6.008 |
| 1 GB | 13.444 | 13.687 | 13.627 | 14.146 | 14.201 | 34/15,273 | 312.042 | 3.355 |

Throughput divides full verified bytes by elapsed first-to-last verified insertion. The first insertion contributes a small positive bias. Exact initialization range completion was not separately timestamped. First chunk and first presentation bound useful startup. Guest buffers held just 2,228,224 bytes at the first 1 GB frame. Host play to guest playing was 48, 497 and 636 ms respectively. These are not ten join-to-canplay samples.

In a separate 1 GB late-join run the host started five seconds before guest admission. The guest presented at 1.364 s from starting the join with only 33 pieces, then showed 14 frames, 6.776 s position and 1.077x at 2.114 s. The latest host frame reported 6.784 s. Initial presentation is distinct from aligned motion.

## Continuity and drift

| Size | Observed after playing | Guest frame callbacks | Stalls / time | Advancing intervals | Steady mean / P95 absolute drift ms | Active mean / P95 ms | +450 ms recovery | Rate range | Corrective seeks |
|---|---:|---:|---|---:|---|---|---:|---|---:|
| 100 MB | 60.05 s | 1,426 | 0 / 0 s | 100% | 34.96 / 37.53 | 89.41 / 290.45 | 6.586 s | 0.920–1.022 | 0 |
| 500 MB | 83.18 s | 1,985 | 0 / 0 s | 100% | 29.74 / 37.43 | 79.20 / 284.70 | 6.933 s | 0.920–1.053 | 0 |
| 1 GB | 1,201.42 s | 28,785 | 0 / 0 s | 100% | 23.65 / 26.40 | 29.54 / 37.90 | 6.506 s | 0.920–1.051 | 0 |

Waiting episodes after playing exclude paused and seeking events. All consecutive observations after first sampled playing showed an increased frame count. This measure misses sub-sample freezes. About 298 s of the 20-minute session involved incomplete data. The remainder exercised post-transfer playback.

Each run introduced +0.450 s on the guest after 7 s of media time at a small initial offset. Recovery ends on the tenth consecutive observation below 50 ms absolute drift with guest ready, playing and not seeking. Sampled about every 100 ms around injection and once per second otherwise. Both processes report synchronized local epoch samples. Absolute error uses guest minus host time corrected for sampling gap at host rate. Active samples (114, 140, 1,242) include the deliberately oversampled disturbance. Steady samples (46, 69, 1,175) begin one second after recovery. P95 uses nearest rank. No causal performance comparison across runs is implied.

## Queue, memory and payload

| Size | Host uploaded B | Guest uploaded B | Peak bulk bufferedAmount host / guest B | Peak pending indexes | Host RSS peak / sustained MB | Guest RSS peak / sustained MB | Guest backing storage peak MB |
|---|---:|---:|---|---:|---|---|---:|
| 100 MB | 100,247,069 | 0 | 591,984 / 436 | 12 | 1164.7 / 855.0 | 1302.3 / 962.5 | 104.0 |
| 500 MB | 500,585,174 | 0 | 714,531 / 778 | 12 | 1202.6 / 877.0 | 1374.7 / 1280.9 | 513.1 |
| 1 GB | 1,000,897,117 | 0 | 1,034,427 / 344 | 12 | 1001.8 / 655.9 | 1604.8 / 989.6 | 1019.5 |

Two participants provide no downstream receiver for the guest. Binary payload counts exclude the 48-byte application header, control traffic and transport retries. No excess payload or additional piece requests were observed here. Pending indexes track requests until verified. BulkQueue retained zero JS bytes immediately after enqueue returned on both endpoints in these runs. This excludes in-progress file reads and channel buffers. Guest Chrome backing storage was sampled via Runtime.getHeapUsage approximately every two seconds. Process-tree working sets were sampled about every five seconds beginning at 7.9, 7.8 and 29.8 s respectively. Peaks are sampled lower bounds, sustained values are medians of the last six readings. Shared pages can be counted twice and swapped buffers can leave the working set.

## Multi-peer and interruption probes

An observer added per-sender reporting to a temporary copy of browser_swarm.cjs. Real independent Chrome processes used watch-48.mp4 (11,607,731 B). One early guest, remaining guests joined after playback exceeded two seconds. One duplicate request per guest and a dropped request for piece 40 on the first late viewer. The retry changed channels. All participants passed byte and SHA-256 comparisons.

| Participants | Host B | Guest uploads in join order B | Guest share | Extra payload B | Room completion s | Frame increases over 2 s, host first |
|---|---:|---|---:|---:|---:|---|
| 3 | 17,833,651 | 5,381,811 / 0 | 23.18% | 0 | 6.375 | 48 / 46 / 46 |
| 4 | 22,421,171 | 11,484,518 / 851,968 / 65,536 | 35.61% | 0 | 6.621 | 48 / 49 / 46 / 43 |

No measured stalls in these short windows. Staggered arrival biases upload opportunities. Separate host departure test recovered piece 40 from a guest, reported piece 60 unavailable and paused without authority. This does not cover losing a busy guest seeder on a WAN.

For starvation, the test suppressed outgoing guest requests for indexes ≥32 until 30 s on the 48 s fixture. This is application fault injection, not packet loss. At 8.1 s there were 181 frames. At 12.1 s playback was stuck at 197 frames and readyState 2. At 16.1 s the media error code was 2. At 28.1 s the retry prompt appeared despite 191 accepted timeline packets. At 32.1 s still only 32 pieces. By 36.2 s the guest had 143 pieces, was playing near 35.82 s and had accepted 245 updates. At 40.15 s all pieces were verified and the guest had presented 286 frames. Playback reached EOF. Persistent failure under the specific recorded network remains unverified.

## Reproduction inputs

The temporary test workspace is %TEMP%/watch-audit-b6b8ecd on the measurement machine. Keep these inputs for comparison. Scripts and raw observations are local, outside application code. From p2p-watch-party use node "$env:TEMP\watch-audit-b6b8ecd\runner.cjs" 1000 (then 500, 100). The runner uses tests/browser_rooms.cjs and the production server with a disposable database. Start rss.py with the same size once the new JSONL header appears. Archive existing logs before rerunning. probe-run.cjs accepts late or hold. The hold and swarm runs use watch-48.mp4 in the existing temporary fixture directory. The source observer hooks delegate to the original send, enqueue and store methods. No fake media, controller or transfer endpoints.

FFmpeg 9.0.2, 24-second testsrc2 at 640×360 and 24 fps, H.264 Constrained Baseline yuv420p, ultrafast, GOP 24, 5700k CBR with 11400k buffer, stereo 44.1 kHz AAC-LC 96k sine. Loop with stream copy, decimal size targets and fast-start remux. Resulting container bitrates 5.747–5.748 Mb/s. Actual sizes equal host payloads above.

| Duration | SHA-256 of fixture |
|---|---|
| 2:19.53 | 6e5476f94a7c96fb6f8e61c6e9c52e14e2a83bc1a7a9f1d9a2ab418749f75905 |
| 11:36.65 | 6a4d041f114d5d297a0d4003b8feb01cf06d222392b5dd4917b8af8a3d3c20d6 |
| 23:12.95 | 3368bfd7e8b445259608772be55530a464811e20a3c0bb8c249888660b9fc074 |

All 45 existing Node tests passed. The size runs checked verified payload counts and frame motion. They did not perform an additional full reconstructed hash comparison. No post-change measurements exist yet.
