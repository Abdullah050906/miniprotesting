Topic: Decentralized Peer-to-Peer Watch Party Platform with
Predictive Rate-Stretching Synchronization and Adaptive State
Compaction
1. Problem Identified:
In modern web-based media consumption, real-time collaborative watch parties have
become increasingly popular, allowing geographically dispersed users to stream
synchronized video content together while interacting via live chat. However,
existing commercial and open-source implementations face significant architectural
bottlenecks stemming from their reliance on centralized cloud streaming servers.
Routing multi-gigabyte video files through central media servers creates immense
infrastructure costs, single points of failure, and strict server bandwidth bottlenecks
when scaling to larger viewer groups. Furthermore, current platforms struggle with
network heterogeneity among participants, where varying local latency, jitter, and
packet loss cause playback timelines to drift apart continuously. Standard watch party
applications handle this timeline drift using aggressive "hard-seeking" or forced
buffering resets, which abruptly jump the video position, cut off ongoing audio, and
disrupt the user experience. Additionally, traditional client-server sync models
constantly flood the network with high-frequency timestamp updates, leading to
network congestion, high latency spikes, and severe battery drain on low-power edge
devices. The lack of a decentralized bandwidth-efficient media sharing mesh
combined with an adaptive latency-smoothing controller results in an inefficient,
expensive, and unsatisfactory collaborative streaming experience.
2. Existing Solutions:
Currently available watch party platforms and synchronization tools rely on
centralized client-server architectures or basic third-party media streaming APIs.
Commercial platforms typically ingest video streams onto central media servers or
Content Delivery Networks (CDNs) and fan out identical video streams to each user
individually, which drastically scales infrastructure overhead linearly with every
joining viewer. To maintain synchronization across viewers, existing solutions
generally implement a master-slave clock model where a central server broadcasts
authoritative playback timestamps over WebSockets at fixed intervals. When a client's
playback timestamp strays beyond a tight threshold, the client player executes a
forced seek operation (currentTime = targetTime) or pauses the local stream until the
slowest client catches up. These mechanisms are fundamentally reactive rather than
predictive, failing to account for fluctuating round-trip times (RTT) or dynamic
network degradation. Furthermore, existing state synchronization engines used for
room chat and metadata transmit every single user state mutation over the network
immediately without considering current network health. While some modern systems
utilize general-purpose Peer-to-Peer (P2P) file sharing protocols, they lack real-time
progressive media chunking optimized for video playback, rendering them incapable
of seamless media streaming without requiring full file pre-downloads.
Dept of Computer Science and Engineering Page 2
CONSUMER / USER CURRENT PROBLEM PROPOSED P2P WATCH PARTY
SOLUTION
Media Streamers & Watch Party Hosts Centralized servers incur high
hosting/bandwidth costs and limit
stream quality or room capacity.
Decentralized WebRTC P2P mesh
routes video bytes directly between
browsers, reducing server bandwidth
costs to near zero.
Viewers on Shaky/Mobile Networks Network latency jitter causes
constant video buffering, screen
freezing, and jarring "hard-seek"
jumps.
Predictive Rate-Stretching Controller
subtly adjusts playback speed (±8%)
to smoothly align viewers without
video skips or pops.
Low-Bandwidth Participants High-frequency network telemetry
floods shaky connections, leading
to packet drops and room
disconnections.
Adaptive Telemetry Monitor measures
live RTT and automatically compacts
state updates during poor network
conditions.
System Administrators Maintaining high-availability
centralized media pipelines
requires complex CDN scaling and
expensive cloud hardware.
Node.js signaling server only handles
lightweight initial handshakes, leaving
all heavy chunk processing to client
browsers.
Developers & Academic Reviewers Standard watch parties rely on
crude hacks and full file predownloads rather than rigorous
systems-engineering models.
Fully open, deterministic architecture
combining WebRTC binary swarms,
control theory loops, and ACIDcompliant SQLite storage.
3. Proposed Solution and its Advantages:
To overcome these architectural limitations, this project proposes a Decentralized Peerto-Peer Watch Party Platform that integrates a WebRTC binary data channel mesh
with an intelligent Predictive Rate-Stretching Controller and an adaptive network
telemetry engine. Instead of routing heavy video bytes through expensive cloud servers,
local video files are sliced into uniform 16 KB binary blocks (ArrayBuffers) and
swarmed directly between user browsers using WebRTC DataChannels, eliminating
central media server bandwidth bottlenecks and allowing instant progressive playback
without full file pre-downloads. To solve time drift without jarring skips, the system
introduces a proportional feedback control loop that monitors playback offsets against a
room clock and subtly stretches or compresses the HTML5 playbackRate (adjusting
speed smoothly within a safe ±8% margin), allowing lagging players to imperceptibly
glide back into sync without audio popping or screen freezes. Additionally, an integrated
SQLite-backed state compaction engine monitors real-time WebSocket Round-Trip Time
(RTT) using protocol-level ping/pong control frames to dynamically expand or contract
delta coalescing windows, reducing network traffic during poor connectivity. The main
advantages of this proposed system include zero server media bandwidth costs, true
decentralization, smooth glitch-free video synchronization across shaky networks, and
robust ACID-compliant local state management.
Dept of Computer Science and Engineering Page 3
Key Features of the Proposed System
● P2P WebRTC DataChannel Swarm: Direct browser-to-browser media chunk
streaming utilizing WebRTC binary DataChannels to eliminate cloud bandwidth
costs and central server dependencies.
● Progressive Binary Chunk Slicer: In-memory slicing engine that breaks local
media files into 16 KB ArrayBuffer blocks for instant progressive streaming
without requiring complete file downloads beforehand.
● Predictive Playback Rate-Stretching: Proportional control algorithm that
dynamically manipulates the HTML5 playbackRate to eliminate time drift
smoothly without hard-seeking or audio distortion.
● Network Telemetry Monitor: Continuous RTT calculation using WebSocket
ping/pong control frames to track connection health in real time.
● Adaptive Delta-Compaction Engine: Dynamic coalescing buffer that
automatically scales write-compaction windows based on current network latency
tiers (250ms to 3000ms).
● Transactional Local State (SQLite): Event-driven database triggers via bettersqlite3 and version-vector LWW (Last-Write-Wins) resolution for safe, conflictfree state synchronization.
● Lightweight Node.js Signaling Server: Ultra-compact signaling matchmaker
responsible solely for exchanging WebRTC SDP offers and ICE candidate
metadata.
4. Expected Outcomes:
● Product: A fully functional, production-ready decentralized watch party web
application featuring a P2P binary chunk mesh, predictive rate-stretching video
controller, adaptive network telemetry monitor, and local SQLite state manager.
● Showcasing in Project Exhibitions: Demonstrating the live peer-to-peer media
streaming mesh, latency-smoothing controller, and serverless bandwidth
offloading at university, national, and inter-college technical project exhibitions.
● Applying for Funding: Submitting the project for institutional student research
grants and open-source developer grants focused on decentralized web
technologies and edge computing innovation.
● Publications: Writing and submitting a peer-reviewed technical research paper
detailing the application of proportional feedback control loops and dynamic delta
coalescing in decentralized P2P video synchronization.
● Other Outcomes: Open-source release of the core rate-stretching controller and
WebRTC data channel mesh engine as reusable npm modules for local-first
distributed web development.