export class ChunkScheduler {
    rankMissingChunks(missingChunks, urgentChunks, rarityMap) {
        const tieBreaker = new Map();
        return [...missingChunks].sort((a, b) => {
            const aUrgent = urgentChunks.has(a);
            const bUrgent = urgentChunks.has(b);
            if (aUrgent && !bUrgent) return -1;
            if (!aUrgent && bUrgent) return 1;
            if (aUrgent && bUrgent) return a - b;

            const rarityA = rarityMap.get(a) || 999;
            const rarityB = rarityMap.get(b) || 999;
            if (rarityA !== rarityB) return rarityA - rarityB;

            let randA = tieBreaker.get(a);
            if (randA === undefined) {
                randA = Math.random();
                tieBreaker.set(a, randA);
            }
            let randB = tieBreaker.get(b);
            if (randB === undefined) {
                randB = Math.random();
                tieBreaker.set(b, randB);
            }
            return randA - randB;
        });
    }

    buildUrgentRange(startIndex, endIndex, ownedChunks, urgentChunks) {
        let added = false;
        for (let index = startIndex; index <= endIndex; index++) {
            if (!ownedChunks.has(index) && !urgentChunks.has(index)) {
                urgentChunks.add(index);
                added = true;
            }
        }
        return added;
    }
}
