/**
 * Decentralized P2P Watch Party Platform
 * Features:
 * - WebSocket Room Signaling & Multi-Guest Room Partitioning
 * - NTP-style Clock Synchronization & Outlier-Filtered Offset Estimation
 * - WebRTC channels for unreliable beacons, reliable control and reliable bulk transfer
 * - BitTorrent-Style Swarm Distribution with Guest-to-Guest Seeding & Rarest-First / Deadline-Aware Scheduling
 * - Predictive Rate-Stretching Controller (Adaptive Media Playout: ±8% smooth drift correction without audio pop)
 * - Live WebRTC ICE Diagnostics (Direct P2P vs TURN Relay detection)
 * - Research Benchmark Telemetry Logging & CSV Export
 */

import { CHUNK_SIZE, HostReader, hashOrder, sha256, PAGE, BulkQueue, frames, lengthAt, prepareFile, receiveFrame, validMetadata } from './binary-transfer.js';
import {arrivalMs,delivered,deliveryStats,selectedRoute,shouldSwitch,spare} from './delivery.js';
import {bufferPlan,recoveryAction} from './playback-buffer.js';
import {playerStream, checkMp4, movieIndex, initializationGap} from './player-stream.js';
import { ChunkStore, HOT_PIECES } from './chunk-store.js';
import { createInviteDialog } from './room-invite.js';
import { relayOffer, connectRelay } from './media-relay.js';
import { SignalingClient } from './signaling-client.js';
import { createIceServersConfig, createPeerRecord, isPeerHealthy } from './peer-manager.js';
import { ChunkScheduler } from './chunk-scheduler.js';
import { RoomClock, SyncController, projectedPosition } from './sync-controller.js';
import { TelemetryStore } from './telemetry.js';
import { escapeHtml, formatBytes, roomErrorMessage } from './ui.js';

(() => {
    // --- Global State & Configuration ---
    const CONFIG = {
        SYNC_BEACON_INTERVAL_MS: 150, // Host broadcast interval
        NTP_INTERVAL_MS: 10000, // NTP sync refresh interval
        MAX_INFLIGHT_PER_PEER: 12,
        REQUEST_TIMEOUT_MS: 3000,
        ICE_SERVERS: createIceServersConfig()
    };

    // --- State Variables ---
    let myId = null;
    let myRoomId = null;
    let isHost = false;
    let hostId = null;
    let membership = null;
    let leavingRoom = false;
    // A blocked tab store should only disable reload recovery, never admission.
    function tabState(key, value) {
        try {
            if (value === undefined) return sessionStorage.getItem(key);
            if (value === null) sessionStorage.removeItem(key);
            else sessionStorage.setItem(key, value);
        } catch (error) {
            console.warn('Tab storage unavailable. Reload recovery is limited.', error.name);
            return null;
        }
    }
    try { membership = JSON.parse(tabState('roomMembership')); }
    catch { forgetMembership(); }
    const params = new URLSearchParams(location.search);
    if (params.has('room') && params.get('room').trim().toLowerCase() !== membership?.roomId) membership = null;
    let hostEpoch = 0;
    let hostDeparted = false;
    function authority(id, epoch = hostEpoch) {
        if (epoch < hostEpoch) return;
        const changed = hostId !== id || hostEpoch !== epoch;
        hostId = id;
        if (id) hostDeparted = false;
        hostEpoch = epoch;
        isHost = Boolean(myId && myId === id);
        elements.hostControls.classList.toggle('hidden', !isHost);
        if (changed) {
            resetTimeline();
            if (!isHost && fileMetadata && !video.paused) video.pause();
            if (!id && fileMetadata) showPlayer('Playback paused. Waiting for an authorized host.');
        }
    }
    function forgetMembership() {
        membership = null;
        tabState('roomMembership', null);
    }
    let localDisplayName = '';

    const clock = new RoomClock();
    const localEpoch = () => performance.timeOrigin + performance.now();
    const getSynchronizedGlobalTime = () => localEpoch() + clock.offset;

    // Media & Chunk State
    let hostFile = null; // Bounded host read cache for this media generation
    let fileMetadata = null; // { name, size, totalChunks, type }
    let totalChunksExpected = 0;
    const chunkStore = new ChunkStore();
    let urgentChunkRequests = new Set(); // Chunks prioritized by video player range requests

    // Peer Swarm Map: peerId -> PeerRecord
    const swarmPeers = new Map();

    // Research Evaluation & Telemetry Log
    const telemetryStore = new TelemetryStore(5000);
    const chunkScheduler = new ChunkScheduler();
    const syncController = new SyncController();
    let sequence = 0, revision = 0, lastRequest = -Infinity;
    let hardSeekCount = 0;
    let lastSkewMs = null;
    let accepted=0,rejected=0,alignmentSeeks=0;
    let lastPresented=0;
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

    const stream = playerStream(chunkStore, scheduleSwarmTick);
    const video = elements.videoElement;
    video.requestVideoFrameCallback?.(function frame(now) {
        lastPresented=now;
        if (!isHost && !video.seeking && !video.error && video.readyState>=2) {
            stream.presented();
            lastPosition=video.currentTime;
            if (recovering && !video.paused && recoveryFrame!==null && video.currentTime>recoveryFrame) {
                recovering=false;
                reloads=0;
                showPlayer('Playing');
            }
            recoveryFrame=video.currentTime;
        }
        video.requestVideoFrameCallback(frame);
    });
    const status = document.getElementById('playerStatus');
    const retryPlayback = document.getElementById('retryPlayback');
    const enablePlayback = document.getElementById('enablePlayback');
    let playerFailure = false;
    let startupTimer, initGap=null, recovering=false, lastPosition=0, recoveryFrame=null;
    let stalledAt=0, reloads=0, resumePosition=null;
    function markStall() {
        if (isHost || fileMetadata?.type !== 'video/mp4' || !video.hasAttribute('src') ||
            stalledAt || video.ended) return;
        stalledAt=performance.now();
    }

    function mediaFailure() {
        if (video.error?.code===3) return 'Browser decoding failed. Retry or ask the host to check the MP4.';
        if (stream.failed()!==null) return 'Network timeout at chunk '+stream.failed()+'. Retry playback.';
        if (!navigator.serviceWorker?.controller) return 'Playback worker unavailable. Reload the HTTPS page.';
        if (video.error?.code===4) return 'Browser rejected the media source. Retry or check MP4 support on this device.';
        return 'Playback data interrupted. Check peer connectivity and retry.';
    }

    function checkRecovery() {
        if (!hostId || !stalledAt || isHost || fileMetadata?.type!=='video/mp4' ||
            !enablePlayback.classList.contains('hidden') || video.error?.code===3) return;
        if (!video.error && !video.seeking && video.readyState>=3) {
            stalledAt=0;
            return;
        }
        const failed=stream.failed();
        // A live worker port can still finish the request in place.
        if (!video.error && stream.awaiting()) return;
        const action=recoveryAction({failed,has:i=>chunkStore.hasPayload(i),
            broken:!!video.error,elapsed:performance.now()-stalledAt,attempts:reloads});
        if (action==='reopen') {
            reloads++;
            retryStream();
        } else if (action==='manual') {
            showPlayer(mediaFailure(),false,true);
        } else if (failed!==null) {
            const available=[...swarmPeers.values()].some(p=>p.ready && p.hasChunks.has(failed));
            showPlayer((available?'Network timeout. ':'Peer unavailable. ')+'Waiting for verified chunk '+failed+'.',true,true);
        }
    }
    setInterval(checkRecovery,1000);

    function retryStream(newSeek=false) {
        if (!fileMetadata || isHost || !hostId) return;
        stalledAt=0;
        const failed=stream.failed();
        if (!newSeek && failed!==null && !chunkStore.hasPayload(failed)) {
            urgentChunkRequests.add(failed);
            scheduleSwarmTick();
            markStall();
            return checkRecovery();
        }
        recovering=true;
        recoveryFrame=null;
        resumePosition=newSeek ? syncController.frame.position : (video.currentTime || resumePosition || lastPosition);
        syncController.resetFilter();
        // Keep the authenticated timeline and sequence high-water mark.
        handleFileMetadata(fileMetadata);
    }
    function showPlayer(text, loading = false, recoverable = false) {
        if (hostDeparted) {
            text = fileMetadata ? 'Host left. Shared playback paused.' : 'Host left. Media metadata unavailable.';
            loading = recoverable = false;
        }
        if (recovering && text==='Playing') text='Recovering playback. Waiting for advancing frames...';
        status.textContent = elements.loaderText.textContent = text;
        elements.videoLoader.style.display = loading ? 'flex' : 'none';
        retryPlayback.classList.toggle('hidden', !recoverable);
        playerFailure = recoverable;
    }
    if (!window.isSecureContext || !navigator.serviceWorker)
        showPlayer('Progressive playback requires HTTPS or localhost. Open the secure invite.');
    function detachPlayer() {
        stream.clear();
        initGap=recoveryFrame=null;
        recovering=false;
        lastPosition=0;
        resumePosition=null;
        stalledAt = reloads = 0;
        clearTimeout(startupTimer);
        enablePlayback.classList.add('hidden');
        if (video.hasAttribute('src')) {
            const previous = video.src;
            video.removeAttribute('src');
            video.load();
            if (previous.startsWith('blob:')) URL.revokeObjectURL(previous);
        }
        showPlayer('Loading verified media...', true);
    }

    const inviteDialog = createInviteDialog(document.getElementById('shareDialog'));

    // --- WebSocket Signaling & NTP Setup (with auto-reconnect) ---
    const wsProtocol = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
    let durableState=false, progressSequence=0, lastProgress='';
    const awaitingCommit=new Map();
    function durable(message) {
        if (!roomJoined || !socket.send({...message,version:1,roomId:myRoomId})) {
            addChatMessage('System','Disconnected. '+message.type+' could not be saved.');
            return false;
        }
        if (durableState) {
            const key=String(socket.messageNumber);
            awaitingCommit.set(key,setTimeout(()=>{
                awaitingCommit.delete(key);
                addChatMessage('System','Server did not confirm '+message.type+'. Check the connection.');
            },10000));
        }
        return true;
    }
    // Keep only an unconfirmed invite join across a failed connection. Never
    // replay CREATE_ROOM, chat or playback actions on a replacement socket.
    let pendingGuest = null, admitting = false, roomJoined = false, relayEnabled = false;
    const roomError = document.getElementById('roomError');
    const retryRoom = document.getElementById('retryRoomBtn');
    const retryLobby = document.getElementById('retryLobbyBtn');

    function inviteFor(roomId) {
        const target = new URLSearchParams(location.search).get('room');
        if (!target || target.trim().toLowerCase() !== roomId?.toLowerCase()) return;
        return new URLSearchParams(location.hash.slice(1)).get('invite') || undefined;
    }

    function admit(details, creating = false) {
        admitting = true;
        elements.hostBtn.disabled = elements.guestBtn.disabled = true;
        roomError.textContent = creating ? 'Creating room...' : 'Joining room...';
        if (myRoomId) elements.roomDisplay.textContent = 'Rejoining room...';
        if (socket.send({type: creating ? 'CREATE_ROOM' : 'JOIN_ROOM', version: 1, ...details}))
            socket.expectReply();
    }

    function returnToLobby(code) {
        forgetMembership();
        tabState('admissionError', code);
        // Drop all media, chat and authority from the previous membership.
        location.reload();
    }

    let ntpIntervalId = null;
    const socket = new SignalingClient(`${wsProtocol}${window.location.host}`, {
        onOpen: () => {
            console.log('[Signaling] Connected to room signaling server.');
            clock.reset();
            runNtpSync();
            for (const delay of [200,500,1000,2000]) setTimeout(runNtpSync,delay);
            if (!ntpIntervalId) {
                ntpIntervalId = setInterval(runNtpSync, CONFIG.NTP_INTERVAL_MS);
            }
        },
        onReplaced: () => returnToLobby('SESSION_REPLACED'),
        onClose: (backoffMs) => {
            roomJoined = admitting = relayEnabled = false;
            for (const peer of swarmPeers.values()) peer.relayLink?.close();
            inviteDialog.disconnected();
            elements.copyRoomBtn.disabled = true;
            if (leavingRoom) return location.replace(location.pathname);
            elements.hostBtn.disabled = elements.guestBtn.disabled = true;
            roomError.textContent = backoffMs
                ? 'Reconnecting to the room server...'
                : 'Room server unavailable. Check your network and retry, or ask for a fresh link.';
            retryLobby.classList.toggle('hidden', !!backoffMs || !!myRoomId);
            retryRoom.classList.toggle('hidden', !!backoffMs || !myRoomId);
            authority(null);
            elements.roomDisplay.textContent = backoffMs ? 'Reconnecting to room server...' : 'Room server disconnected';
            updatePeerDiagnosticsTable();
        },
        onMessage: async (msg) => {
            switch (msg.type) {
                case 'COMMITTED':
                    clearTimeout(awaitingCommit.get(msg.messageId));
                    awaitingCommit.delete(msg.messageId);
                    break;
                case 'PEER_PROGRESS': {
                    const peer=swarmPeers.get(msg.peerId);
                    if (peer && fileMetadata?.mediaId===msg.mediaId) peer.progress=msg;
                    break;
                }
                case 'WELCOME':
                    relayEnabled = msg.mediaRelay === true && window.isSecureContext;
                    durableState=msg.durableState===1;
                    lastProgress='';
                    if (msg.protocolVersion !== 1) {
                        socket.close();
                        elements.hostBtn.disabled = elements.guestBtn.disabled = true;
                        document.getElementById('roomError').textContent =
                            'This room server is incompatible. Restart the project server with npm start, then reload this page.';
                        return;
                    }
                    retryLobby.classList.add('hidden');
                    retryRoom.classList.add('hidden');
                    if (myId && myId !== msg.clientId) {
                        for (const peerId of swarmPeers.keys()) handlePeerDeparture(peerId);
                    }
                    myId = msg.clientId;
                    if (elements.myIdDisplay) elements.myIdDisplay.innerText = myId;
                    if (membership || pendingGuest) {
                        admit(membership || pendingGuest);
                    } else {
                        socket.confirmed();
                        elements.roomDisplay.textContent = 'Room: Not Connected';
                        elements.hostBtn.disabled = elements.guestBtn.disabled = false;
                        roomError.textContent = roomErrorMessage(tabState('admissionError') || '');
                        tabState('admissionError', null);
                    }
                    break;

                case 'NTP_PONG':
                    handleNtpPong(msg);
                    break;

                case 'JOINED_ROOM':
                    socket.confirmed();
                    roomJoined = true;
                    admitting = false;
                    roomError.textContent = '';
                    myRoomId = msg.roomId;
                    localDisplayName = localDisplayName || membership?.displayName || pendingGuest?.displayName || 'Guest';
                    membership = { roomId: myRoomId, displayName: localDisplayName, resumeToken: msg.resumeToken };
                    pendingGuest = null;
                    tabState('roomMembership', JSON.stringify(membership));
                    authority(msg.hostId, msg.hostEpoch);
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
                    if (awaitingCommit.has(msg.messageId) || msg.code==='PERSISTENCE_FAILED') {
                        clearTimeout(awaitingCommit.get(msg.messageId));
                        awaitingCommit.delete(msg.messageId);
                        addChatMessage('System','State was not saved: '+msg.code);
                    }
                    if (admitting) {
                        // Only a rejected resume may fall back to an ordinary
                        // guest admission. The server still validates the invite,
                        // room capacity and expiry. Do not loop on rejection.
                        if (msg.code === 'INVALID_RESUME' && membership?.resumeToken) {
                            const {roomId, displayName} = membership;
                            const inviteToken = inviteFor(roomId);
                            if (inviteToken) {
                                forgetMembership();
                                pendingGuest = {roomId, displayName, inviteToken};
                                admit(pendingGuest);
                                break;
                            }
                        }
                        if (myRoomId) return returnToLobby(msg.code);
                        if (membership) forgetMembership();
                        pendingGuest = null;
                        admitting = false;
                        socket.confirmed();
                        elements.hostBtn.disabled = elements.guestBtn.disabled = false;
                        elements.roomDisplay.textContent = 'Room: Not Connected';
                    }
                    roomError.textContent = roomErrorMessage(msg.code);
                    break;
                case 'ROOM_PEERS':
                    authority(msg.hostId, msg.hostEpoch);
                    if (!hostId) elements.roomDisplay.textContent = 'Room: ' + myRoomId + ' (No active host)';
                    hostDeparted = !hostId;
                    handleRoomPeers(msg.peers, msg.hostId);
                    if (hostDeparted) {
                        clearTimeout(startupTimer);
                        stalledAt = 0;
                        showPlayer('Host left. Shared playback paused.');
                        updateDownloadProgressUI();
                    }
                    break;

                case 'RELAY_READY':
                    acceptRelay(msg);
                    break;

                case 'SIGNAL':
                    enqueueSignal(msg.from, msg.payload);
                    break;

                case 'PEER_LEFT':
                    handlePeerDeparture(msg.peerId);
                    break;

                case 'HOST_CHANGED':
                    authority(msg.newHostId, msg.hostEpoch);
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
    function retryConnection() {
        if (leavingRoom || socket.readyState !== WebSocket.CLOSED) return;
        retryLobby.classList.add('hidden');
        retryRoom.classList.add('hidden');
        roomError.textContent = elements.roomDisplay.textContent = 'Reconnecting to room server...';
        socket.retry();
    }
    window.addEventListener('online', retryConnection);
    retryLobby.onclick = retryRoom.onclick = retryConnection;
    socket.connect();

    // This is a diagnostic only. Never use reported counts as piece ownership.
    setInterval(()=>{
        if (!durableState || !fileMetadata || !hostId || socket.readyState!==WebSocket.OPEN) return;
        const bufferedMs=Math.min(86400000,Math.round(bufferedSeconds()*1000));
        const key=[fileMetadata.mediaId,chunkStore.size,bufferedMs].join('/');
        if (lastProgress===key) return;
        if (socket.send({type:'PEER_PROGRESS',version:1,roomId:myRoomId,mediaId:fileMetadata.mediaId,
            sequence:++progressSequence,chunks:chunkStore.size,bufferedMs})) lastProgress=key;
    },100);

    function runNtpSync() {
        if (socket.readyState === WebSocket.OPEN) socket.send(clock.ping(localEpoch()));
    }

    function handleNtpPong(msg) {
        // Legacy servers stamp the reply once. Treat processing as zero until restart.
        if (msg.t3 === undefined) msg = {...msg,t3:msg.t2};
        if (!clock.pong(msg,localEpoch())) return;
        elements.clockOffsetDisplay.textContent = Math.round(clock.offset) + ' ms';
        elements.rttDisplay.textContent = Math.round(clock.rtt) + ' ms';
    }

    // --- WebRTC Peer Connection Management ---
    function handleRoomPeers(peerList, hostId) {
        // Find newly joined peers and initiate connection if our ID is lower (polite peer pattern / tie-breaker)
        for (const peer of peerList) {
            if (peer.id === myId) continue;

            let peerRecord = swarmPeers.get(peer.id);
            // Roster refreshes must not replace a recovering link or reset
            // its retry budget. Transport failures have their own timers.
            if (!peerRecord) {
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

    // Both endpoints must independently fail to get a working WebRTC
    // connection. Keep ICE running while negotiating the optional relay.
    async function requestRelay(peer) {
        if (!roomJoined || !relayEnabled || peer.ready || peer.requestedRelay || !peer.pc) return;
        peer.requestedRelay = true;
        clearTimeout(peer.negotiationTimer);
        peer.connectionType = 'Connecting encrypted relay';
        updatePeerDiagnosticsTable();
        peer.negotiationTimer = setTimeout(() => {
            if (swarmPeers.get(peer.peerId)!==peer || peer.ready) return;
            peer.relayLink?.close();
            rebuildPeerConnection(peer.peerId);
        }, 14000);
        try {
            const offer = await relayOffer();
            if (!roomJoined || swarmPeers.get(peer.peerId)!==peer || peer.ready) return;
            peer.offer = offer;
            socket.send({type:'RELAY_REQUEST',version:1,roomId:myRoomId,target:peer.peerId,publicKey:offer.publicKey});
        } catch (error) {
            console.warn('Relay negotiation unavailable',error.name);
            if (swarmPeers.get(peer.peerId)===peer && !peer.ready) rebuildPeerConnection(peer.peerId);
        }
    }

    function acceptRelay(msg) {
        const old = swarmPeers.get(msg.peerId);
        if (!roomJoined || !relayEnabled || msg.roomId!==myRoomId || !old?.offer ||
            old.offer.publicKey!==msg.own || old.ready || old.relayLink) return;
        const id = old.peerId;
        const link = connectRelay(old.offer,msg,myId,({bulk,control,sync})=>{
            if (!roomJoined || swarmPeers.get(id)!==old || old.ready) return link.close();
            const peer = createPeerRecord(id,old.role,old.displayName);
            Object.assign(peer, {relayLink:link,route:'fallback',connectionType:'Encrypted relay (WSS)',
                bytesSent:old.bytesSent,bytesReceived:old.bytesReceived,chunksSeeded:old.chunksSeeded,
                delivery:old.delivery,rebuilds:old.rebuilds});
            swarmPeers.set(id,peer);
            clearTimeout(old.negotiationTimer);
            clearTimeout(old.disconnectTimer);
            clearTimeout(old.reconnectTimer);
            old.disposeBulk?.();
            old.pc.close();
            setupSyncChannel(peer,sync);
            setupControl(peer,control);
            setupBulkChannel(peer,bulk);
            peer.negotiationTimer = setTimeout(()=>{if (!peer.ready) link.close()},8000);
            updatePeerDiagnosticsTable();
        },()=>{
            const peer = swarmPeers.get(id);
            if (peer?.relayLink===link && !peer.ready) {
                peer.relayFailed = true;
                schedulePeerReconnect(id);
            }
        });
        old.relayLink = link;
        old.offer = null;
    }

    function createPeerConnection(peerId, role, displayName, isInitiator) {
        const pc = new RTCPeerConnection(CONFIG.ICE_SERVERS);
        const peerRecord = createPeerRecord(peerId, role, displayName);
        peerRecord.pc = pc;
        peerRecord.delivery=deliveryStats();
        peerRecord.route='unknown';

        swarmPeers.set(peerId, peerRecord);
        peerRecord.negotiationTimer = setTimeout(() => {
            if (swarmPeers.get(peerId) !== peerRecord || peerRecord.ready) return;
            if (relayEnabled) return requestRelay(peerRecord);
            peerRecord.bulkChannel?.close();
            schedulePeerReconnect(peerId);
        }, relayEnabled ? 6000 : 12000);

        // Trickle ICE Candidates
        pc.onicecandidate = (event) => {
            if (roomJoined && swarmPeers.get(peerId) === peerRecord && event.candidate && socket.readyState === WebSocket.OPEN) {
                if (event.candidate.type === 'relay') peerRecord.relaySeen = true;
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
                peerRecord.connectionType = 'Reconnecting media';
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
                if (peerRecord.ready && peerRecord.reconnectTimer) {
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
            setupControl(peerRecord, pc.createDataChannel('control-stream', {
                ordered:true, protocol:'playback-v1'
            }));

            // Channel 2: Reliable ordered channel for file chunks & torrent metadata
            const bulkChannel = pc.createDataChannel('bulk-stream', {
                ordered: true
            });
            bulkChannel.binaryType = 'arraybuffer';
            setupBulkChannel(peerRecord, bulkChannel);

            pc.onnegotiationneeded = async () => {
                try {
                    await pc.setLocalDescription(await pc.createOffer());
                    if (roomJoined && socket.readyState === WebSocket.OPEN && swarmPeers.get(peerId) === peerRecord) {
                        socket.send(JSON.stringify({ type: 'SIGNAL', version: 1, roomId: myRoomId, target: peerId, payload: { offer: pc.localDescription } }));
                    }
                } catch (error) {
                    if (pc.signalingState !== 'closed') console.error('[Offer Error]', error);
                }
            };
        } else {
            pc.ondatachannel = (event) => {
                const channel = event.channel;
                if (swarmPeers.get(peerId) !== peerRecord) return channel.close();
                if (channel.label === 'sync-stream') {
                    setupSyncChannel(peerRecord, channel);
                } else if (channel.label === 'control-stream') {
                    setupControl(peerRecord,channel);
                } else if (channel.label === 'bulk-stream') {
                    channel.binaryType = 'arraybuffer';
                    setupBulkChannel(peerRecord, channel);
                } else channel.close();
            };
        }

        return peerRecord;
    }

    function schedulePeerReconnect(peerId) {
        const peerRecord = swarmPeers.get(peerId);
        if (!roomJoined || !peerRecord || peerRecord.reconnectTimer) return;
        peerRecord.reconnectTimer = setTimeout(() => {
            peerRecord.reconnectTimer = null;
            const current = swarmPeers.get(peerId);
            if (!roomJoined || current !== peerRecord) return;
            if (current.ready && (current.route==='fallback' || isPeerHealthy(current)) &&
                current.control?.readyState==='open') return;
            if (relayEnabled && current.pc && !current.ready && !current.wasConnected) {
                if (!current.requestedRelay) return requestRelay(current);
                if (!current.relayLink || !current.relayFailed) return;
            }
            rebuildPeerConnection(peerId);
        }, 2000);
    }

    function rebuildPeerConnection(peerId) {
        const oldRecord = swarmPeers.get(peerId);
        if (!roomJoined || !oldRecord) return;
        if ((oldRecord.rebuilds || 0) >= 3) {
            oldRecord.connectionType = relayEnabled ? 'Media and fallback unavailable. Rejoin to retry.' : oldRecord.relaySeen
                ? 'Media link failed. Rejoin to retry.'
                : 'No media route or TURN relay. Try another network and rejoin.';
            updatePeerDiagnosticsTable();
            return;
        }
        const { role, displayName, bytesSent, bytesReceived, chunksSeeded } = oldRecord;

        for (const [chunkIndex] of oldRecord.inflight) {
            if (fileMetadata?.type !== 'video/mp4' && !chunkStore.has(chunkIndex)) urgentChunkRequests.add(chunkIndex);
        }
        clearTimeout(oldRecord.negotiationTimer);
        oldRecord.disposeBulk?.();
        oldRecord.relayLink?.close();
        if (oldRecord.disconnectTimer) clearTimeout(oldRecord.disconnectTimer);
        if (oldRecord.reconnectTimer) clearTimeout(oldRecord.reconnectTimer);
        try {
            if (oldRecord.syncChannel) oldRecord.syncChannel.close();
            if (oldRecord.bulkChannel) oldRecord.bulkChannel.close();
            oldRecord.pc?.close();
        } catch (e) {}

        const isInitiator = myId < peerId;
        const freshRecord = createPeerConnection(peerId, role, displayName, isInitiator);
        freshRecord.rebuilds = (oldRecord.rebuilds || 0) + 1;
        freshRecord.delivery.sent=oldRecord.delivery.sent;
        freshRecord.delivery.received=oldRecord.delivery.received;
        freshRecord.bytesSent = bytesSent;
        freshRecord.bytesReceived = bytesReceived;
        freshRecord.chunksSeeded = chunksSeeded;

        freshRecord.connectionType = 'Reconnecting media (' + freshRecord.rebuilds + '/3)';
        updatePeerDiagnosticsTable();

        if (!isInitiator && socket && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: 'SIGNAL', version: 1, roomId: myRoomId, target: peerId, payload: { reconnect: true } }));
        }
    }

    function enqueueSignal(id, payload) {
        const peer = swarmPeers.get(id);
        if (!peer) return;
        peer.signals = (peer.signals || Promise.resolve())
            .then(() => swarmPeers.get(id) === peer && handleSignal(id, payload))
            .catch(error => {
                console.warn('[Negotiation]', error);
                if (swarmPeers.get(id) === peer) schedulePeerReconnect(id);
            });
    }

    async function handleSignal(fromPeerId, payload) {
        const peerRecord = swarmPeers.get(fromPeerId);
        if (!peerRecord?.pc) return;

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
            if (roomJoined && swarmPeers.get(fromPeerId) === peerRecord && socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({ type: 'SIGNAL', version: 1, roomId: myRoomId, target: fromPeerId, payload: { answer: pc.localDescription } }));
            }
        } else if (payload.answer) {
            if (pc.signalingState === 'have-local-offer') {
                await pc.setRemoteDescription(new RTCSessionDescription(payload.answer));
            }
        } else if (payload.ice) {
            if (payload.ice.candidate.includes(' typ relay ')) peerRecord.relaySeen = true;
            if (!pc.remoteDescription) {
                if (peerRecord.pendingCandidates.length < 128) peerRecord.pendingCandidates.push(payload.ice);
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
            if (fileMetadata?.type !== 'video/mp4' && !chunkStore.has(chunkIndex)) {
                urgentChunkRequests.add(chunkIndex);
            }
        }

        peerRecord.disposeBulk?.();
        peerRecord.relayLink?.close();
        clearTimeout(peerRecord.negotiationTimer);
        clearTimeout(peerRecord.reconnectTimer);
        clearTimeout(peerRecord.disconnectTimer);
        try {
            if (peerRecord.syncChannel) peerRecord.syncChannel.close();
            if (peerRecord.bulkChannel) peerRecord.bulkChannel.close();
            peerRecord.pc?.close();
        } catch (e) {}

        swarmPeers.delete(peerId);
        updatePeerDiagnosticsTable();
        triggerSwarmScheduler();
    }

    // Inspect WebRTC Stats to determine Direct (Host/Server Reflexive) vs Relayed (TURN)
    async function detectConnectionType(peer) {
        try {
            if (!peer.pc) return;
            const info=selectedRoute(await peer.pc.getStats());
            if (swarmPeers.get(peer.peerId)!==peer) return;
            peer.route=info.route;
            peer.iceRtt=info.rtt;
            peer.connectionType=info.route==='relay' ? 'TURN Relay' :
                info.route==='direct' ? 'Direct P2P ('+info.local+'/'+info.remote+')' : 'Route unknown';
        } catch (error) {
            peer.route='unknown';
            peer.connectionType='Route unknown';
            console.warn('ICE stats unavailable',error);
        }
        updatePeerDiagnosticsTable();
    }
    setInterval(()=>{
        for (const p of swarmPeers.values()) if (p.ready) detectConnectionType(p);
    },5000);

    function setupSyncChannel(peer, channel) {
        peer.syncChannel = channel;
        channel.onopen = updatePeerDiagnosticsTable;
        channel.onmessage = event => receiveTimeline(peer,event.data,false);
    }

    function setupControl(peer, channel) {
        if (channel.protocol !== 'playback-v1' || !channel.ordered ||
            channel.maxRetransmits !== null || channel.maxPacketLifeTime !== null) return channel.close();
        peer.control = channel;
        const open = () => {
            if (isHost) sendTimeline('snapshot', peer);
            else if (hostId === peer.peerId) requestSnapshot();
        };
        channel.onopen = open;
        channel.onmessage = event => receiveTimeline(peer,event.data,true);
        channel.onclose = () => {
            if (swarmPeers.get(peer.peerId) !== peer || peer.control !== channel) return;
            if (peer.peerId === hostId) {
                resetTimeline();
                if (fileMetadata) video.pause();
            }
            if (isHost || peer.peerId === hostId) {
                schedulePeerReconnect(peer.peerId);
            }
        };
        if (channel.readyState === 'open') open();
    }

    // --- Channel 2: Bulk Torrent & Chunk Channel with Backpressure ---
    let hashes = [];
    let selection;
    let requestNumber = 0;
    const pendingPieces = new Set();
    let announceTimer;

    function resetTransfer(meta, manifest, file = null) {
        detachPlayer();
        if (meta.type === 'application/octet-stream') showPlayer('Binary transfer only');
        fileMetadata = meta;
        hardSeekCount = 0;
        resetTimeline();
        hostFile = file ? new HostReader(file) : null;
        hashes = manifest;
        totalChunksExpected = meta.totalChunks;
        chunkStore.clear();
        chunkScheduler.reset();
        if (!file && meta.type==='video/mp4' && meta.totalChunks>HOT_PIECES) {
            chunkStore.configure({hashes,wake:scheduleSwarmTick,
                pinned:index=>[...swarmPeers.values()].some(p=>p.outgoing.has(index) || p.serving.has(index)),
                remove(index) {
                    pendingPieces.delete(index);
                    for (const source of swarmPeers.values())
                        if (source.hasChunks.has(index)) chunkScheduler.offer(source,index);
                    scheduleProgress();
                }
            });
        }
        urgentChunkRequests.clear();
        retries.clear();
        pendingPieces.clear();
        if (!file) {
            chunkScheduler.buildUrgentRange(0, Math.min(11, meta.totalChunks - 1), chunkStore, urgentChunkRequests);
            if (meta.movie) {
                const {offset, size} = meta.movie;
                chunkScheduler.buildUrgentRange(Math.floor(offset / CHUNK_SIZE),
                    Math.floor((offset + size - 1) / CHUNK_SIZE), chunkStore, urgentChunkRequests);
            }
        }
        for (const p of swarmPeers.values()) {
            p.pages=null;
            p.inflight.clear();
            p.hasChunks.clear();
            p.serving.clear();
            p.outgoing.clear();
            p.slowUntil = p.responseMs = 0;
            p.delivery=deliveryStats();
            p.seen.clear();
            p.windowSize = 3;
        }
    }

    function advertise(peer,index) {
        if (peer.hasChunks.has(index)) return;
        peer.hasChunks.add(index);
        if (fileMetadata.type==='video/mp4' && !chunkStore.has(index)) chunkScheduler.offer(peer,index);
    }

    function setupBulkChannel(peer, channel) {
        if (peer.bulkChannel || !channel.ordered || channel.maxRetransmits !== null ||
            channel.maxPacketLifeTime !== null) return channel.close();
        peer.bulkChannel = channel;
        channel.binaryType = 'arraybuffer';
        const current = () => swarmPeers.get(peer.peerId) === peer && !peer.disposed;
        function fail(error) {
            console.warn('[Bulk]', error);
            channel.close();
            close();
        }

        peer.disposeBulk = () => {
            chunkScheduler.disconnect(peer);
            peer.disposed = true;
            clearTimeout(peer.negotiationTimer);
            channel.removeEventListener('bufferedamountlow', pumpUploads);
            peer.queue?.close();
            peer.inflight.clear();
            peer.serving.clear();
            peer.outgoing.clear();
            peer.seen.clear();
            peer.ready = false;
        };
        function close() {
            if (!current()) return;
            if (fileMetadata?.type !== 'video/mp4')
                for (const index of peer.inflight.keys()) urgentChunkRequests.add(index);
            peer.disposeBulk();
            peer.hasChunks.clear();
            peer.connectionType = 'Reconnecting';
            updatePeerDiagnosticsTable();
            scheduleSwarmTick();
            schedulePeerReconnect(peer.peerId);
        }
        channel.onclose = close;
        channel.onerror = fail;
        function open() {
            if (!current() || peer.queue) return;
            peer.queue = new BulkQueue(channel, Math.min(16384, peer.pc?.sctp?.maxMessageSize || Infinity), fail);
            channel.addEventListener('bufferedamountlow',()=>publishPages(peer));
            channel.addEventListener('bufferedamountlow', pumpUploads);
            if (peer.queue.limit < 16384 || !peer.queue.send({type:'BULK_HELLO', version:1, feedback:true,
                chunkSize:CHUNK_SIZE, roomId:myRoomId, limit:peer.queue.limit})) fail('Unsupported bulk transport');
        }
        channel.onopen = open;
        if (channel.readyState === 'open') open();
        channel.onmessage = async ({data}) => {
            if (!current()) return;
            try {
                if (typeof data !== 'string') {
                    if (!peer.ready) return;
                    const media = fileMetadata;
                    const result = await receiveFrame(media, hashes, peer.inflight, data);
                    if (!result || !current() || media !== fileMetadata) return;
                    const {index, buffer} = result;
                    if (!buffer) {
                        if (media.type==='video/mp4' && (initGap===index || stream.wanted().includes(index)))
                            showPlayer('Corrupt chunk '+index+' rejected. Requesting verified data.',true);
                        if (durableState) durable({type:'CHUNK_INTEGRITY',mediaId:media.mediaId,index});
                        retry(peer, index);
                        scheduleSwarmTick();
                        return;
                    }
                    if (chunkStore.has(index)) return;
                    const request = peer.inflight.get(index);
                    if (!request) return;
                    delivered(peer,request,buffer.byteLength,performance.now(),CONFIG.MAX_INFLIGHT_PER_PEER);
                    peer.delivery.received[peer.route]+=buffer.byteLength;
                    chunkScheduler.complete(index);
                    chunkStore.add(index, buffer);
                    stream.available(index);
                    if (stream.failed()===index) checkRecovery();
                    if (index === initGap && fileMetadata.type === 'video/mp4')
                        handleFileMetadata(fileMetadata);
                    peer.bytesReceived += buffer.byteLength;

                    retries.delete(index);
                    for (const source of swarmPeers.values()) source.inflight.delete(index);
                    urgentChunkRequests.delete(index);
                    broadcastPieceToSwarm(index);
                    if (chunkStore.size===totalChunksExpected || fileMetadata.type!=='video/mp4')
                        updateDownloadProgressUI();
                    else scheduleProgress();
                    scheduleCanvasRender();
                    scheduleSwarmTick();
                    return;
                }
                if (data.length > 16384) return;
                const msg = JSON.parse(data);
                if (!msg || typeof msg !== 'object') return;
                if (!peer.ready) {
                    if (msg.type !== 'BULK_HELLO' || msg.version !== 1 || msg.roomId !== myRoomId ||
                        msg.chunkSize !== CHUNK_SIZE || !Number.isSafeInteger(msg.limit) || msg.limit < 16384)
                        return fail('Incompatible bulk protocol');
                    peer.queue.limit = Math.min(peer.queue.limit, msg.limit);
                    clearTimeout(peer.negotiationTimer);
                    peer.feedback=msg.feedback===true;
                    peer.ready = true;
                    if (peer.pc) {
                        peer.wasConnected = true;
                        peer.offer = null;
                        peer.relayLink?.close();
                        peer.relayLink = null;
                        peer.requestedRelay = false;
                    }
                    peer.rebuilds = 0;
                    announce(peer);
                    updatePeerDiagnosticsTable();
                    scheduleSwarmTick();
                    return;
                }
                if (msg.type === 'METADATA') {
                    if (peer.peerId !== hostId || !validMetadata(msg.metadata) ||
                        fileMetadata?.mediaId === msg.metadata.mediaId) return;
                    resetTransfer(msg.metadata, []);
                    // Recover inventory sent before the new guest knew this media ID.
                    for (const other of swarmPeers.values()) {
                        if (other.ready && other !== peer)
                            other.queue.send({type:'GET_HAVE', mediaId:fileMetadata.mediaId});
                    }
                    updateDownloadProgressUI();
                    if (fileMetadata.type !== 'application/octet-stream')
                        handleFileMetadata(fileMetadata);
                    return;
                }
                if (!fileMetadata || msg.mediaId !== fileMetadata.mediaId) return;
                if (msg.type === 'GET_HAVE' && !isHost) {
                    if (peer.inventoryMedia !== fileMetadata.mediaId) {
                        peer.inventoryMedia = fileMetadata.mediaId;
                        announce(peer);
                    }
                    return;
                }
                if (msg.type === 'HASHES') {
                    const {start, values} = msg;
                    if (peer.peerId !== hostId || !lengthAt(fileMetadata, start) || start % PAGE ||
                        !Array.isArray(values) || values.length !== Math.min(PAGE, totalChunksExpected - start) ||
                        !values.every(h => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h))) return;
                    if (hashes[start] && values.some((h,i) => hashes[start+i] !== h)) return;
                    values.forEach((h,i) => {
                        hashes[start+i] = h;
                        advertise(peer,start+i);
                    });
                } else if (msg.type === 'HAVE_CHUNKS') {
                    if (!Array.isArray(msg.chunks) || msg.chunks.length > 512 ||
                        !msg.chunks.every(i => lengthAt(fileMetadata, i))) return;
                    for (const i of msg.chunks) advertise(peer,i);
                } else if (lengthAt(fileMetadata, msg.index)) {
                    if (peer.feedback && msg.type==='CANCEL_CHUNK') {
                        if (peer.outgoing.get(msg.index)?.requestId===msg.requestId) peer.outgoing.delete(msg.index);
                        return;
                    }
                    if (peer.feedback && msg.type==='CHUNK_REFUSED') {
                        const req=peer.inflight.get(msg.index);
                        if (!req || req.requestId!==msg.requestId || req.verifying) return;
                        peer.delivery.refusals++;
                        if (msg.missing===true) {
                            chunkScheduler.withdraw(peer,msg.index);
                            peer.hasChunks.delete(msg.index);
                        }
                        retry(peer,msg.index,true);
                        scheduleSwarmTick();
                        return;
                    }
                    if (msg.type === 'REQUEST_CHUNK') return queueResponse(peer, msg);
                    if (msg.type !== 'HAVE_PIECE') return;
                    advertise(peer,msg.index);
                } else return;
                scheduleCanvasRender();
                scheduleSwarmTick();
            } catch (error) {
                console.warn('[Bulk receive]', error);
            }
        };
    }

    function publishPages(peer) {
        // Leave room for playback replies on the same ordered SCTP stream.
        // A crossing of the existing low watermark wakes publication again.
        while (peer.ready && peer.pages?.length &&
            peer.bulkChannel.bufferedAmount<=peer.bulkChannel.bufferedAmountLowThreshold) {
            const start=peer.pages.pop();
            if (!peer.queue.send({type:'HASHES',mediaId:fileMetadata.mediaId,start,
                values:hashes.slice(start,start+PAGE)})) return peer.bulkChannel.close();
        }
    }

    function announce(peer) {
        if (!peer.ready || !fileMetadata) return;
        const {mediaId} = fileMetadata;
        function send(message) {
            if (!peer.queue.send(message)) throw Error('Bulk announcement queue full');
        }
        try {
            if (isHost && hostFile) {
                send({type:'METADATA', metadata:fileMetadata});
                peer.pages=hashOrder(fileMetadata,video.currentTime,video.duration).reverse();
                publishPages(peer);
            } else {
                const owned = chunkStore.indices();
                for (let i = 0; i < owned.length; i += 512)
                    send({type:'HAVE_CHUNKS', mediaId, chunks:owned.slice(i, i + 512)});
            }
        } catch (error) {
            console.warn(error);
            peer.bulkChannel.close();
        }
    }

    // One bounded queue per receiver. Give each ready receiver one read per
    // round; a congested channel cannot monopolize disk reads or block others.
    let reading = 0, lastReceiver = null;
    function pumpUploads() {
        const peers = [...swarmPeers.values()];
        while (reading < 4) {
            const start = peers.findIndex(p=>p.peerId===lastReceiver)+1;
            let peer;
            for (let i=0;i<peers.length;i++) {
                const next = peers[(start+i)%peers.length];
                if (next.ready && next.outgoing.size && next.serving.size < 3 &&
                    next.bulkChannel.bufferedAmount < 512*1024 && next.queue.bytes < 256*1024) {
                    peer = next;
                    break;
                }
            }
            if (!peer) return;
            lastReceiver = peer.peerId;
            const requests = [...peer.outgoing.values()];
            const msg = requests.find(m=>m.priority) || requests[0];
            peer.outgoing.delete(msg.index);
            reading++;
            serveChunkRequest(peer,msg).catch(error=>console.warn('Chunk read failed',error))
                .finally(()=>{ reading--; pumpUploads(); });
        }
    }

    function refuse(peer,msg,missing=false) {
        if (peer.feedback && peer.ready && !peer.queue.send({type:'CHUNK_REFUSED',
            mediaId:msg.mediaId,index:msg.index,requestId:msg.requestId,missing})) peer.bulkChannel.close();
    }

    function queueResponse(peer, msg) {
        const {index, requestId} = msg;
        if (!Number.isInteger(requestId) || requestId <= 0 || requestId > 0xffffffff ||
            peer.seen.has(requestId)) return;
        if (!chunkStore.has(index)) return refuse(peer,msg,true);
        if (peer.serving.has(index) || peer.outgoing.has(index) ||
            peer.outgoing.size>=CONFIG.MAX_INFLIGHT_PER_PEER) return refuse(peer,msg);
        peer.seen.add(requestId);
        if (peer.seen.size > 256) peer.seen.delete(peer.seen.values().next().value);
        peer.outgoing.set(index,{queuedAt:performance.now(),index,requestId,mediaId:msg.mediaId,priority:msg.priority===true});
        pumpUploads();
    }

    async function serveChunkRequest(peer, msg) {
        const {index} = msg;
        peer.serving.add(index);
        const meta = fileMetadata;
        let queued = false;
        try {
            const chunk = hostFile ? await hostFile.read(index) : await chunkStore.read(index);
            if (!chunk) return;
            if (meta !== fileMetadata || !peer.ready || chunk.byteLength !== lengthAt(meta,index)) return;
            queued = peer.queue.enqueue(frames(msg, chunk, peer.queue.limit), () => {
                if (meta !== fileMetadata) return;
                peer.serving.delete(index);
                if (chunkStore.limited) chunkStore.trim();
                peer.delivery.queueMs=performance.now()-msg.queuedAt;
                peer.delivery.sent[peer.route]+=chunk.byteLength;
                peer.delivery.peakBuffered=Math.max(peer.delivery.peakBuffered,peer.bulkChannel.bufferedAmount);
                peer.bytesSent += chunk.byteLength;
                peer.chunksSeeded++;
                updatePeerDiagnosticsTable();
            });
        } finally {
            if (peer.queue) peer.delivery.peakQueue=Math.max(peer.delivery.peakQueue,peer.queue.bytes);
            if (!queued && meta === fileMetadata) {
                peer.serving.delete(index);
                peer.delivery.sendFailures++;
                refuse(peer,msg,!chunkStore.has(index));
            }
        }
    }

    function broadcastPieceToSwarm(index) {
        pendingPieces.add(index);
        if (announceTimer) return;
        announceTimer = setTimeout(() => {
            announceTimer = null;
            const pieces = [...pendingPieces];
            pendingPieces.clear();
            for (const peer of swarmPeers.values()) {
                if (!peer.ready) continue;
                for (let i = 0; i < pieces.length; i += 512) {
                    if (!peer.queue.send({type:'HAVE_CHUNKS', mediaId:fileMetadata.mediaId,
                        chunks:pieces.slice(i, i + 512)})) {
                        peer.bulkChannel.close();
                        break;
                    }
                }
            }
        }, 25);
    }

    function retry(peer, index, refused=false) {
        const req=peer.inflight.get(index);
        peer.delivery.retries++;
        peer.delivery.failureEWMA=.8*peer.delivery.failureEWMA+.2;
        if (!refused && req && peer.feedback) peer.queue.send({type:'CANCEL_CHUNK',
            mediaId:fileMetadata.mediaId,index,requestId:req.requestId});
        peer.inflight.delete(index);
        peer.windowSize = Math.max(1, Math.floor(peer.windowSize / 2));
        peer.slowUntil = performance.now()+3000;
        const previous = retries.get(index);
        const count = Math.min(5, (previous?.count || 0) + 1);
        const tried = previous?.tried || new Set();
        if (tried.size >= 8) tried.clear();
        tried.add(peer.peerId);
        retries.set(index, {tried, count, delay:Math.min(15000, CONFIG.REQUEST_TIMEOUT_MS * (count + 1)),
            resumeAt:performance.now() + (count >= 5 ? (stream.wanted()[0]===index ? 1000 : 5000) : refused ? 250 : 0)});
        if (fileMetadata.type !== 'video/mp4') urgentChunkRequests.add(index);
        updateDownloadProgressUI();
    }

    // --- BitTorrent Swarm Scheduler (Urgent Deadline + Rarest-First) ---
    const retries = new Map();
    let swarmTickScheduled = false;
    // Refill on channel progress even when a background tab's timers are throttled.
    const refill = new MessageChannel();
    refill.port1.onmessage = () => {
        swarmTickScheduled = false;
        triggerSwarmScheduler();
    };
    function scheduleSwarmTick() {
        if (swarmTickScheduled) return;
        swarmTickScheduled = true;
        refill.port2.postMessage(null);
    }

    setInterval(triggerSwarmScheduler, 500);
    function triggerSwarmScheduler() {
        if (hostDeparted) updateDownloadProgressUI();
        if (!totalChunksExpected || chunkStore.size >= totalChunksExpected) return;

        const now = performance.now();

        // 1. Timeout Check: Check for stale inflight requests and re-queue them
        for (const [, peer] of swarmPeers) {
            for (const [index, req] of peer.inflight) {
                if (now >= req.deadline && !req.verifying) { peer.delivery.timeouts++; retry(peer,index); }
            }
        }

        // One receive budget across the mesh. Slow sources shrink their own window.
        const sources = [...swarmPeers.values()].filter(p => p.ready && p.bulkChannel.readyState === 'open');
        const wanted = stream.wanted();
        if (initGap!==null) wanted.unshift(initGap);
        const movie = fileMetadata.type === 'video/mp4';
        // A blocked player read need not wait for the background timeout.
        // Only abandon a stalled request once, with a free alternate.
        if (movie) for (const index of wanted) {
            const owner = sources.find(p=>p.inflight.has(index));
            const req = owner?.inflight.get(index);
            if (!req || retries.has(index)) continue;
            if (sources.some(p=>p!==owner && p.hasChunks.has(index) && !(p.slowUntil>now) &&
                spare(p,true) && shouldSwitch(req,owner,now,p))) retry(owner,index);
        }
        // A long background timeout on a one-slot path must not block the
        // active player read after its HTTP request expires.
        const blocked=wanted[0];
        if (movie && blocked!==undefined && !chunkStore.has(blocked) &&
            !sources.some(p=>p.inflight.has(blocked))) {
            const candidates=sources.filter(p=>p.hasChunks.has(blocked));
            if (!candidates.some(p=>spare(p,true))) {
                for (const peer of candidates) {
                    const stale=[...peer.inflight].find(([i,r])=>!wanted.includes(i) && !r.verifying &&
                        now-(r.progressAt??r.sent)>=CONFIG.REQUEST_TIMEOUT_MS);
                    if (stale) { retry(peer,stale[0]); break; }
                }
            }
        }
        const busy = new Set(sources.flatMap(p => [...p.inflight.keys()]));
        if (chunkStore.pressure) return;
        const budget = movie ? Math.min(24, sources.length*12) : 12;
        const capacity = () => sources.some(p=>p.inflight.size < Math.floor(p.windowSize));
        if (!capacity() || busy.size >= budget) return;
        const free = sources.filter(p=>p.inflight.size < Math.floor(p.windowSize));
        const eligible = i => hashes[i] && !chunkStore.has(i) && !busy.has(i) &&
            !(retries.get(i)?.resumeAt > now) && free.some(p=>p.hasChunks.has(i));
        let ranked, deadlines;
        const cursor = stream.cursor();
        if (movie) {
            const guests = [myId,...swarmPeers.keys()].filter(id=>id!==hostId).sort();
            deadlines = chunkScheduler.deadlines({cursor,total:totalChunksExpected,
                duration:video.duration,rate:video.playbackRate,buffered:bufferedSeconds(),
                lead:playbackBudget(sources,now).lead});
            const timeline=syncController.frame;
            if (timeline && Number.isFinite(video.duration) && video.duration>0 &&
                (video.seeking || syncController.pending==='seek' || syncController.pending==='snapshot')) {
                const target=projectedPosition(timeline,getSynchronizedGlobalTime(),video.duration);
                deadlines.seek=Math.min(totalChunksExpected-1,Math.floor(totalChunksExpected*target/video.duration));
            }
            ranked = chunkScheduler.videoOrder({total:totalChunksExpected,cursor,deadlines,prefix:chunkStore.prefix,
                wanted,urgent:urgentChunkRequests,guests,self:myId,sources,hostId,eligible});
        } else {
            const rarity = new Map();
            for (let i=0;i<totalChunksExpected;i++)
                if (eligible(i)) rarity.set(i,sources.filter(p=>p.hasChunks.has(i)).length);
            ranked = chunkScheduler.rankMissingChunks([...rarity.keys()],urgentChunkRequests,rarity);
        }
        for (const index of ranked) {
            if (busy.size >= budget || !capacity()) break;
            const state = retries.get(index);

            const immediate = wanted.includes(index) || urgentChunkRequests.has(index);
            const priority = immediate || (movie && ((index>=cursor && index<deadlines.end) ||
                (index>=deadlines.seek && index<deadlines.seek+Math.min(128,deadlines.band))));
            if (chunkStore.limited && !priority) continue;
            if (movie && !immediate && busy.size>=budget-1) break;
            const owners=sources.filter(p=>p.hasChunks.has(index) && spare(p,!movie || priority) &&
                !(movie && blocked!==undefined && index!==blocked && !busy.has(blocked) &&
                  p.hasChunks.has(blocked) && p.inflight.size+1>=Math.floor(p.windowSize)));
            if (!owners.length) continue;
            const peer = chunkScheduler.chooseSource(owners,state,hostId,now,immediate,arrivalMs);
            if (!peer) continue;
            const requestId = ++requestNumber;
            if (!peer.queue.send({type:'REQUEST_CHUNK', mediaId:fileMetadata.mediaId, index, requestId, priority})) continue;
            const timeout = Math.max(state?.delay || CONFIG.REQUEST_TIMEOUT_MS,
                Math.min(12000, (peer.responseMs || 0)*4));
            peer.delivery.requests++;
            peer.inflight.set(index, {requestId, priority, offset:0, sent:now, deadline:now +
                (wanted.includes(index) ? Math.min(timeout,CONFIG.REQUEST_TIMEOUT_MS) : timeout)});
            busy.add(index);
        }
    }

    // --- File Metadata & Loading ---
    async function handleFileMetadata(meta) {
        if (meta.type !== 'video/mp4' || !video.canPlayType('video/mp4')) {
            showPlayer('Unsupported format. Use a compatible fast-start MP4.');
            return;
        }
        clearTimeout(startupTimer);
        showPlayer('Loading verified MP4 chunks...',true);
        // Let the scheduler recover a delayed first piece without starting an HTTP
        // response that would expire before the browser can read the MP4 header.
        initGap=initializationGap(meta,chunkStore);
        if (initGap!==null) {
            showPlayer('Waiting for verified MP4 initialization chunk '+initGap+'...',true);
            urgentChunkRequests.add(initGap);
            scheduleSwarmTick();
            startupTimer = setTimeout(() => {
                if (meta === fileMetadata && initGap!==null)
                    showPlayer('Initialization delayed. Check that a seeding peer is connected.',false,true);
            }, 15000);
            return;
        }
        try {
            const src = await stream.attach(meta);
            if (meta !== fileMetadata || !src) return;
            video.src = src;
            video.load();
            renderChunkAvailabilityCanvas();
            scheduleSwarmTick();
        } catch (error) {
            if (meta === fileMetadata) showPlayer(error.name==='Error' ? error.message : 'Playback worker registration failed. Reload over HTTPS.', false, true);
        }
    }

    // Host file picker handler (lazy on-demand slicing; avoids loading entire 200MB+ file into RAM)
    if (elements.videoFilePicker) {
        elements.videoFilePicker.onchange = async (e) => {
            const file = e.target.files[0];
            if (!file || !isHost) return;
            selection?.abort();
            const controller = selection = new AbortController();
            elements.fileInfoText.textContent = 'Verifying ' + file.name;
            let prepared;
            try {
                const binary = /\.bin$/i.test(file.name) && (!file.type || file.type === 'application/octet-stream');
                if (!binary) {
                    if (!window.isSecureContext || !navigator.serviceWorker)
                        throw Error('Open this room on HTTPS or localhost for playback.');
                    if (!/\.mp4$/i.test(file.name)) throw Error('Unsupported format. Select an MP4 video.');
                    const movie = await movieIndex(file, controller.signal);
                    const mp4 = file.type === 'video/mp4' ? file :
                        new File([file], file.name, {type:'video/mp4', lastModified:file.lastModified});
                    // Probe and hash only after a valid box walk. Neither
                    // result can be published before both checks succeed.
                    [prepared] = await Promise.all([
                        prepareFile(mp4,controller.signal,movie),
                        checkMp4(file,controller.signal,movie)
                    ]);
                    prepared.meta.movie = movie;
                } else prepared = await prepareFile(file, controller.signal);
            } catch (error) {
                if (!controller.signal.aborted) {
                    controller.abort();
                    elements.fileInfoText.textContent = error.message;
                    showPlayer(error.message);
                }
                return;
            }
            const {meta, hashes} = prepared;
            const digest=await sha256(new TextEncoder().encode(hashes.join('')));
            if (controller.signal.aborted || !isHost ||
                !durable(durableState ? {type:'MEDIA_ACTIVE',mediaId:meta.mediaId,digest,hostEpoch,
                    sequence:++sequence} : {type:'MEDIA_ACTIVE'})) return;
            const {totalChunks} = meta;
            resetTransfer(meta, hashes, file);
            for (let i = 0; i < totalChunks; i++) chunkStore.addOwned(i);
            for (const peer of swarmPeers.values()) announce(peer);
            if (meta.type === 'application/octet-stream') {
                elements.fileInfoText.textContent = 'Sharing ' + file.name;
                updateDownloadProgressUI();
                return;
            }
            video.src = URL.createObjectURL(file.slice(0, file.size, 'video/mp4'));
            video.load();

            if (elements.fileInfoText) {
                elements.fileInfoText.innerText = `Loaded: ${file.name} (${(fileMetadata.size / (1024 * 1024)).toFixed(2)} MB, ${totalChunks} chunks)`;
            }

            renderChunkAvailabilityCanvas();
            updateDownloadProgressUI();
            addChatMessage('Host', `Shared video: ${file.name}`);
        };
    }

    function resetTimeline() {
        syncController.reset({hostId,hostEpoch,roomId:myRoomId,mediaId:fileMetadata?.mediaId});
        video.playbackRate = currentPlayoutRate = 1;
        lastRequest = -Infinity;
        lastSkewMs = null;
        accepted=rejected=alignmentSeeks=lastPresented=0;
        syncStateStatus = hostId ? 'Waiting for timeline' : 'No active host';
        updateTelemetryUI();
    }

    function requestSnapshot() {
        const channel = swarmPeers.get(hostId)?.control;
        if (isHost || !clock.samples.length || !fileMetadata || channel?.readyState !== 'open' ||
            performance.now()-lastRequest < 750) return;
        lastRequest = performance.now();
        try {
            channel.send(JSON.stringify({type:'SYNC_REQUEST',version:1,roomId:myRoomId,
                hostEpoch,mediaId:fileMetadata.mediaId}));
        } catch (error) {
            console.warn('Cannot request playback snapshot',error);
            channel.close();
        }
    }

    function sendTimeline(action, onlyPeer) {
        if (!isHost || fileMetadata?.type !== 'video/mp4' || video.readyState < 1 ||
            !clock.samples.length || video.seeking) return;
        if (action === 'play' && video.paused || action === 'pause' && !video.paused) return;
        if (action && action !== 'snapshot') revision++;
        const packet = JSON.stringify({
            type:action?'PLAY_CONTROL':'SYNC_BEACON',version:1,roomId:myRoomId,
            mediaId:fileMetadata.mediaId,hostEpoch,sequence:++sequence,revision,action,
            sentAt:getSynchronizedGlobalTime(),position:video.currentTime,
            rate:video.playbackRate,state:video.paused || video.ended ? 'paused':'playing'
        });
        for (const peer of onlyPeer ? [onlyPeer] : swarmPeers.values()) {
            const channel = action ? peer.control : peer.syncChannel;
            if (channel?.readyState !== 'open' || (!action && channel.bufferedAmount > 8192)) continue;
            try { channel.send(packet); }
            catch (error) {
                console.warn('Playback channel unavailable', error);
                if (action) channel.close();
            }
        }
        // The reliable P2P action has already been sent. Journal only scalar state.
        if (action && durableState) {
            const {mediaId,position,state,rate}=JSON.parse(packet);
            durable({type:'PLAY_CONTROL',mediaId,position,state,rate,action,hostEpoch,sequence});
        }
    }

    function receiveTimeline(peer,data,reliable) {
        if (swarmPeers.get(peer.peerId) !== peer || peer.control?.readyState !== 'open' ||
            typeof data !== 'string' || data.length > 16384 || fileMetadata?.type !== 'video/mp4') return;
        let msg;
        try { msg = JSON.parse(data); } catch { return; }
        if (isHost) {
            if (reliable && msg?.type === 'SYNC_REQUEST' && msg.version === 1 &&
                msg.roomId === myRoomId && msg.mediaId === fileMetadata.mediaId && msg.hostEpoch === hostEpoch &&
                performance.now()-(peer.lastSnapshot ?? -Infinity)>300) {
                peer.lastSnapshot = performance.now();
                sendTimeline('snapshot',peer);
            }
            return;
        }
        if (peer.peerId !== hostId || !clock.samples.length) return;
        if (syncController.accept(msg,peer.peerId,getSynchronizedGlobalTime(),reliable)) {
            accepted++;
            // Only a new authenticated seek supersedes the broken range.
            // Let the browser map the new target to the MP4 sample offset.
            if (reliable && msg.action==='seek' && video.error?.code===2 &&
                stream.failed()!==null && reloads<2 && enablePlayback.classList.contains('hidden')) {
                reloads++;
                retryStream(true);
                return;
            }
            applyTimeline();
        } else {
            rejected++;
            if (!syncController.frame || msg?.revision > syncController.frame.revision) requestSnapshot();
        }
    }

    setInterval(() => {
        if (fileMetadata?.type !== 'video/mp4') return;
        if (isHost) return sendTimeline();
        const frame = syncController.frame;
        if (!frame || getSynchronizedGlobalTime()-frame.sentAt>2000) {
            lastSkewMs=null;
            if (video.playbackRate !== 1) video.playbackRate = currentPlayoutRate = 1;
            syncStateStatus = !hostId ? 'No active host' : hostId && swarmPeers.get(hostId)?.control?.readyState === 'open'
                ? 'Waiting for timeline' : 'Waiting for control channel';
            recordTelemetry(null,1,syncStateStatus);
            updateTelemetryUI();
            requestSnapshot();
        }
    }, CONFIG.SYNC_BEACON_INTERVAL_MS);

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
    for (const name of ['waiting','stalled','seeking','playing','pause','canplay','ended','error']) {
        video.addEventListener(name, () => {
            if (!video.hasAttribute('src') || fileMetadata?.type !== 'video/mp4') return;
            if (name === 'playing' || name === 'canplay') {
                stalledAt = 0;
                if (!video.error) playerFailure = false;
            }
            if (['waiting','seeking','stalled','error'].includes(name)) markStall();
            if (name === 'error' && video.error) {
                if (video.error.code === 3) stalledAt = 0;
                showPlayer(mediaFailure(),false,true);
                return;
            }
            if (playerFailure || !enablePlayback.classList.contains('hidden')) return;
            if (video.ended) showPlayer('Playback ended');
            else if (video.seeking || video.readyState < 3)
                showPlayer(video.readyState ? 'Buffering verified chunks...' : 'Loading MP4...',true);
            else showPlayer(video.paused ? 'Ready - Paused' : 'Playing');
        });
    }
    video.addEventListener('timeupdate',() => {
        if (video.readyState>=3 && !video.seeking && !video.paused) {
            stalledAt = 0;
        }
        updateDownloadProgressUI();
    });
    video.addEventListener('progress',updateDownloadProgressUI);
    retryPlayback.onclick = () => {
        if (!fileMetadata) return;
        if (!isHost) { reloads = 0; retryStream(); }
        else {
            showPlayer('Reloading...',true);
            video.load();
        }
    };
    video.onplay = () => sendTimeline('play');
    video.onpause = () => sendTimeline('pause');
    video.onended = () => sendTimeline('pause');
    video.onseeked = () => sendTimeline('seek');
    video.onloadedmetadata = () => {
        if (isHost) return sendTimeline('snapshot');
        if (resumePosition!==null) {
            const frame=syncController.frame, now=getSynchronizedGlobalTime();
            const target=frame && now-frame.sentAt<=2000 ?
                projectedPosition(frame,now,video.duration) : Math.min(resumePosition,video.duration);
            resumePosition=null;
            if (Number.isFinite(target) && target>0) video.currentTime=target;
        }
        requestSnapshot();
    };
    video.addEventListener('canplay', () => {
        if (!isHost && syncController.frame) applyTimeline();
    });
    for (const name of ['waiting','seeking','pause']) {
        video.addEventListener(name, () => {
            if (isHost) return;
            syncController.resetFilter();
            video.playbackRate = currentPlayoutRate = 1;
        });
    }

    function playAsGuest() {
        const src = video.src;
        video.play().catch(error => {
            if (src !== video.src || error.name === 'AbortError') return;
            if (error.name === 'NotAllowedError') {
                enablePlayback.classList.remove('hidden');
                showPlayer('Playback blocked. Select Enable synchronized playback.');
            } else showPlayer('Media source activation failed. Retry playback.',false,true);
        });
    }
    enablePlayback.onclick = playAsGuest;
    video.addEventListener('playing', () => {
        enablePlayback.classList.add('hidden');
        showPlayer('Playing');
    });

    function applyTimeline() {
        if (isHost || !video.hasAttribute('src')) return;
        if (playerFailure) {
            if (syncController.frame.state==='paused' && !video.paused) video.pause();
            lastSkewMs=null;
            syncStateStatus='Waiting for media recovery';
            recordTelemetry(null,1,syncStateStatus);
            updateTelemetryUI();
            return;
        }
        if (syncController.frame.state === 'paused') enablePlayback.classList.add('hidden');
        const now = getSynchronizedGlobalTime();
        const target = projectedPosition(syncController.frame,now,video.duration);
        const ranges = video.buffered;
        let targetReady = false;
        for (let i=0; i<ranges.length; i++) {
            if (ranges.start(i)<=target && ranges.end(i)>=Math.min(video.duration,target+0.25))
                targetReady = true;
        }
        const budget=playbackBudget();
        const decoderLate=!document.hidden && !video.paused && video.readyState>=3 && lastPresented>0 &&
            performance.now()-lastPresented>1000 && bufferedSeconds()>1;
        const position=video.currentTime;
        const decision = syncController.step({now,position:video.currentTime,duration:video.duration,
            paused:video.paused,seeking:video.seeking,buffering:video.readyState<3,
            activation:!enablePlayback.classList.contains('hidden'),targetReady,
            starvation:budget.atRisk,decoderLate});
        if (decision.pause) video.pause();
        if (decision.seek !== undefined) {
            video.currentTime = decision.seek;
            if (decision.corrective) hardSeekCount++;
            else alignmentSeeks++;
        }
        if (decision.play && !video.ended) playAsGuest();
        if (video.playbackRate !== decision.playbackRate) video.playbackRate = decision.playbackRate;
        currentPlayoutRate = video.playbackRate;
        lastSkewMs = Number.isFinite(target) ? Math.round((position-target)*1000) : null;
        syncStateStatus = decision.status;
        recordTelemetry(lastSkewMs,decision.playbackRate,syncStateStatus,position,target,budget);
        updateTelemetryUI();
    }

    // --- Telemetry Logging & Research CSV Export ---
    function recordTelemetry(skewMs, rate, status,position=video.currentTime,target,budget=playbackBudget()) {
        const frame=syncController.frame;
        const peer=swarmPeers.get(hostId);
        const routes=[...swarmPeers.values()].map(p=>{
            const d=p.delivery;
            return [p.peerId===hostId?'host':'guest',p.route,Math.round(p.iceRtt||0),
                d.sent.direct,d.sent.relay,d.sent.unknown,d.received.direct,d.received.relay,d.received.unknown,
                Math.round(d.goodput),p.inflight.size,Math.floor(p.windowSize),d.timeouts,d.retries,
                d.refusals,d.sendFailures,Math.round(d.queueMs),Math.round(d.firstMs),Math.round(d.verifyMs),
                p.bulkChannel?.bufferedAmount||0,p.queue?.bytes||0,d.peakBuffered,d.peakQueue].join('/');
        }).join('|');
        telemetryStore.add({
            timestamp: Date.now(),
            globalTime: getSynchronizedGlobalTime(),
            videoTime: elements.videoElement ? elements.videoElement.currentTime.toFixed(3) : 0,
            skewMs,
            playbackRate: video.playbackRate,
            desiredRate:rate,hostPosition:frame?.position,guestPosition:position,
            targetPosition:Number.isFinite(target)?target:null,driftMs:skewMs===null?null:-skewMs,
            bufferedSeconds:bufferedSeconds().toFixed(3),buffering:video.readyState<3,
            ready:video.readyState,seeking:video.seeking,blockingIndex:stream.wanted()[0],
            lastSyncMs:frame?.sentAt,syncAgeMs:frame?Math.round(getSynchronizedGlobalTime()-frame.sentAt):null,
            revision:frame?.revision,sequence:frame?.sequence,accepted,rejected,alignmentSeeks,
            supplyBps:Math.round(budget.supply),demandBps:Math.round(budget.demand),
            control:peer?.control?.readyState||'absent',routes,
            syncStatus: status,
            hardSeeks: hardSeekCount,
            chunksOwned: chunkStore.size,
            totalChunks: totalChunksExpected,
            peersCount: swarmPeers.size,
            rttMs: Math.round(clock.rtt),
            offsetMs: Math.round(clock.offset)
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
    function playbackBudget(sources=[...swarmPeers.values()].filter(p=>p.ready),now=performance.now()) {
        return bufferPlan({size:fileMetadata?.size||0,duration:video.duration,rate:video.playbackRate,
            buffered:bufferedSeconds(),sources,now,missing:chunkStore.size<totalChunksExpected,
            waiting:stream.wanted().length>0});
    }

    function bufferedSeconds() {
        for (let i=0;i<video.buffered.length;i++) {
            if (video.buffered.start(i)<=video.currentTime && video.buffered.end(i)>=video.currentTime)
                return video.buffered.end(i)-video.currentTime;
        }
        return 0;
    }

    let progressTimer;
    function scheduleProgress() {
        if (progressTimer) return;
        progressTimer=setTimeout(()=>{
            progressTimer=null;
            updateDownloadProgressUI();
        },100);
    }
    function updateDownloadProgressUI() {
        if (!totalChunksExpected) return;
        if (hostDeparted) {
            const sources = [...swarmPeers.values()].filter(p=>p.ready && p.bulkChannel.readyState==='open');
            const missing = chunkScheduler.missingCoverage(totalChunksExpected,chunkStore,hashes,sources);
            const state = missing ? missing+' unavailable (no connected source or verification hash). Cannot finish with current peers.'
                : chunkStore.size===totalChunksExpected ? 'File verified locally.' : 'Remaining chunks advertised by guests.';
            elements.swarmStatsText.textContent = 'Host left. '+chunkStore.size+'/'+totalChunksExpected+' chunks. '+state;
            return;
        }
        if (!isHost && fileMetadata.type === 'video/mp4') {
            const buffered = bufferedSeconds();
            const percent = Math.floor(100*chunkStore.size/totalChunksExpected);
            const waiting = stream.wanted()[0];
            const budget=playbackBudget();
            elements.swarmStatsText.textContent = 'Downloaded: '+chunkStore.size+'/'+totalChunksExpected+
                ' chunks ('+percent+'%) | Buffered: '+buffered.toFixed(1)+' s'+
                (budget.ratio!==null && chunkStore.size<totalChunksExpected ?
                    ' | '+(budget.supply/1e6).toFixed(2)+' MB/s received, '+(budget.demand/1e6).toFixed(2)+' needed' : '')+
                (chunkStore.limited ? ' | Local storage unavailable. Playback-only window, limited seeding.' : '')+
                (budget.atRisk ? ' | Delivery below playback rate' : '')+
                (waiting !== undefined ? ' | Waiting for chunk '+waiting : '')+
                (retries.size ? ' | Retrying '+retries.size : '');
            return;
        }
        if (retries.size) {
            elements.swarmStatsText.textContent = 'Downloaded: ' + chunkStore.size + '/' + totalChunksExpected +
                ' chunks. Retrying ' + retries.size + ' automatically.';
            return;
        }
        if (!isHost && fileMetadata.type === 'application/octet-stream' && chunkStore.size === totalChunksExpected) {
            elements.swarmStatsText.textContent = 'Verified ' + fileMetadata.name + ' (' + chunkStore.size + ' chunks)';
            return;
        }
        const percent = Math.round((chunkStore.size / totalChunksExpected) * 100);
        if (elements.swarmStatsText) {
            elements.swarmStatsText.innerText = `Downloaded: ${chunkStore.size}/${totalChunksExpected} chunks (${percent}%) | Seeding active`;
        }


    }

    function updateTelemetryUI() {
        if (elements.telemetrySkew) {
            elements.telemetrySkew.innerText = lastSkewMs===null ? 'N/A' : `${lastSkewMs >= 0 ? '+' : ''}${lastSkewMs} ms`;
            elements.telemetrySkew.style.color = Math.abs(lastSkewMs) <= 30 ? '#4ade80' : (Math.abs(lastSkewMs) <= 500 ? '#facc15' : '#f87171');
        }
        if (elements.telemetryRate) elements.telemetryRate.innerText = `${video.playbackRate.toFixed(2)}x`;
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
            const d=peer.delivery;
            const speed=d.last && performance.now()-d.last<3000 ? d.goodput : 0;
            tr.title='Verified '+(speed/1e6).toFixed(2)+' MB/s | pending '+peer.inflight.size+
                ' | first segment '+Math.round(d.firstMs)+' ms | retries '+d.retries+
                ' | mean/latest '+Math.round(d.meanMs)+'/'+Math.round(d.recentMs)+' ms'+
                ' | outstanding '+[...peer.inflight.values()].reduce((n,r)=>n+CHUNK_SIZE-r.offset,0)+' B'+
                ' | timeout/retry '+[d.timeouts,d.retries].map(n=>(100*n/Math.max(1,d.requests)).toFixed(1)+'%').join('/')+
                ' | priority '+formatBytes(d.useful)+' MB | queued '+(peer.queue?.bytes||0)+' B | TURN received '+d.received.relay+' B';
            const sentMb = formatBytes(peer.bytesSent);
            const recvMb = formatBytes(peer.bytesReceived);
            const chunksHeld = peer.hasChunks.size;

            tr.innerHTML = `
                <td style="font-family: monospace;">${escapeHtml(peer.displayName)} (${peer.role})${peer.progress && peer.progress.mediaId===fileMetadata?.mediaId ?
                    ' - '+(peer.progress.value.bufferedMs/1000).toFixed(1)+' s buffered' : ''}</td>
                <td><span class="badge ${peer.route==='direct' ? 'badge-direct' : 'badge-relay'}">${roomJoined ? peer.connectionType : 'Waiting for room server'}</span></td>
                <td>${chunksHeld}/${totalChunksExpected || '?'}</td>
                <td>${sentMb} / ${recvMb}</td>
                <td>${peer.chunksSeeded}</td>
                <td>${peer.syncChannel && peer.syncChannel.readyState === 'open' ? '🟢 Active' : '🟡 Connecting'}</td>
                <td>${peer.bulkChannel?.readyState || 'connecting'} / control ${peer.control?.readyState || 'connecting'}</td>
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

        if (admitting || roomJoined) return;
        const details = {roomId, displayName: localDisplayName};
        if (role === 'guest') {
            details.inviteToken = inviteFor(roomId);
            if (!details.inviteToken) {
                roomError.textContent = roomErrorMessage('INVALID_INVITE');
                return;
            }
            pendingGuest = details;
        }
        if (socket.readyState === WebSocket.OPEN) admit(details, role === 'host');
        else retryConnection();
    }

    if (elements.hostBtn) elements.hostBtn.onclick = () => joinRoom('host');
    if (elements.guestBtn) elements.guestBtn.onclick = () => joinRoom('guest');

    elements.copyRoomBtn.onclick = () => {
        inviteDialog.open();
        if (!socket.send({ type: 'GET_INVITE', version: 1, roomId: myRoomId })) inviteDialog.disconnected();
    };
    window.addEventListener('pagehide',event=>{
        if (!event.persisted) chunkStore.clear();
    });
    document.getElementById('leaveRoomBtn').onclick = () => {
        leavingRoom = true;
        forgetMembership();
        authority(null);
        if (!roomJoined || !socket.send({ type: 'LEAVE_ROOM', version: 1, roomId: myRoomId })) {
            socket.close();
            location.replace(location.pathname);
        }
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

        if (roomJoined && socket.readyState === WebSocket.OPEN) {
            if (durable({type:'ROOM_CHAT',text})) elements.chatInput.value = '';
        }
    }

    if (elements.sendChatBtn) elements.sendChatBtn.onclick = sendChat;
    if (elements.chatInput) {
        elements.chatInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') sendChat();
        });
    }

})();
