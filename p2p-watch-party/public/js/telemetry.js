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
        const headers = [
            'Timestamp', 'GlobalTime', 'VideoTimeSec', 'SkewMs',
            'PlaybackRate', 'SyncStatus', 'HardSeeks', 'ChunksOwned',
            'TotalChunks', 'PeersCount', 'RttMs', 'OffsetMs'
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
                entry.offsetMs
            ].join(','));
        }
        return rows.join('\n');
    }
}
