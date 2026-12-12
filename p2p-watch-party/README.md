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
   **Solution:** Built a **Predictive Playout Rate-Stretching Controller (Adaptive Media Playout - AMP)** that dynamically micro-tunes `video.playbackRate` within a safe $\pm 8\%$ margin ($0.92\times - 1.08\times$) for small to moderate drift ($30\text{ ms} \le |\text{drift}| \le 1000\text{ ms}$), completely eliminating video stutter and audio pops. Hard seeks are reserved strictly for large jumps ($> 1000\text{ ms}$).

2. **Gap 2: Preventing Big File Transfers from Delaying Real-Time Messages** (*Islam et al. 2022 [4], Weinrank et al. 2021 [7]*)  
   **Solution:** Architected **Dual WebRTC DataChannels**:
   - `sync-stream`: Low-latency, unordered and unreliable SCTP channel (`ordered: false, maxRetransmits: 0`) dedicated exclusively to time-critical playback beacons and control packets.
   - `bulk-stream`: Reliable SCTP channel for chunk exchange with explicit **backpressure flow control** (monitoring `RTCDataChannel.bufferedAmount` against high/low watermarks: $256\text{ KB}$ and $64\text{ KB}$) to eliminate browser buffer bloat.

3. **Gap 3: Accurate Time Alignment Across Browsers** (*Montagud et al. 2018 [12], Mahmoud & Abozariba 2025 [2]*)  
   **Solution:** Implemented a lightweight **NTP-over-WebSocket protocol** estimating Round-Trip Time (RTT) and clock offset with rolling median outlier filtering, providing sub-millisecond global time consensus across heterogeneous physical devices.

---

## 2. Codebase Audit: Identified Defects & Technical Improvements

| Subsystem | Baseline Code Defect | Root Cause in Code | Implemented Technical Fix |
| :--- | :--- | :--- | :--- |
| **Room Partitioning** | No room isolation; all connected users dumped into one global swarm. | `server.js` maintained a single flat `clients = new Set()`. | Implemented room partitioning with `roomId`, room hosts, guest tracking, and dynamic host failover (`HOST_CHANGED`). |
| **Clock Alignment** | Clocks assumed identical; drift up to 50 $\mu\text{s/s}$ caused continuous desynchronization. | No global time reference; relying purely on local browser `Date.now()`. | Added NTP ping-pong (`NTP_PING` / `NTP_PONG`) over WebSocket with moving median filter for clock offset and RTT. |
| **Channel Contention** | Heavy video chunks blocked playback sync packets (Head-of-Line blocking). | Single data channel `swarm-stream` (`ordered: true`) carried both chunks and control packets. | Separated into Dual DataChannels: `sync-stream` (unordered/unreliable UDP-style) and `bulk-stream` (reliable TCP-style). |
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
                                  -> High-frequency SYNC_BEACON & controls
                                  
                                  Channel 2: 'bulk-stream' (Ordered, Backpressure)
                                  -> Torrent Chunks, HAVE_PIECE, Adler32
```

---

## 4. Empirical Evaluation & Benchmark Results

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
- Node.js (v18+ recommended; tested on v24)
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

### Scenario A: Same Local Wi-Fi Network
1. Find your host computer's local IP address (`ipconfig` on Windows or `ifconfig` on macOS/Linux, e.g., `192.168.1.15`).
2. On Host device, open: `http://192.168.1.15:3000`
3. Enter Room ID (e.g., `movie-night`) and click **Host Room**.
4. On Guest devices (laptops, smartphones, tablets) connected to the same Wi-Fi, open: `http://192.168.1.15:3000/?room=movie-night`
5. Click **Join as Guest**. The devices will connect directly via WebRTC peer connection!

### Scenario B: Across Different Networks (NAT / Firewalls / Cellular)
1. The application includes public Google and Twilio STUN servers (`stun:stun.l.google.com:19302`) and OpenRelay TURN fallback (`turn:openrelay.metered.ca:80`).
2. When peers are behind symmetric NATs or restrictive cellular firewalls, the application automatically falls back to TURN relay.
3. The live diagnostics table in the UI will display `Direct P2P (srflx/host)` for direct peer links or `TURN Relay` for relayed links.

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
