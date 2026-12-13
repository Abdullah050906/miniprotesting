export class TelemetryStore {
    constructor(limit = 5000) {
        this.limit = limit;
        this.entries = [];
    }

    add(entry) {
        this.entries.push(entry);
        if (this.entries.length > this.limit) this.entries.shift();
    }

    toCsv() {
        const fields=['hostPosition','guestPosition','targetPosition','driftMs','desiredRate','bufferedSeconds',
            'ready','buffering','seeking','blockingIndex','lastSyncMs','syncAgeMs','revision','sequence',
            'accepted','rejected','alignmentSeeks','supplyBps','demandBps','control','routes'];
        const headers = [
            'Timestamp', 'GlobalTime', 'VideoTimeSec', 'SkewMs',
            'PlaybackRate', 'SyncStatus', 'HardSeeks', 'ChunksOwned',
            'TotalChunks', 'PeersCount', 'RttMs', 'OffsetMs', ...fields
        ];
        const rows = [headers.join(',')];
        for (const entry of this.entries) {
            rows.push([
                entry.timestamp,
                entry.globalTime,
                entry.videoTime,
                entry.skewMs,
                entry.playbackRate,
                `"${entry.syncStatus}"`,
                entry.hardSeeks,
                entry.chunksOwned,
                entry.totalChunks,
                entry.peersCount,
                entry.rttMs,
                entry.offsetMs,
                ...fields.map(key=>entry[key]??'')
            ].join(','));
        }
        return rows.join('\n');
    }
}
