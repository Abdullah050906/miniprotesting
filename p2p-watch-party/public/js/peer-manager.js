export function createIceServersConfig() {
    return {
        iceServers: [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:global.stun.twilio.com:3478' },
            {
                urls: 'turn:openrelay.metered.ca:80',
                username: 'openrelayproject',
                credential: 'openrelayproject'
            }
        ]
    };
}

export function createPeerRecord(peerId, role, displayName) {
    return {
        peerId,
        pc: null,
        role,
        displayName: displayName || peerId,
        syncChannel: null,
        bulkChannel: null,
        connectionType: 'Checking...',
        hasChunks: new Set(),
        pendingCandidates: [],
        inflight: new Map(),
        bytesSent: 0,
        bytesReceived: 0,
        chunksSeeded: 0,
        seen: new Set(),
        serving: new Set(),
        outgoing: new Map(),
        windowSize: 3,
        ready: false
    };
}

export function isPeerHealthy(peerRecord) {
    return peerRecord?.bulkChannel?.readyState === 'open' &&
        ['connected', 'completed'].includes(peerRecord.pc?.iceConnectionState);
}
