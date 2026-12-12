/**
 * Decentralized P2P Watch Party Platform
 * Features:
 * - WebSocket Room Signaling & Multi-Guest Room Partitioning
 * - NTP-style Clock Synchronization & Outlier-Filtered Offset Estimation
 * - Dual WebRTC DataChannels (sync-stream: unordered/unreliable for low-latency telemetry; bulk-stream: reliable with backpressure)
 * - BitTorrent-Style Swarm Distribution with Guest-to-Guest Seeding & Rarest-First / Deadline-Aware Scheduling
 * - Predictive Rate-Stretching Controller (Adaptive Media Playout: ±8% smooth drift correction without audio pop)
 * - Live WebRTC ICE Diagnostics (Direct P2P vs TURN Relay detection)
 * - Research Benchmark Telemetry Logging & CSV Export
 */

import { computeAdler32 } from './chunk-integrity.js';
import { ChunkStore } from './chunk-store.js';
import { createInviteDialog } from './room-invite.js';
import { SignalingClient } from './signaling-client.js';
import { createIceServersConfig, createPeerRecord, isPeerHealthy } from './peer-manager.js';
import { ChunkScheduler } from './chunk-scheduler.js';
import { projectHostTime, canApplyMediaState } from './media-player.js';
import { SyncController } from './sync-controller.js';
import { TelemetryStore } from './telemetry.js';
import { escapeHtml, formatBytes, roomErrorMessage } from './ui.js';

(() => {
    // --- Global State & Configuration ---
    const CONFIG = {
        CHUNK_SIZE: 64 * 1024, // 64 KB
        SYNC_BEACON_INTERVAL_MS: 150, // Host broadcast interval
        NTP_INTERVAL_MS: 10000, // NTP sync refresh interval
        BACKPRESSURE_HIGH_WATERMARK: 1024 * 1024, // 1 MB
        BACKPRESSURE_LOW_WATERMARK: 256 * 1024, // 256 KB
        MAX_INFLIGHT_PER_PEER: 12,
        PREFETCH_LOOKAHEAD_CHUNKS: 96, // 6 MB sequential lookahead ahead of player cursor
        REQUEST_TIMEOUT_MS: 3000,
        DEADBAND_THRESHOLD_S: 0.030, // 30 ms deadband
        HARD_SEEK_THRESHOLD_S: 4.000, // 4000 ms threshold for hard seek (prefer smooth rate stretching below 4s)
        MAX_RATE_DEVIATION: 0.15, // ±15% smooth rate stretching limit (0.85x to 1.15x)
        ICE_SERVERS: createIceServersConfig()
    };

    // --- State Variables ---
    let myId = null;
    let myRoomId = null;
    let isHost = false;
    let hostId = null;
    let membership = null;
    let leavingRoom = false;
    try { membership = JSON.parse(sessionStorage.getItem('roomMembership')); }
    catch { sessionStorage.removeItem('roomMembership'); }
    const params = new URLSearchParams(location.search);
    if (params.has('room') && params.get('room').trim().toLowerCase() !== membership?.roomId) membership = null;
    function authority(id) {
        hostId = id;
        isHost = Boolean(myId && myId === id);
        elements.hostControls.classList.toggle('hidden', !isHost);
    }
    function forgetMembership() {
        membership = null;
        sessionStorage.removeItem('roomMembership');
    }
    let localDisplayName = '';

    // NTP Clock State
    let ntpOffset = 0; // serverTime - localTime
    let ntpRtt = 0;
    let ntpSamples = [];

    // Media & Chunk State
    let hostFile = null; // Host File handle for zero-copy on-demand chunk slicing
    let fileMetadata = null; // { name, size, totalChunks, type }
    let totalChunksExpected = 0;
    const chunkStore = new ChunkStore();
    let urgentChunkRequests = new Set(); // Chunks prioritized by video player range requests

    // Peer Swarm Map: peerId -> PeerRecord
    // PeerRecord: {
    //   peerId, pc, syncChannel, bulkChannel,
    //   role, displayName, connectionType: 'unknown'|'direct'|'relayed',
    //   hasChunks: Set<number>, inflight: Map<number, timestamp>,
    //   bytesSent: 0, bytesReceived: 0, chunksSeeded: 0,
    //   sendQueue: [], isBackpressured: false
    // }
    const swarmPeers = new Map();

    // Research Evaluation & Telemetry Log
    const telemetryStore = new TelemetryStore(5000);
    const chunkScheduler = new ChunkScheduler();
    const syncController = new SyncController({
        deadbandThresholdS: CONFIG.DEADBAND_THRESHOLD_S,
        hardSeekThresholdS: CONFIG.HARD_SEEK_THRESHOLD_S,
        maxRateDeviation: CONFIG.MAX_RATE_DEVIATION
    });
    let hardSeekCount = 0;
    let lastSkewMs = 0;
    let currentPlayoutRate = 1.0;
    let syncStateStatus = 'Ready';

    // DOM Elements
    const elements = {
        roomDisplay: document.getElementById('roomDisplay'),
        myIdDisplay: document.getElementById('myIdDisplay'),
        clockOffsetDisplay: document.getElementById('clockOffsetDisplay'),
        rttDisplay: document.getElementById('rttDisplay'),
        videoElement: document.getElementById('localVideo'),
        videoLoader: document.getElementById('videoLoader'),
        loaderText: document.getElementById('loaderText'),
        roomSetupModal: document.getElementById('roomSetupModal'),
        roomIdInput: document.getElementById('roomIdInput'),
        displayNameInput: document.getElementById('displayNameInput'),
        hostBtn: document.getElementById('hostBtn'),
        guestBtn: document.getElementById('guestBtn'),
        hostControls: document.getElementById('hostControls'),
        videoFilePicker: document.getElementById('videoFilePicker'),
        fileInfoText: document.getElementById('fileInfoText'),
        peerTableBody: document.getElementById('peerTableBody'),
        swarmStatsText: document.getElementById('swarmStatsText'),
        chunkCanvas: document.getElementById('chunkCanvas'),
        telemetrySkew: document.getElementById('telemetrySkew'),
        telemetryRate: document.getElementById('telemetryRate'),
        telemetryState: document.getElementById('telemetryState'),
        telemetrySeeks: document.getElementById('telemetrySeeks'),
        exportCsvBtn: document.getElementById('exportCsvBtn'),
        copyRoomBtn: document.getElementById('copyRoomBtn'),
        injectDriftBtn: document.getElementById('injectDriftBtn'),
        chatInput: document.getElementById('chatInput'),
        sendChatBtn: document.getElementById('sendChatBtn'),
        chatMessages: document.getElementById('chatMessages')
    };

    // --- Service Worker Communication ---
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('/sw.js', { scope: '/' })
            .then(reg => {
                console.log('[SW] Service Worker registered with scope:', reg.scope);
            })
            .catch(err => console.error('[SW] Service Worker registration failed:', err));

        navigator.serviceWorker.addEventListener('message', (event) => {
            const data = event.data;
            if (data?.type === 'READ_PIECE' && event.ports[0]) {
                const chunk = chunkStore.get(data.index);
                event.ports[0].postMessage(chunk || null);
                event.ports[0].close();

                // Always keep a sequential lookahead window urgent ahead of the player's read cursor
                if (totalChunksExpected > 0) {
                    const lookaheadEnd = Math.min(totalChunksExpected - 1, data.index + CONFIG.PREFETCH_LOOKAHEAD_CHUNKS);
                    let addedUrgent = false;
                    for (let i = data.index; i <= lookaheadEnd; i++) {
                        if (!chunkStore.has(i) && !urgentChunkRequests.has(i)) {
                            urgentChunkRequests.add(i);
                            addedUrgent = true;
                        }
                    }
                    if (!chunk || addedUrgent) {
                        scheduleSwarmTick();
                    }
                }
                return;
            }
            if (data && data.type === 'PRIORITIZE_RANGE') {
                for (let i = data.startChunk; i <= data.endChunk; i++) {
                    if (!chunkStore.has(i)) {
                        urgentChunkRequests.add(i);
                    }
                }
                scheduleSwarmTick();
            }
        });
    }

    async function sendToSW(message) {
        const registration = await navigator.serviceWorker.ready;
        if (navigator.serviceWorker.controller) {
            navigator.serviceWorker.controller.postMessage(message);
        } else if (registration && registration.active) {
            registration.active.postMessage(message);
        }
    }

    const inviteDialog = createInviteDialog(document.getElementById('shareDialog'));

    // --- WebSocket Signaling & NTP Setup (with auto-reconnect) ---
    const wsProtocol = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
    let ntpIntervalId = null;
    const socket = new SignalingClient(`${wsProtocol}${window.location.host}`, {
        onOpen: () => {
            console.log('[Signaling] Connected to room signaling server.');
            runNtpSync();
            if (!ntpIntervalId) {
                ntpIntervalId = setInterval(runNtpSync, CONFIG.NTP_INTERVAL_MS);
            }
        },
        onClose: (backoffMs) => {
            inviteDialog.disconnected();
            elements.copyRoomBtn.disabled = true;
            if (leavingRoom) return location.replace(location.pathname);
            elements.hostBtn.disabled = elements.guestBtn.disabled = true;
            document.getElementById('roomError').textContent = backoffMs
                ? 'Waiting for the room server to reconnect...'
                : 'Room server unavailable. Reload to try again.';
            authority(null);
            elements.roomDisplay.textContent = backoffMs ? 'Reconnecting...' : 'Disconnected. Reload to rejoin.';
            console.warn(`[Signaling] Disconnected. Reconnecting in ${backoffMs}ms...`);
        },
        onMessage: async (msg) => {
            switch (msg.type) {
                case 'WELCOME':
                    if (msg.protocolVersion !== 1) {
                        elements.hostBtn.disabled = elements.guestBtn.disabled = true;
                        document.getElementById('roomError').textContent =
                            'This room server is incompatible. Restart the project server with npm start, then reload this page.';
                        return;
                    }
                    elements.hostBtn.disabled = elements.guestBtn.disabled = false;
                    document.getElementById('roomError').textContent =
                        roomErrorMessage(sessionStorage.getItem('admissionError') || '');
                    sessionStorage.removeItem('admissionError');
                    if (myId && myId !== msg.clientId) {
                        for (const peerId of swarmPeers.keys()) handlePeerDeparture(peerId);
                    }
                    myId = msg.clientId;
                    if (elements.myIdDisplay) elements.myIdDisplay.innerText = myId;
                    if (membership) socket.send({ type: 'JOIN_ROOM', version: 1, ...membership });
                    break;

                case 'NTP_PONG':
                    handleNtpPong(msg);
                    break;

                case 'JOINED_ROOM':
                    myRoomId = msg.roomId;
                    localDisplayName = localDisplayName || membership?.displayName || 'Guest';
                    membership = { roomId: myRoomId, displayName: localDisplayName, resumeToken: msg.resumeToken };
                    sessionStorage.setItem('roomMembership', JSON.stringify(membership));
                    authority(msg.hostId);
                    elements.roomDisplay.textContent = 'Room: ' + myRoomId + (isHost ? ' (Host)' : ' (Guest)');
                    elements.roomSetupModal.classList.add('hidden');
                    elements.copyRoomBtn.disabled = false;
                    document.getElementById('leaveRoomBtn').disabled = false;
                    break;
                case 'LEFT_ROOM':
                    forgetMembership();
                    location.replace(location.pathname);
                    break;
                case 'INVITE':
                    if (msg.roomId === myRoomId) inviteDialog.receive(msg);
                    break;
                case 'PROTOCOL_ERROR':
                    document.getElementById('roomError').textContent = roomErrorMessage(msg.code);
                    if (['UNKNOWN_ROOM', 'INVALID_RESUME', 'ROOM_FULL'].includes(msg.code) && membership) {
                        sessionStorage.setItem('admissionError', msg.code);
                        forgetMembership();
                        location.reload();
                    }
                    break;
                case 'ROOM_PEERS':
                    authority(msg.hostId);
                    if (!hostId) elements.roomDisplay.textContent = 'Room: ' + myRoomId + ' (No active host)';
                    handleRoomPeers(msg.peers, msg.hostId);
                    break;

                case 'SIGNAL':
                    handleSignal(msg.from, msg.payload);
                    break;

                case 'PEER_LEFT':
                    handlePeerDeparture(msg.peerId);
                    break;

                case 'HOST_CHANGED':
                    authority(msg.newHostId);
                    if (isHost) {
                        isHost = true;
                        if (elements.hostControls) elements.hostControls.classList.remove('hidden');
                        if (elements.roomDisplay) elements.roomDisplay.innerText = `Room: ${myRoomId} (Host - Promoted)`;
                        addChatMessage('System', 'You are now the authoritative room host.');
                    }
                    break;

                case 'ROOM_CHAT':
                    addChatMessage(msg.sender, msg.text);
                    break;
            }
        }
    });
    socket.connect();

    // --- High-Precision NTP Clock Alignment ---
    function runNtpSync() {
        if (socket.readyState === WebSocket.OPEN) {
            const t1 = performance.now();
            socket.send(JSON.stringify({ type: 'NTP_PING', t1 }));
        }
    }

    function handleNtpPong(msg) {
        const t3 = performance.now();
        const t1 = msg.t1;
        const t2 = msg.t2; // Server epoch timestamp
        const rtt = t3 - t1;
        // Offset: estimated difference between server Date.now() and client local clock
        const clientMidpointTime = Date.now();
        const offset = t2 - (clientMidpointTime - (rtt / 2));

        ntpSamples.push({ rtt, offset });
        if (ntpSamples.length > 8) ntpSamples.shift();

        // Outlier rejection: sort by RTT and take median offset
        const sorted = [...ntpSamples].sort((a, b) => a.rtt - b.rtt);
        const median = sorted[Math.floor(sorted.length / 2)];
        ntpOffset = median.offset;
        ntpRtt = Math.round(median.rtt);

        if (elements.clockOffsetDisplay) elements.clockOffsetDisplay.innerText = `${ntpOffset >= 0 ? '+' : ''}${Math.round(ntpOffset)} ms`;
        if (elements.rttDisplay) elements.rttDisplay.innerText = `${ntpRtt} ms`;
    }

    function getSynchronizedGlobalTime() {
        return Date.now() + ntpOffset;
    }

    // --- WebRTC Peer Connection Management ---
    function handleRoomPeers(peerList, hostId) {
        // Find newly joined peers and initiate connection if our ID is lower (polite peer pattern / tie-breaker)
        for (const peer of peerList) {
            if (peer.id === myId) continue;

            let peerRecord = swarmPeers.get(peer.id);
            if (!peerRecord || peerRecord.pc.signalingState === 'closed' || peerRecord.pc.connectionState === 'failed') {
                if (peerRecord) {
                    try { peerRecord.pc.close(); } catch (e) {}
                }
                // To avoid glare, tie-breaker: the peer with smaller ID initiates
                const isInitiator = myId < peer.id;
                peerRecord = createPeerConnection(peer.id, peer.role, peer.displayName, isInitiator);
            } else {
                peerRecord.role = peer.role;
                peerRecord.displayName = peer.displayName;
            }
        }

        // Clean up departed peers
        const currentPeerIds = new Set(peerList.map(p => p.id));
        for (const [existingId] of swarmPeers) {
            if (!currentPeerIds.has(existingId)) {
                handlePeerDeparture(existingId);
            }
        }

        updatePeerDiagnosticsTable();
    }

    function createPeerConnection(peerId, role, displayName, isInitiator) {
        const pc = new RTCPeerConnection(CONFIG.ICE_SERVERS);
        const peerRecord = createPeerRecord(peerId, role, displayName);
        peerRecord.pc = pc;

        swarmPeers.set(peerId, peerRecord);

        // Trickle ICE Candidates
        pc.onicecandidate = (event) => {
            if (event.candidate && socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({
                    type: 'SIGNAL', version: 1, roomId: myRoomId, target: peerId,
                    payload: { ice: event.candidate }
                }));
            }
        };

        pc.oniceconnectionstatechange = () => {
            console.log(`[ICE] ${peerId} connection state:`, pc.iceConnectionState);
            if (swarmPeers.get(peerId) !== peerRecord) return;
            if (pc.iceConnectionState === 'disconnected') {
                peerRecord.connectionType = 'Reconnecting';
                updatePeerDiagnosticsTable();
                if (!peerRecord.disconnectTimer) {
                    peerRecord.disconnectTimer = setTimeout(() => {
                        peerRecord.disconnectTimer = null;
                        if (swarmPeers.get(peerId) === peerRecord &&
                            (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed')) {
                            schedulePeerReconnect(peerId);
                        }
                    }, 4000);
                }
            } else if (pc.iceConnectionState === 'failed') {
                peerRecord.connectionType = 'Reconnecting';
                updatePeerDiagnosticsTable();
                schedulePeerReconnect(peerId);
            } else if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
                if (peerRecord.disconnectTimer) {
                    clearTimeout(peerRecord.disconnectTimer);
                    peerRecord.disconnectTimer = null;
                }
                if (peerRecord.reconnectTimer) {
                    clearTimeout(peerRecord.reconnectTimer);
                    peerRecord.reconnectTimer = null;
                }
                detectConnectionType(peerRecord);
            }
        };

        pc.onconnectionstatechange = () => {
            if (swarmPeers.get(peerId) !== peerRecord) return;
            if (pc.connectionState === 'failed') {
                peerRecord.connectionType = 'Reconnecting';
                updatePeerDiagnosticsTable();
                schedulePeerReconnect(peerId);
            }
        };

        if (isInitiator) {
            // Channel 1: High-priority, low-latency unordered channel for real-time playout sync
            const syncChannel = pc.createDataChannel('sync-stream', {
                ordered: false,
                maxRetransmits: 0 // UDP-style
            });
            setupSyncChannel(peerRecord, syncChannel);

            // Channel 2: Reliable ordered channel for file chunks & torrent metadata
            const bulkChannel = pc.createDataChannel('bulk-stream', {
                ordered: true
            });
            bulkChannel.binaryType = 'arraybuffer';
            setupBulkChannel(peerRecord, bulkChannel);

            pc.onnegotiationneeded = async () => {
                try {
                    await pc.setLocalDescription(await pc.createOffer());
                    if (socket.readyState === WebSocket.OPEN && swarmPeers.get(peerId) === peerRecord) {
                        socket.send(JSON.stringify({ type: 'SIGNAL', version: 1, roomId: myRoomId, target: peerId, payload: { offer: pc.localDescription } }));
                    }
                } catch (error) {
                    if (pc.signalingState !== 'closed') console.error('[Offer Error]', error);
                }
            };
        } else {
            pc.ondatachannel = (event) => {
                const channel = event.channel;
                if (channel.label === 'sync-stream') {
                    setupSyncChannel(peerRecord, channel);
                } else if (channel.label === 'bulk-stream') {
                    channel.binaryType = 'arraybuffer';
                    setupBulkChannel(peerRecord, channel);
                }
            };
        }

        return peerRecord;
    }

    function schedulePeerReconnect(peerId) {
        const peerRecord = swarmPeers.get(peerId);
        if (!peerRecord || peerRecord.reconnectTimer) return;
        peerRecord.reconnectTimer = setTimeout(() => {
            peerRecord.reconnectTimer = null;
            const current = swarmPeers.get(peerId);
            if (!current) return;
            const isHealthy = isPeerHealthy(current);
            if (isHealthy) return;
            rebuildPeerConnection(peerId);
        }, 2000);
    }

    function rebuildPeerConnection(peerId) {
        const oldRecord = swarmPeers.get(peerId);
        if (!oldRecord) return;
        const { role, displayName, bytesSent, bytesReceived, chunksSeeded, hasChunks } = oldRecord;

        for (const [chunkIndex] of oldRecord.inflight) {
            if (!chunkStore.has(chunkIndex)) urgentChunkRequests.add(chunkIndex);
        }
        if (oldRecord.disconnectTimer) clearTimeout(oldRecord.disconnectTimer);
        if (oldRecord.reconnectTimer) clearTimeout(oldRecord.reconnectTimer);
        try {
            if (oldRecord.syncChannel) oldRecord.syncChannel.close();
            if (oldRecord.bulkChannel) oldRecord.bulkChannel.close();
            oldRecord.pc.close();
        } catch (e) {}

        const isInitiator = myId < peerId;
        const freshRecord = createPeerConnection(peerId, role, displayName, isInitiator);
        freshRecord.bytesSent = bytesSent;
        freshRecord.bytesReceived = bytesReceived;
        freshRecord.chunksSeeded = chunksSeeded;
        freshRecord.hasChunks = hasChunks;
        freshRecord.connectionType = 'Reconnecting';
        updatePeerDiagnosticsTable();

        if (!isInitiator && socket && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: 'SIGNAL', version: 1, roomId: myRoomId, target: peerId, payload: { reconnect: true } }));
        }
    }

    async function handleSignal(fromPeerId, payload) {
        const peerRecord = swarmPeers.get(fromPeerId);
        if (!peerRecord) return;

        if (payload.reconnect) {
            if (myId < fromPeerId) {
                rebuildPeerConnection(fromPeerId);
            }
            return;
        }

        const pc = peerRecord.pc;
        if (payload.restartIce) {
            if (myId < fromPeerId && pc.signalingState !== 'closed') pc.restartIce();
            return;
        }
        if (payload.offer) {
            // Handle glare safely: if we are polite (myId > fromPeerId), rollback; otherwise ignore colliding offer
            if (pc.signalingState !== 'stable') {
                if (myId < fromPeerId) return;
                await pc.setLocalDescription({ type: 'rollback' });
            }
            await pc.setRemoteDescription(new RTCSessionDescription(payload.offer));
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            if (socket && socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({ type: 'SIGNAL', version: 1, roomId: myRoomId, target: fromPeerId, payload: { answer: pc.localDescription } }));
            }
        } else if (payload.answer) {
            if (pc.signalingState === 'have-local-offer') {
                await pc.setRemoteDescription(new RTCSessionDescription(payload.answer));
            }
        } else if (payload.ice) {
            if (!pc.remoteDescription) {
                peerRecord.pendingCandidates.push(payload.ice);
                return;
            }
            try {
                await pc.addIceCandidate(new RTCIceCandidate(payload.ice));
            } catch (e) {
                console.warn('[ICE Candidate Add Warning]', e);
            }
        }
        if (pc.remoteDescription) {
            for (const candidate of peerRecord.pendingCandidates.splice(0)) {
                try {
                    await pc.addIceCandidate(candidate);
                } catch (e) {
                    console.warn('[Queued ICE Candidate Warning]', e);
                }
            }
        }
    }

    function handlePeerDeparture(peerId) {
        const peerRecord = swarmPeers.get(peerId);
        if (!peerRecord) return;

        // Reassign any pending inflight chunks requested from this departed peer
        for (const [chunkIndex] of peerRecord.inflight) {
            if (!chunkStore.has(chunkIndex)) {
                urgentChunkRequests.add(chunkIndex);
            }
        }

        try {
            if (peerRecord.syncChannel) peerRecord.syncChannel.close();
            if (peerRecord.bulkChannel) peerRecord.bulkChannel.close();
            peerRecord.pc.close();
        } catch (e) {}

        swarmPeers.delete(peerId);
        updatePeerDiagnosticsTable();
        triggerSwarmScheduler();
    }

    // Inspect WebRTC Stats to determine Direct (Host/Server Reflexive) vs Relayed (TURN)
    async function detectConnectionType(peerRecord) {
        try {
            const stats = await peerRecord.pc.getStats();
            let selectedCandidatePairId = null;
            stats.forEach(report => {
                if (report.type === 'transport' && report.selectedCandidatePairId) {
                    selectedCandidatePairId = report.selectedCandidatePairId;
                }
            });

            if (selectedCandidatePairId) {
                const pair = stats.get(selectedCandidatePairId);
                if (pair && pair.remoteCandidateId) {
                    const remoteCandidate = stats.get(pair.remoteCandidateId);
                    if (remoteCandidate) {
                        peerRecord.connectionType = remoteCandidate.candidateType === 'relay'
                            ? 'TURN Relay'
                            : `Direct P2P (${remoteCandidate.candidateType})`;
                    }
                }
            } else {
                // Fallback scan
                stats.forEach(report => {
                    if (report.type === 'candidate-pair' && report.state === 'succeeded') {
                        const remoteCandidate = stats.get(report.remoteCandidateId);
                        if (remoteCandidate) {
                            peerRecord.connectionType = remoteCandidate.candidateType === 'relay'
                                ? 'TURN Relay'
                                : `Direct P2P (${remoteCandidate.candidateType})`;
                        }
                    }
                });
            }
        } catch (e) {
            peerRecord.connectionType = 'Direct P2P';
        }
        updatePeerDiagnosticsTable();
    }

    // --- Channel 1: High-Frequency Playout Sync Channel ---
    function setupSyncChannel(peerRecord, channel) {
        peerRecord.syncChannel = channel;

        channel.onopen = () => {
            console.log(`[SyncChannel] Opened with ${peerRecord.peerId}`);
            updatePeerDiagnosticsTable();
        };

        channel.onmessage = (event) => {
            try {
                const msg = JSON.parse(event.data);
                if (msg.type === 'SYNC_BEACON' && peerRecord.peerId === hostId) {
                    handleSyncBeacon(msg);
                } else if (msg.type === 'PLAY_CONTROL' && peerRecord.peerId === hostId) {
                    handlePlayControl(msg);
                } else if (msg.type === 'PEER_TELEMETRY') {
                    peerRecord.lastSkew = msg.skew;
                }
            } catch (e) {}
        };
    }

    // --- Channel 2: Bulk Torrent & Chunk Channel with Backpressure ---
    function setupBulkChannel(peerRecord, channel) {
        peerRecord.bulkChannel = channel;
        channel.bufferedAmountLowThreshold = CONFIG.BACKPRESSURE_LOW_WATERMARK;

        channel.onopen = () => {
            console.log(`[BulkChannel] Opened with ${peerRecord.peerId}`);
            // Send our available chunk bitmap to new peer
            sendHaveChunksToPeer(peerRecord);
            if (fileMetadata) {
                sendBulkMessage(peerRecord, { type: 'METADATA', metadata: fileMetadata });
            }
            triggerSwarmScheduler();
            updatePeerDiagnosticsTable();
        };

        channel.onbufferedamountlow = () => {
            peerRecord.isBackpressured = false;
            drainSendQueue(peerRecord);
        };

        channel.onmessage = async (event) => {
            if (typeof event.data === 'string') {
                const msg = JSON.parse(event.data);
                if (msg.type === 'METADATA') {
                    handleFileMetadata(msg.metadata);
                } else if (msg.type === 'HAVE_CHUNKS') {
                    peerRecord.hasChunks = new Set(msg.chunks);
                    updatePeerDiagnosticsTable();
                    scheduleCanvasRender();
                    scheduleSwarmTick();
                } else if (msg.type === 'HAVE_PIECE') {
                    peerRecord.hasChunks.add(msg.index);
                    updatePeerDiagnosticsTable();
                    scheduleCanvasRender();
                    scheduleSwarmTick();
                } else if (msg.type === 'REQUEST_CHUNK') {
                    serveChunkRequest(peerRecord, msg.index);
                } else if (msg.type === 'CHUNK_HEADER') {
                    peerRecord.expectedChunkIndex = msg.index;
                    peerRecord.expectedChecksum = msg.checksum;
                }
            } else {
                // Binary ArrayBuffer (Chunk payload)
                const chunkIndex = peerRecord.expectedChunkIndex;
                const checksum = peerRecord.expectedChecksum;
                peerRecord.expectedChunkIndex = undefined;
                peerRecord.expectedChecksum = undefined;

                if (chunkIndex !== undefined) {
                    peerRecord.inflight.delete(chunkIndex);
                    peerRecord.bytesReceived += event.data.byteLength;

                    // Verify chunk integrity
                    const receivedChecksum = computeAdler32(event.data);
                    if (checksum !== undefined && checksum !== receivedChecksum) {
                        console.warn(`[Integrity Warning] Chunk #${chunkIndex} checksum mismatch! Re-requesting.`);
                        urgentChunkRequests.add(chunkIndex);
                        triggerSwarmScheduler();
                        return;
                    }

                    // Store verified chunk
                    if (!chunkStore.has(chunkIndex)) {
                        chunkStore.add(chunkIndex, event.data);
                        retries.delete(chunkIndex);
                        for (const source of swarmPeers.values()) source.inflight.delete(chunkIndex);
                        urgentChunkRequests.delete(chunkIndex);

                        // GUEST SEEDING: Announce piece to ALL connected peers immediately
                        broadcastPieceToSwarm(chunkIndex);

                        updateDownloadProgressUI();
                        scheduleCanvasRender();
                        scheduleSwarmTick();
                    }
                }
            }
        };

        channel.onclose = () => {
            if (swarmPeers.get(peerRecord.peerId) !== peerRecord) return;
            // Do not delete the peer from swarmPeers here; keep them visible while reconnecting.
            // Actual room departures are handled by PEER_LEFT / ROOM_PEERS.
            for (const [chunkIndex] of peerRecord.inflight) {
                if (!chunkStore.has(chunkIndex)) {
                    urgentChunkRequests.add(chunkIndex);
                }
            }
            peerRecord.inflight.clear();
            peerRecord.sendQueue.length = 0;
            peerRecord.queuedPieces.clear();
            peerRecord.isBackpressured = false;
            peerRecord.connectionType = 'Reconnecting';
            updatePeerDiagnosticsTable();
            scheduleSwarmTick();
            schedulePeerReconnect(peerRecord.peerId);
        };
    }

    // Queue-based send with backpressure management
    function sendBulkMessage(peerRecord, messageObj) {
        if (!peerRecord.bulkChannel || peerRecord.bulkChannel.readyState !== 'open') return;

        const data = typeof messageObj === 'string' ? messageObj : JSON.stringify(messageObj);
        peerRecord.sendQueue.push({ type: 'text', data });
        drainSendQueue(peerRecord);
    }

    function sendBulkBuffer(peerRecord, chunkIndex, arrayBuffer) {
        if (!peerRecord.bulkChannel || peerRecord.bulkChannel.readyState !== 'open') return;

        if (peerRecord.queuedPieces.has(chunkIndex)) return;
        peerRecord.queuedPieces.add(chunkIndex);
        const checksum = computeAdler32(arrayBuffer);
        const header = JSON.stringify({ type: 'CHUNK_HEADER', index: chunkIndex, checksum });
        peerRecord.sendQueue.push({ type: 'text', data: header });
        peerRecord.sendQueue.push({ type: 'buffer', data: arrayBuffer, chunkIndex });
        drainSendQueue(peerRecord);
    }

    function drainSendQueue(peerRecord) {
        const channel = peerRecord.bulkChannel;
        if (!channel || channel.readyState !== 'open') return;

        while (peerRecord.sendQueue.length > 0) {
            if (channel.bufferedAmount >= CONFIG.BACKPRESSURE_HIGH_WATERMARK) {
                peerRecord.isBackpressured = true;
                break; // Pause sending; will resume on bufferedamountlow event
            }

            const item = peerRecord.sendQueue[0];
            try {
                channel.send(item.data);
                peerRecord.sendQueue.shift();
                if (item.type === 'buffer') {
                    peerRecord.queuedPieces.delete(item.chunkIndex);
                    peerRecord.bytesSent += item.data.byteLength;
                    peerRecord.chunksSeeded++;
                    updatePeerDiagnosticsTable();
                }
            } catch (err) {
                if (err.name === 'OperationError') {
                    if (!peerRecord.sendRetry) peerRecord.sendRetry = setTimeout(() => {
                        peerRecord.sendRetry = null;
                        drainSendQueue(peerRecord);
                    }, 100);
                } else console.error('[Send Error]', err);
                break;
            }
        }
    }

    async function serveChunkRequest(peerRecord, chunkIndex) {
        if (!chunkStore.has(chunkIndex)) return;
        let chunk = chunkStore.get(chunkIndex);
        if (!chunk && hostFile) {
            const start = chunkIndex * CONFIG.CHUNK_SIZE;
            const end = Math.min(hostFile.size, start + CONFIG.CHUNK_SIZE);
            chunk = await hostFile.slice(start, end).arrayBuffer();
        }
        if (chunk) {
            sendBulkBuffer(peerRecord, chunkIndex, chunk);
        }
    }

    function sendHaveChunksToPeer(peerRecord) {
        sendBulkMessage(peerRecord, {
            type: 'HAVE_CHUNKS',
            chunks: chunkStore.indices()
        });
    }

    function broadcastPieceToSwarm(chunkIndex) {
        const msg = JSON.stringify({ type: 'HAVE_PIECE', index: chunkIndex });
        for (const [, peer] of swarmPeers) {
            if (peer.bulkChannel && peer.bulkChannel.readyState === 'open') {
                sendBulkMessage(peer, msg);
            }
        }
    }

    // --- BitTorrent Swarm Scheduler (Urgent Deadline + Rarest-First) ---
    const retries = new Map();
    let swarmTickScheduled = false;
    function scheduleSwarmTick() {
        if (swarmTickScheduled) return;
        swarmTickScheduled = true;
        setTimeout(() => {
            swarmTickScheduled = false;
            triggerSwarmScheduler();
        }, 16);
    }

    setInterval(triggerSwarmScheduler, CONFIG.REQUEST_TIMEOUT_MS);
    function triggerSwarmScheduler() {
        if (!totalChunksExpected || chunkStore.size >= totalChunksExpected) return;

        const now = performance.now();

        // 1. Timeout Check: Check for stale inflight requests and re-queue them
        for (const [, peer] of swarmPeers) {
            for (const [chunkIdx, reqTime] of peer.inflight) {
                if (now >= reqTime) {
                    const delay = retries.get(chunkIdx)?.delay || CONFIG.REQUEST_TIMEOUT_MS;
                    retries.set(chunkIdx, { peer, delay: Math.min(delay * 2, 8000) });
                    peer.inflight.delete(chunkIdx);
                    if (!chunkStore.has(chunkIdx)) {
                        urgentChunkRequests.add(chunkIdx);
                    }
                }
            }
        }

        // Fast exit if no peer has available inflight capacity
        let hasCapacity = false;
        for (const [, peer] of swarmPeers) {
            if (peer.bulkChannel && peer.bulkChannel.readyState === 'open' && peer.inflight.size < CONFIG.MAX_INFLIGHT_PER_PEER) {
                hasCapacity = true;
                break;
            }
        }
        if (!hasCapacity) return;

        // 2. Compute Chunk Rarity across the swarm for missing chunks
        let missingChunks = [];
        const rarityMap = new Map(); // chunkIndex -> count of peers possessing it

        for (let i = 0; i < totalChunksExpected; i++) {
            if (!chunkStore.has(i)) {
                let peerCount = 0;
                for (const [, peer] of swarmPeers) {
                    if (peer.hasChunks.has(i)) peerCount++;
                }
                if (peerCount > 0) {
                    missingChunks.push(i);
                    rarityMap.set(i, peerCount);
                }
            } else {
                urgentChunkRequests.delete(i);
            }
        }

        // Sort strategy:
        // A) Urgent chunks (near current playback / Range header) in strict ascending byte order
        // B) Rarest-First chunks (lowest peerCount > 0) with random tie-breaker so guests diversify & seed to each other
        missingChunks = chunkScheduler.rankMissingChunks(
            missingChunks,
            urgentChunkRequests,
            rarityMap
        );

        // 3. Dispatch requests to capable peers within bounded concurrency
        for (const [, peer] of swarmPeers) {
            if (!peer.bulkChannel || peer.bulkChannel.readyState !== 'open') continue;

            while (peer.inflight.size < CONFIG.MAX_INFLIGHT_PER_PEER) {
                let targetChunk = -1;

                for (const chunkIdx of missingChunks) {
                    if (retries.get(chunkIdx)?.peer === peer && [...swarmPeers.values()].some(other =>
                        other !== peer && other.bulkChannel?.readyState === 'open' && other.hasChunks.has(chunkIdx))) continue;
                    // Check if already requested anywhere in flight
                    let isAlreadyInflight = false;
                    for (const [, p] of swarmPeers) {
                        if (p.inflight.has(chunkIdx)) {
                            isAlreadyInflight = true;
                            break;
                        }
                    }

                    if (!isAlreadyInflight && peer.hasChunks.has(chunkIdx)) {
                        targetChunk = chunkIdx;
                        break;
                    }
                }

                if (targetChunk === -1) break;

                peer.inflight.set(targetChunk, now + (retries.get(targetChunk)?.delay || CONFIG.REQUEST_TIMEOUT_MS));
                try {
                    peer.bulkChannel.send(JSON.stringify({ type: 'REQUEST_CHUNK', index: targetChunk }));
                } catch (err) {
                    peer.inflight.delete(targetChunk);
                    break;
                }
            }
        }
    }

    // --- File Metadata & Loading ---
    async function handleFileMetadata(meta) {
        if (fileMetadata) return; // Already initialized

        fileMetadata = meta;
        totalChunksExpected = meta.totalChunks;

        await sendToSW({
            type: 'INIT',
            totalChunks: totalChunksExpected,
            mimeType: meta.type,
            totalSize: meta.size
        });

        if (!navigator.serviceWorker.controller) {
            await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
        }
        elements.videoElement.src = '/stream?' + new URLSearchParams({size: meta.size, type: meta.type || 'video/mp4'});
        elements.videoElement.load();

        if (elements.fileInfoText) {
            elements.fileInfoText.innerText = `File: ${meta.name} (${(meta.size / (1024 * 1024)).toFixed(2)} MB, ${totalChunksExpected} chunks)`;
        }
        if (elements.loaderText) {
            elements.loaderText.innerText = `Swarm file ready: ${meta.name}. Streaming...`;
        }

        renderChunkAvailabilityCanvas();
        triggerSwarmScheduler();
    }

    // Host file picker handler (lazy on-demand slicing; avoids loading entire 200MB+ file into RAM)
    if (elements.videoFilePicker) {
        elements.videoFilePicker.onchange = async (e) => {
            const file = e.target.files[0];
            if (!file || !isHost || !socket.send({ type: 'MEDIA_ACTIVE', version: 1, roomId: myRoomId })) return;

            hostFile = file;
            chunkStore.clear();
            urgentChunkRequests.clear();

            const totalChunks = Math.ceil(file.size / CONFIG.CHUNK_SIZE);

            fileMetadata = {
                name: file.name,
                size: file.size,
                totalChunks,
                type: file.type || 'video/mp4'
            };
            totalChunksExpected = totalChunks;

            await sendToSW({
                type: 'INIT',
                totalChunks,
                mimeType: fileMetadata.type,
                totalSize: fileMetadata.size
            });

            for (let i = 0; i < totalChunks; i++) {
                chunkStore.addOwned(i);
            }

            if (elements.videoElement.src.startsWith('blob:')) URL.revokeObjectURL(elements.videoElement.src);
            elements.videoElement.src = URL.createObjectURL(file);
            elements.videoElement.load();

            if (elements.videoLoader) {
                elements.videoLoader.style.opacity = '0';
                setTimeout(() => { elements.videoLoader.style.display = 'none'; }, 400);
            }

            if (elements.fileInfoText) {
                elements.fileInfoText.innerText = `Loaded: ${file.name} (${(fileMetadata.size / (1024 * 1024)).toFixed(2)} MB, ${totalChunks} chunks)`;
            }

            // Broadcast metadata & bitset to all swarm peers
            for (const [, peer] of swarmPeers) {
                if (peer.bulkChannel && peer.bulkChannel.readyState === 'open') {
                    sendBulkMessage(peer, { type: 'METADATA', metadata: fileMetadata });
                    sendHaveChunksToPeer(peer);
                }
            }

            renderChunkAvailabilityCanvas();
            updateDownloadProgressUI();
            addChatMessage('Host', `Shared video: ${file.name}`);
        };
    }

    // --- Host Authoritative Playout Beacon ---
    setInterval(() => {
        if (!isHost || !elements.videoElement) return;

        const beacon = {
            type: 'SYNC_BEACON',
            hostTime: elements.videoElement.currentTime,
            globalTimestamp: getSynchronizedGlobalTime(),
            playbackRate: elements.videoElement.playbackRate,
            state: elements.videoElement.paused ? 'paused' : 'playing'
        };

        const packet = JSON.stringify(beacon);
        for (const [, peer] of swarmPeers) {
            if (peer.syncChannel && peer.syncChannel.readyState === 'open') {
                peer.syncChannel.send(packet);
            }
        }
    }, CONFIG.SYNC_BEACON_INTERVAL_MS);

    // Host explicit play / pause / seek broadcast
    function broadcastHostPlayControl(action) {
        if (!isHost) return;
        const msg = JSON.stringify({
            type: 'PLAY_CONTROL',
            action,
            currentTime: elements.videoElement.currentTime,
            globalTimestamp: getSynchronizedGlobalTime()
        });

        for (const [, peer] of swarmPeers) {
            if (peer.syncChannel && peer.syncChannel.readyState === 'open') {
                peer.syncChannel.send(msg);
            }
        }
    }

    const hostPlayback = document.getElementById('hostPlayback');
    function updateHostPlayback() {
        hostPlayback.disabled = !elements.videoElement.currentSrc || elements.videoElement.readyState < 1;
        hostPlayback.textContent = elements.videoElement.paused || elements.videoElement.ended ? '▶ Play' : '⏸ Pause';
    }
    hostPlayback.onclick = () => {
        if (elements.videoElement.paused) elements.videoElement.play().catch(error => addChatMessage('Player', error.message));
        else elements.videoElement.pause();
    };
    for (const event of ['loadedmetadata', 'emptied', 'play', 'pause', 'ended']) {
        elements.videoElement.addEventListener(event, updateHostPlayback);
    }
    elements.videoElement.addEventListener('canplay', () => {
        if (elements.videoLoader) elements.videoLoader.style.display = 'none';
    });
    elements.videoElement.onplay = () => { if (isHost) broadcastHostPlayControl('play'); };
    elements.videoElement.onpause = () => { if (isHost) broadcastHostPlayControl('pause'); };
    elements.videoElement.onseeked = () => { if (isHost) broadcastHostPlayControl('seek'); };

    const enablePlayback = document.getElementById('enablePlayback');
    function playAsGuest() {
        elements.videoElement.play().catch(error => {
            if (error.name === 'NotAllowedError') enablePlayback.classList.remove('hidden');
        });
    }
    enablePlayback.onclick = playAsGuest;
    elements.videoElement.addEventListener('playing', () => enablePlayback.classList.add('hidden'));

    function handlePlayControl(msg) {
        if (isHost || elements.videoElement.readyState < 1) return; // Beacons replay the host state once ready.

        if (msg.action === 'play') {
            if (elements.videoElement.readyState >= 3) elements.videoElement.currentTime = msg.currentTime;
            playAsGuest();
        } else if (msg.action === 'pause') {
            elements.videoElement.currentTime = msg.currentTime;
            elements.videoElement.pause();
        } else if (msg.action === 'seek') {
            elements.videoElement.currentTime = msg.currentTime;
        }
    }

    let lastHardSeekAt = 0;

    function areChunksReadyAroundTime(targetTime, count = 8) {
        const duration = elements.videoElement.duration;
        if (!duration || !totalChunksExpected || !Number.isFinite(duration)) return false;
        const ratio = Math.min(1, Math.max(0, targetTime / duration));
        const startIdx = Math.floor(ratio * totalChunksExpected);
        const endIdx = Math.min(totalChunksExpected - 1, startIdx + count);
        for (let i = startIdx; i <= endIdx; i++) {
            if (!chunkStore.has(i)) return false;
        }
        return true;
    }

    function prioritizeChunksAroundTime(targetTime) {
        const duration = elements.videoElement.duration;
        if (!duration || !totalChunksExpected || !Number.isFinite(duration)) return;
        const ratio = Math.min(1, Math.max(0, targetTime / duration));
        const startIdx = Math.floor(ratio * totalChunksExpected);
        const endIdx = Math.min(totalChunksExpected - 1, startIdx + CONFIG.PREFETCH_LOOKAHEAD_CHUNKS);
        let added = false;
        for (let i = startIdx; i <= endIdx; i++) {
            if (!chunkStore.has(i) && !urgentChunkRequests.has(i)) {
                urgentChunkRequests.add(i);
                added = true;
            }
        }
        if (added) scheduleSwarmTick();
    }

    // --- Predictive Rate-Stretching Controller (Adaptive Media Playout) ---
    function handleSyncBeacon(beacon) {
        if (isHost) return; // Follower-only logic

        const nowGlobal = getSynchronizedGlobalTime();
        // Project where the host video should be right now
        const projectedHostTime = projectHostTime(
            beacon,
            nowGlobal,
            ntpSamples.length
        );

        // Skew = Local Current Time - Host Target Time
        // Positive: local is running ahead of host
        // Negative: local is lagging behind host
        const skewSec = elements.videoElement.currentTime - projectedHostTime;
        const absSkewSec = Math.abs(skewSec);
        lastSkewMs = Math.round(skewSec * 1000);

        // Match state first (pause / play)
        if (beacon.state === 'paused' && !elements.videoElement.paused) {
            elements.videoElement.pause();
            elements.videoElement.currentTime = projectedHostTime;
            updateTelemetryUI();
            return;
        } else if (beacon.state === 'playing' && elements.videoElement.paused) {
            if (elements.videoElement.readyState >= 3 && enablePlayback.classList.contains('hidden')) playAsGuest();
            syncStateStatus = elements.videoElement.readyState < 3 ? 'Buffering' : 'Starting';
            updateTelemetryUI();
            return;
        }

        if (!canApplyMediaState(elements.videoElement.readyState, elements.videoElement.seeking)) {
            currentPlayoutRate = 1.0;
            elements.videoElement.playbackRate = 1.0;
            syncStateStatus = 'Buffering';
            updateTelemetryUI();
            return;
        }

        // 1. Zone A: Large Drift or Major Seek (> HARD_SEEK_THRESHOLD_S)
        // Wait until chunks around target position are in chunkStore before seeking, so we don't seek into unbuffered void.
        if (absSkewSec > CONFIG.HARD_SEEK_THRESHOLD_S) {
            if (areChunksReadyAroundTime(projectedHostTime, 8) && (Date.now() - lastHardSeekAt > 3000)) {
                elements.videoElement.currentTime = projectedHostTime;
                elements.videoElement.playbackRate = 1.0;
                currentPlayoutRate = 1.0;
                lastHardSeekAt = Date.now();
                hardSeekCount++;
                syncStateStatus = 'Hard Seek Reset';
            } else {
                prioritizeChunksAroundTime(projectedHostTime);
                const correction = syncController.evaluate(skewSec);
                currentPlayoutRate = parseFloat(correction.playbackRate.toFixed(3));
                elements.videoElement.playbackRate = currentPlayoutRate;
                syncStateStatus = skewSec < 0
                    ? `Catching Up (+${(CONFIG.MAX_RATE_DEVIATION * 100).toFixed(0)}%)`
                    : `Slowing Down (-${(CONFIG.MAX_RATE_DEVIATION * 100).toFixed(0)}%)`;
            }
        }
        // 2. Zone B: Deadband / Near Perfect Sync (<= 30 ms) -> Natural 1.0x Rate
        else if (absSkewSec <= CONFIG.DEADBAND_THRESHOLD_S) {
            const correction = syncController.evaluate(skewSec);
            elements.videoElement.playbackRate = correction.playbackRate;
            currentPlayoutRate = correction.playbackRate;
            syncStateStatus = correction.status;
        }
        // 3. Zone C: Smooth Proportional Playout Rate Stretching (30 ms to HARD_SEEK_THRESHOLD_S)
        else {
            const correction = syncController.evaluate(skewSec);
            const adjustment = Math.abs(correction.playbackRate - 1.0);
            currentPlayoutRate = parseFloat(correction.playbackRate.toFixed(3));
            syncStateStatus = skewSec < 0
                ? `Stretching (+${(adjustment * 100).toFixed(1)}%)`
                : `Compressing (-${(adjustment * 100).toFixed(1)}%)`;

            elements.videoElement.playbackRate = currentPlayoutRate;
        }

        // Send telemetry back to host/peers
        recordTelemetry(lastSkewMs, currentPlayoutRate, syncStateStatus);
        updateTelemetryUI();
    }

    // --- Telemetry Logging & Research CSV Export ---
    function recordTelemetry(skewMs, rate, status) {
        telemetryStore.add({
            timestamp: Date.now(),
            globalTime: getSynchronizedGlobalTime(),
            videoTime: elements.videoElement ? elements.videoElement.currentTime.toFixed(3) : 0,
            skewMs,
            playbackRate: rate,
            syncStatus: status,
            hardSeeks: hardSeekCount,
            chunksOwned: chunkStore.size,
            totalChunks: totalChunksExpected,
            peersCount: swarmPeers.size,
            rttMs: ntpRtt,
            offsetMs: Math.round(ntpOffset)
        });
    }

    function exportCsvMetrics() {
        if (telemetryStore.entries.length === 0) {
            alert('No telemetry data collected yet. Start a session to record metrics.');
            return;
        }

        const blob = new Blob([telemetryStore.toCsv()], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `p2p_sync_telemetry_${Date.now()}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    }

    if (elements.exportCsvBtn) elements.exportCsvBtn.onclick = exportCsvMetrics;

    // Simulate intentional drift for live demonstration & testing
    if (elements.injectDriftBtn) {
        elements.injectDriftBtn.onclick = () => {
            if (elements.videoElement) {
                // Add artificial 400ms offset
                elements.videoElement.currentTime += 0.450;
                addChatMessage('Test', 'Injected artificial +450ms drift to test adaptive playout controller.');
            }
        };
    }

    // --- UI Update Helpers ---
    function updateDownloadProgressUI() {
        if (!totalChunksExpected) return;
        const percent = Math.round((chunkStore.size / totalChunksExpected) * 100);
        if (elements.swarmStatsText) {
            elements.swarmStatsText.innerText = `Downloaded: ${chunkStore.size}/${totalChunksExpected} chunks (${percent}%) | Seeding active`;
        }


    }

    function updateTelemetryUI() {
        if (elements.telemetrySkew) {
            elements.telemetrySkew.innerText = `${lastSkewMs >= 0 ? '+' : ''}${lastSkewMs} ms`;
            elements.telemetrySkew.style.color = Math.abs(lastSkewMs) <= 30 ? '#4ade80' : (Math.abs(lastSkewMs) <= 500 ? '#facc15' : '#f87171');
        }
        if (elements.telemetryRate) elements.telemetryRate.innerText = `${currentPlayoutRate.toFixed(2)}x`;
        if (elements.telemetryState) elements.telemetryState.innerText = syncStateStatus;
        if (elements.telemetrySeeks) elements.telemetrySeeks.innerText = hardSeekCount;
    }

    let peerTableTimer = null;
    function updatePeerDiagnosticsTable() {
        if (!elements.peerTableBody) return;
        if (peerTableTimer) return;
        peerTableTimer = setTimeout(() => {
            peerTableTimer = null;
            renderPeerDiagnosticsTableNow();
        }, 150);
    }

    function renderPeerDiagnosticsTableNow() {
        if (!elements.peerTableBody) return;
        elements.peerTableBody.innerHTML = '';

        for (const [, peer] of swarmPeers) {
            const tr = document.createElement('tr');
            const sentMb = formatBytes(peer.bytesSent);
            const recvMb = formatBytes(peer.bytesReceived);
            const chunksHeld = peer.hasChunks.size;

            tr.innerHTML = `
                <td style="font-family: monospace;">${escapeHtml(peer.displayName)} (${peer.role})</td>
                <td><span class="badge ${peer.connectionType.includes('Direct') ? 'badge-direct' : 'badge-relay'}">${peer.connectionType}</span></td>
                <td>${chunksHeld}/${totalChunksExpected || '?'}</td>
                <td>${sentMb} / ${recvMb}</td>
                <td>${peer.chunksSeeded}</td>
                <td>${peer.syncChannel && peer.syncChannel.readyState === 'open' ? '🟢 Active' : '🟡 Connecting'}</td>
                <td>${peer.bulkChannel?.readyState || 'connecting'}</td>
            `;
            elements.peerTableBody.appendChild(tr);
        }
    }

    let canvasRenderTimer = null;
    function scheduleCanvasRender() {
        if (canvasRenderTimer) return;
        canvasRenderTimer = setTimeout(() => {
            canvasRenderTimer = null;
            renderChunkAvailabilityCanvas();
        }, 250);
    }

    // Canvas visualizer for chunk availability matrix
    function renderChunkAvailabilityCanvas() {
        const canvas = elements.chunkCanvas;
        if (!canvas || !totalChunksExpected) return;

        const ctx = canvas.getContext('2d');
        const width = canvas.width;
        const height = canvas.height;
        ctx.clearRect(0, 0, width, height);

        const step = Math.max(1, Math.ceil(totalChunksExpected / width));
        const blockWidth = width / Math.ceil(totalChunksExpected / step);

        for (let i = 0, col = 0; i < totalChunksExpected; i += step, col++) {
            const x = col * blockWidth;
            if (chunkStore.has(i)) {
                ctx.fillStyle = '#10b981'; // Green: I have and am seeding this chunk
            } else {
                // Check if any peer has it
                let availableInSwarm = false;
                for (const [, p] of swarmPeers) {
                    if (p.hasChunks.has(i)) {
                        availableInSwarm = true;
                        break;
                    }
                }
                ctx.fillStyle = availableInSwarm ? '#0284c7' : '#334155'; // Blue: Available in swarm; Gray: Missing
            }
            ctx.fillRect(x, 0, Math.ceil(blockWidth), height);
        }
    }

    // --- Room Modal & Join Setup ---
    function joinRoom(role) {
        const roomId = elements.roomIdInput.value.trim() || undefined;
        localDisplayName = elements.displayNameInput.value.trim() || (role === 'host' ? 'Host' : 'Guest');

        if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({
                type: role === 'host' ? 'CREATE_ROOM' : 'JOIN_ROOM',
                version: 1, roomId,
                inviteToken: role === 'guest' ? new URLSearchParams(location.hash.slice(1)).get('invite') || undefined : undefined,
                displayName: localDisplayName
            }));
        } else {
            alert('Connecting to signaling server... Please retry in a moment.');
        }
    }

    if (elements.hostBtn) elements.hostBtn.onclick = () => joinRoom('host');
    if (elements.guestBtn) elements.guestBtn.onclick = () => joinRoom('guest');

    elements.copyRoomBtn.onclick = () => {
        inviteDialog.open();
        if (!socket.send({ type: 'GET_INVITE', version: 1, roomId: myRoomId })) inviteDialog.disconnected();
    };
    document.getElementById('leaveRoomBtn').onclick = () => {
        leavingRoom = true;
        forgetMembership();
        authority(null);
        if (!socket.send({ type: 'LEAVE_ROOM', version: 1, roomId: myRoomId })) location.replace(location.pathname);
    };

    // Check URL search params for auto-room fill
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.has('room') && elements.roomIdInput) {
        elements.roomIdInput.value = urlParams.get('room');
    }

    // --- Chat & Telemetry Messaging ---
    function addChatMessage(sender, text) {
        if (!elements.chatMessages) return;
        const p = document.createElement('p');
        p.className = 'chat-entry';
        p.innerHTML = `<strong>${escapeHtml(sender)}:</strong> ${escapeHtml(text)}`;
        elements.chatMessages.appendChild(p);
        elements.chatMessages.scrollTop = elements.chatMessages.scrollHeight;
    }

    function sendChat() {
        if (!elements.chatInput) return;
        const text = elements.chatInput.value.trim();
        if (!text) return;

        if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({
                type: 'ROOM_CHAT',
                version: 1, roomId: myRoomId,
                text
            }));
            elements.chatInput.value = '';
        }
    }

    if (elements.sendChatBtn) elements.sendChatBtn.onclick = sendChat;
    if (elements.chatInput) {
        elements.chatInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') sendChat();
        });
    }

})();
