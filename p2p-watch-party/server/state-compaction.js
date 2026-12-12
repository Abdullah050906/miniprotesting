const CRITICAL_TYPES = new Set([
    'JOINED_ROOM',
    'ROOM_PEERS',
    'HOST_CHANGED',
    'PEER_LEFT',
    'PLAY_CONTROL'
]);

function compactStateUpdates(updates) {
    const output = [];
    const coalesced = new Map();

    for (const update of updates) {
        if (CRITICAL_TYPES.has(update.type)) {
            output.push(update);
        } else {
            coalesced.set(update.type, update);
        }
    }

    for (const update of coalesced.values()) output.push(update);
    return output;
}

module.exports = { CRITICAL_TYPES, compactStateUpdates };
