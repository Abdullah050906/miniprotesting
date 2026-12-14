# Decentralized Peer-to-Peer Watch Party Platform with Predictive Rate-Stretching Synchronization and Adaptive State Compaction

**BE Computer Science Engineering Mini-Project — Batch A15**  
*Students:* Ibrahim Khalilulla (4JN24CS059), Mohammed Abdullah H.K (4JN24CS192), Hemanth L.S (4JN24CS056), Atheeqh Ulla Khan (4JN25CS400)  
*Guide:* Dr. Jalesh Kumar B.E., M.Tech., Ph.D. — Professor and Head, Dept. of CSE, JNNCE, Shivamogga  
*Institution:* Visvesvaraya Technological University (VTU), Belagavi, Karnataka  

---

## Joining and leaving a room

Open the application, enter a display name and choose **Host Room**. Supply an unused room name or leave it blank for a generated ID. Choose **Share Room** to see the guest invite link. If automatic copying is blocked, select the displayed link and copy it manually. Invites expire after 15 minutes. Guests open that link and choose **Join as Guest**. A room supports four participants, including the host. Chat, invitations and **Leave room** work before anyone selects a video.

A refreshed tab attempts to rejoin. If the host leaves before selecting media, the earliest remaining participant becomes host. Once media has been selected, host departure leaves the room without playback authority. Create a new room to start another hosted session.

## 1. Executive Summary & Research Foundation

Collaborative web-based watch parties typically rely on centralized cloud media ingestion servers (fanning out duplicate multi-gigabyte video streams) or basic reactive client-server synchronization over WebSockets. When local network latency fluctuates or clock drift occurs, traditional systems execute aggressive **hard-seeks** (`video.currentTime = targetTime`), causing jarring video stutter, audio pops, and repetitive buffering wheels. Furthermore, multiplexing high-volume file transfers on the same connection as real-time sync messages causes severe head-of-line blocking (the "Traffic Jam" problem).

This project upgrades the baseline application into a decentralized, multi-user WebRTC mesh platform addressing the three critical research gaps identified in literature:

1. **Gap 1: Seamless Playback Drift Correction Without User Disruption** (*Boronat et al. 2021 [8], Montagud et al. 2018 [12]*)  
   **Solution:** Built a **Predictive Playout Rate-Stretching Controller (Adaptive Media Playout - AMP)** that dynamically micro-tunes `video.playbackRate` within a safe $\pm 8\%$ margin ($0.92\times - 1.08\times$) for small to moderate drift ($30\text{ ms} \le |\text{drift}| \le 1000\text{ ms}$). Hard seeks are reserved strictly for large jumps ($> 1000\text{ ms}$).

2. **Gap 2: Preventing Big File Transfers from Delaying Real-Time Messages** (*Islam et al. 2022 [4], Weinrank et al. 2021 [7]*)  
   **Solution:** The app uses three WebRTC data channels.
   - `sync-stream`: Low-latency, unordered and unreliable SCTP channel (`ordered: false, maxRetransmits: 0`) for timestamped beacons.
   - `control-stream` delivers ordered, reliable playback commands and snapshots. All participants must reload after updating.
   - `bulk-stream`: Reliable SCTP channel for chunk exchange with explicit **backpressure flow control** (monitoring `RTCDataChannel.bufferedAmount` against high/low watermarks: $256\text{ KB}$ and $64\text{ KB}$) to eliminate browser buffer bloat.

3. **Gap 3: Accurate Time Alignment Across Browsers** (*Montagud et al. 2018 [12], Mahmoud & Abozariba 2025 [2]*)  
   **Solution:** Implemented a lightweight **NTP-over-WebSocket protocol** estimating Round-Trip Time (RTT) and clock offset with rolling median outlier filtering, using the median of low-delay samples. Network asymmetry can bias the estimate.

---

## 2. Codebase Audit: Identified Defects & Technical Improvements

| Subsystem | Baseline Code Defect | Root Cause in Code | Implemented Technical Fix |
| :--- | :--- | :--- | :--- |
| **Room Partitioning** | No room isolation; all connected users dumped into one global swarm. | `server.js` maintained a single flat `clients = new Set()`. | Implemented room partitioning with `roomId`, room hosts, guest tracking, and dynamic host failover (`HOST_CHANGED`). |
| **Clock Alignment** | Clocks assumed identical; drift up to 50 $\mu\text{s/s}$ caused continuous desynchronization. | No global time reference; relying purely on local browser `Date.now()`. | Added NTP ping-pong (`NTP_PING` / `NTP_PONG`) over WebSocket with moving median filter for clock offset and RTT. |
| **Channel Contention** | Heavy video chunks blocked playback sync packets (Head-of-Line blocking). | Single data channel `swarm-stream` (`ordered: true`) carried both chunks and control packets. | Separate sync, control and bulk streams share the same network connection. |
| **Buffer Management** | Unchecked sending caused send queue to balloon, leading to buffer bloat and tab crashes. | Chunks sent without inspecting `bufferedAmount`. | Implemented backpressure queue with $256\text{ KB}$ high watermark and `onbufferedamountlow` drain callback at $64\text{ KB}$. |
| **Playout Sync** | Video stuttered and popped audio on every drift adjustment. | Reactive hard-seeking on play/pause/seek events; no continuous drift correction. | Implemented Proportional Rate-Stretching ($0.92\times - 1.08\times$) with $30\text{ ms}$ deadband and $1000\text{ ms}$ hard-seek ceiling. |
| **File Seeding** | Host-only download; guests did not seed chunks to other guests. | Sequential download loop without piece announcement or multi-peer request scheduling. | Implemented BitTorrent-style piece bitmap, `HAVE_PIECE` broadcasts, Adler-32 integrity verification, and Rarest-First scheduling. |
| **Diagnostics & UI** | No diagnostics for connection type, throughput, drift, or chunk status. | Basic UI with limited status label. | Built a full real-time dashboard: Mesh Diagnostics table, Chunk Availability Canvas, Live Sync Telemetry, and CSV Export. |

---

## 3. System Architecture & Data Flow

```
                               +--------------------------------------------+
                               |             Node.js & Express              |
                               |         Signaling & NTP Server             |
                               |  - Multi-Room Partitioning (roomId)        |
                               |  - SDP Offer/Answer & Trickle ICE Relay    |
                               |  - Global NTP Reference Clock Engine       |
                               +--------------------------------------------+
                                             /               \
                         WebSocket Signaling/                 \WebSocket Signaling
                                           /                   \
                                          v                     v
                 +-------------------------------+       +-------------------------------+
                 |       Browser Client A        |       |       Browser Client B        |
                 |       (Authoritative Host)    |       |       (Guest / Seeder)        |
                 |                               |       |                               |
                 |  - HTML5 Video Controller     |       |  - HTML5 Video Controller     |
                 |  - NTP Clock Sync Engine      |       |  - NTP Clock Sync Engine      |
                 |  - Chunk Slicer + Adler32     |       |  - Adaptive Playout (AMP)     |
                 |  - Service Worker (/stream)   |       |  - Progressive BitTorrent     |
                 +-------------------------------+       +-------------------------------+
                                 \                               /
                                  \==== Direct WebRTC Mesh ======/
                                        PeerConnection (STUN/TURN)
                                  
                                  Channel 1: 'sync-stream' (Unordered, UDP)
                                  -> High-frequency SYNC_BEACON
                                  Channel 3: control-stream (ordered, reliable)
                                  -> PLAY_CONTROL and snapshot requests
                                  
                                  Channel 2: 'bulk-stream' (Ordered, Backpressure)
                                  -> Torrent Chunks, HAVE_PIECE, Adler32
```

---

## 4. Simulated benchmarks

For measured local browser drift, run `node tests/run_binary.cjs --sync` with the MP4 fixtures described below. Set SYNC_RESULTS to an output JSON path to retain paired time samples. See docs/PROGRESS.md for the environment and convergence definition.

The system includes automated reproducible benchmarks comparing the naive baseline against our improved architecture under simulated network jitter ($65\text{ ms}$ with ping spikes) and clock drift ($30\text{ ppm}$):

| Evaluation Metric | Naive Baseline (Hard-Seek) | Proposed Improved System (AMP + Swarm) | Observed Improvement |
| :--- | :--- | :--- | :--- |
| **Host Upload Required (100MB File, 6 Guests)** | $600.0\text{ MB}$ | **$118.0\text{ MB}$** | **$-80.3\%$ Server Bandwidth Offload** |
| **File Distribution Completion Time** | $600\text{ s}$ | **$138\text{ s}$** | **$4.3\times$ Faster Distribution** |
| **Guest-to-Guest Seeding Contribution** | $0\%$ (Host uploads all) | **$80.3\%$** | **Decentralized Multi-Peer Seeding** |
| **Disruptive Hard Seeks (120s playback)** | $307\text{ seeks}$ (continuous video freeze) | **$0\text{ seeks}$** | **$100\%$ Elimination of Stutters** |
| **Mean Playout Drift (Skew)** | $34.6\text{ ms}$ | **$24.7\text{ ms}$** | **$28.6\%$ Tighter Synchronization** |
| **Audio Glitches & Pops** | Frequent on each hard-seek | **Zero (Imperceptible speed stretching)** | Glitch-free smooth playback |

*Full CSV output is saved at `p2p-watch-party/benchmark_results.csv` and can also be exported live from the browser dashboard.*

---

## 5. Getting Started & Setup Guide

### Prerequisites
- Node.js 22 or newer (tested on v24). Install dependencies with npm install before starting. The native better-sqlite3 module needs a compatible build for your platform.
- Modern Web Browser (Chrome, Edge, Firefox, Brave, Safari)

### Installation
```bash
# Clone the repository
git clone https://github.com/IbrahimK19/mini-project.git
cd mini-project/p2p-watch-party

# Install dependencies (Express, WS)
npm install
```

### Running the Application
```bash
# Start the P2P Signaling & NTP Server
node server.js
```
The server will start at: `http://localhost:3000`

---

## 6. Multi-Device & Cross-Network Usage

### Progressive MP4 playback on multiple devices

Use localhost or loopback only when both browsers run on the server machine. On other devices, including the same Wi-Fi, open the app through **HTTPS with a trusted certificate** and secure WebSocket forwarding. A plain HTTP LAN address cannot register the player service worker. Localhost on a phone points to the phone itself.

1. For the optional public demo, install cloudflared on PATH and run `npm run start:public` from p2p-watch-party. Wait for both HTTPS checks, which can take several minutes. Open the printed **Room URL**. Each start creates new temporary addresses. Anyone with the room server address can create a room. Keep the PC awake and stop the demo with Ctrl+C when finished.
2. Open the HTTPS URL on the host, create a room and use **Share Room**. Guests must open the full HTTPS invitation, including its fragment. Refresh existing tabs after updating the worker.
3. Select a compatible MP4 (up to 1 GiB). The host hashes the file first. Guests can begin after receiving a playable verified prefix. Select **Enable synchronized playback** if prompted. If playback stalls, check that a source is online and select **Retry playback**. The room tunnel carries signaling. A separate tunnel can carry encrypted peer media if a direct path fails.

The verified Chrome fixtures use H.264 video at 640x360 and 24 fps with one-second keyframe spacing. They include 2- and 48-second fast-start MP4s with stereo AAC, a 48-second MP4 with its movie index at the end and a 48-second silent MP4. Other ordinary MP4s are checked by the host browser and require compatible decoders on each guest. For broad compatibility use H.264 with optional AAC audio. WebM and fragmented MP4 are outside this playback profile. BIN remains a separate transfer-only option.

From the app directory with FFmpeg (libx264 and AAC) on PATH, run `node tests/mp4_fixtures.cjs`. Set MP4_FIXTURES to the printed directory, then run `node tests/run_binary.cjs --progressive`. FFMPEG_PATH and CHROME_PATH can override the executable paths. The regression uses independent disposable Chrome profiles on loopback. It holds back media beyond 2 MiB and checks presented frames while the transfer is incomplete.

### Large video playback

The percentage counts all verified chunks. The buffered-seconds display estimates continuous playable time from the current position. A seek can require a missing chunk even at high download percentages. Keep the source and faster guests connected so they can upload verified pieces to slower devices. After a prolonged stall the player can reopen the stream without clearing the verified store. Use Retry playback if automatic recovery is exhausted.

For a large test, generate fixtures with `node tests/mp4_fixtures.cjs --large`, set MP4_FIXTURES to the printed directory and run `node tests/run_binary.cjs --large`. This uses one host and four local guests with injected request delays. It needs enough RAM for four in-memory copies plus Chrome and media buffers.

### Scenario B: Across Different Networks (NAT / Firewalls / Cellular)
1. Host and guests must use the same new Room URL and invite. The default `npm start` uses WebRTC with public STUN. The retired public TURN configuration was removed. A single website tunnel alone cannot relay peer traffic.
2. In public demo mode, both members of a failed peer link can request the encrypted fallback after six seconds or earlier ICE failure. The extra process forwards encrypted packets through its own tunnel and uses the serving PC's upload and download bandwidth. Both browsers must support Web Crypto and both HTTPS origins must be reachable. The relay cannot guarantee enough bandwidth for a given video.
3. Diagnostics distinguish `Direct P2P`, `TURN Relay` if a TURN service is supplied, and `Encrypted relay (WSS)`. The media process sees encrypted traffic, timing and volume. Room signaling authenticates peer public keys, so use a trusted app host. Temporary public mode defaults to a separate `data/public.sqlite` room database. Do not run two server instances on the same live database.

---

## 7. Running Automated Tests & Benchmarks

Run the complete test suite (unit tests and benchmarks):
```bash
cd p2p-watch-party
node --test tests/signaling_rooms.test.js tests/chunk_scheduler_seeding.test.js tests/adaptive_playout_controller.test.js
node tests/run_all_benchmarks.js
```

### Verified Test Suites:
1. `tests/signaling_rooms.test.js`: Validates WebSocket signaling, NTP clock ping-pong, room isolation boundaries, and automatic host migration on disconnection.
2. `tests/chunk_scheduler_seeding.test.js`: Validates Adler-32 chunk integrity checks, deadline-aware urgent chunk scheduling, rarest-first swarm distribution, and multi-guest chunk forwarding.
3. `tests/adaptive_playout_controller.test.js`: Validates the mathematical convergence of the Adaptive Media Playout controller under cumulative clock drift and jitter.
4. `tests/run_all_benchmarks.js`: Generates quantitative benchmark comparisons between naive and improved systems and exports `benchmark_results.csv`.

---

## 8. Academic References (IEEE Style)

- **[1]** J. Geng and S. Fujita, "Enhancing Crowd-Sourced Video Sharing through P2P-Assisted HTTP Video Streaming," *Electronics*, vol. 13, no. 7, art. 1270, pp. 1–17, Mar. 2024.
- **[2]** H. Mahmoud and R. Abozariba, "A systematic review on WebRTC for potential applications and challenges beyond audio video streaming," *Multimedia Tools and Applications*, vol. 84, no. 6, pp. 2909–2946, 2025.
- **[3]** J. Chen and S. Fujita, "Adaptive Multi-Hop P2P Video Communication: A Super Node-Based Architecture for Conversation-Aware Streaming," *Information*, vol. 16, no. 8, art. 643, pp. 1–19, Jul. 2025.
- **[4]** S. Islam, M. Welzl, and T. Fladby, "Real-Life Implementation and Evaluation of Coupled Congestion Control for WebRTC Media and Data Flows," *IEEE Access*, vol. 10, pp. 96328–96340, Sep. 2022.
- **[5]** D. Diaz, D. Sidarchuk, D. Stolarz, and J. Aguerre, "A Demand-Aware Adaptive Streaming Strategy for High-Quality WebRTC Videoconferencing," in *Proc. 2023 IEEE RTC Conf.*, 2023, pp. 1–6.
- **[6]** D. Diaz, "Toward Real-Time Video Streaming Over WebRTC Data Channels to Support Supplementary Video Codecs and Formats in the Browser," in *Proc. 2024 IEEE RTC Conf.*, 2024, pp. 1–6.
- **[7]** F. Weinrank et al., "WebRTC Data Channels," *IEEE Communications Standards Magazine*, vol. 5, no. 1, pp. 106–113, Mar. 2021.
- **[8]** F. Boronat, M. Montagud, P. Salvador, and J. Pastor, "Wersync: A web platform for synchronized social viewing enabling interaction and collaboration," *JNCA*, vol. 176, art. 102939, pp. 1–18, 2021.
- **[9]** J. Lu, "Design and Implementation of a Real-Time Collaborative Multi-End Interaction Platform Based on WebSocket and WebRTC," in *Proc. 2025 IEEE ISCAIT*, 2025, pp. 1–5.
- **[10]** V. Sharma et al., "Peer-to-Peer Communication using Web Sockets and Web RTC," in *Proc. 2024 IEEE INNOCOMP*, 2024, pp. 586–591.
- **[11]** V. Singh, S. Ahsan, and J. Ott, "Performance Evaluation of WebRTC Data Channels," in *Proc. 2015 IEEE ISCC*, 2015, pp. 788–793.
- **[12]** M. Montagud, P. Cesar, F. Boronat, and J. Jansen, Eds., *MediaSync: Handbook on Multimedia Synchronization*, Springer, 2018.

### Signaling state and recovery

Run one Node process per local SQLite file. By default the app creates p2p-watch-party/data/rooms.sqlite. WATCH_DB selects another private writable location. Keep the database, WAL and shared memory files outside the web root. Chat text, display names and control metadata are stored locally in plaintext. Restrict access to the server account. No video content or raw access tokens are stored.

On a quick restart, reconnect with the same browser session. A disconnected membership has a 15-second resume window. Invites rotate after restart. With active media the recovered room has no authorized media source. Create a new room and select the original file to resume sharing. History is retained for server recovery and diagnostics, not automatically played or shown as new chat.

Only peer progress reports are batched. WATCH_COMPACTION=off disables this for comparison. From p2p-watch-party, run node --test tests/*.test.js and node tests/state_benchmark.cjs. See docs/DECISIONS.md and docs/PROGRESS.md in the repository root for ownership and measurements.
