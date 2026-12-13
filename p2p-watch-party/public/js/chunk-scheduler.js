export class ChunkScheduler {
    // Use the actual read cursor for variable bitrate files. Average bitrate
    // only estimates deadlines beyond that point, never the requested bytes.
    deadlines({cursor,total,duration,rate,buffered,lead=6}) {
        const speed = rate || 1;
        const perSecond = duration > 0 && Number.isFinite(duration) ? total*speed/duration : 12;
        const seconds = Math.max(0,lead-buffered/speed);
        return {band:Math.max(1,Math.ceil(perSecond)),
            end:Math.min(total,cursor+Math.min(128,Math.ceil(seconds*perSecond)))};
    }

    videoOrder({total,cursor,wanted,urgent,guests,self,sources,hostId,eligible,prefix=0,
                deadlines={band:48,end:Math.min(total,cursor+48)}}) {
        const order = new Set();
        const add = i => {
            if (i>=0 && i<total && eligible(i)) order.add(i);
        };
        for (const i of wanted) add(i);
        for (const i of urgent) add(i);
        const lane = Math.max(0,guests.indexOf(self));
        const width = Math.max(1,guests.length);
        const peers = sources.filter(p=>p.peerId!==hostId);
        for (let i=cursor;i<Math.min(cursor+3,deadlines.end);i++) add(i);
        // Earliest deadline band first. Within it prefer already seeded
        // chunks, then divide new host work across receivers.
        for (let start=cursor;start<deadlines.end;start+=deadlines.band) {
            const end=Math.min(deadlines.end,start+deadlines.band);
            for (let i=start;i<end;i++) if (peers.some(p=>p.hasChunks.has(i))) add(i);
            for (let i=start;i<end;i++) if (i%width===lane) add(i);
            for (let i=start;i<end;i++) add(i);
        }

        // Global rarity includes skipped ranges. Keep candidates per source
        // so a busy sole owner cannot hide usable pieces from another peer.
        // With one receiver and one source all available pieces are equally rare.
        if (width===1 && sources.length===1) {
            for (let i=prefix;i<total && order.size<24;i++) add(i);
            return [...order];
        }
        const buckets=Array.from({length:sources.length+1},()=>[[],[]]);
        const counts=new Uint16Array(sources.length);
        for (const i of order) sources.forEach((p,k)=>{ if (p.hasChunks.has(i)) counts[k]++; });
        const covered = () => sources.every((p,k)=>counts[k]>=24 ||
            p.inflight?.size>=Math.floor(p.windowSize));
        if (covered()) return [...order];
        for (let i=prefix;i<total;i++) {
            if (order.has(i) || !eligible(i)) continue;
            let rarity=0;
            for (const p of sources) if (p.hasChunks.has(i)) rarity++;
            if (rarity) buckets[rarity][i%width===lane?0:1].push(i);
        }
        for (const bucket of buckets) for (const group of bucket) for (const i of group) {
            if (!sources.some((p,k)=>counts[k]<24 && p.hasChunks.has(i))) continue;
            order.add(i);
            sources.forEach((p,k)=>{ if (p.hasChunks.has(i)) counts[k]++; });
            if (covered()) return [...order];
        }
        return [...order];
    }

    missingCoverage(total,store,hashes,sources) {
        let unavailable=0;
        for (let i=0;i<total;i++) {
            if (!store.has(i) && (!hashes[i] || !sources.some(p=>p.hasChunks.has(i)))) unavailable++;
        }
        return unavailable;
    }

    chooseSource(owners, state, hostId, now, urgent, estimate=p=>p.responseMs||150) {
        if (state && owners.every(p=>state.tried.has(p.peerId))) state.tried.clear();
        const available = owners.filter(p=>p.inflight.size < Math.floor(p.windowSize));
        const fresh = available.filter(p=>!state?.tried.has(p.peerId));
        const pool = fresh.length ? fresh : available;
        const cost = peer => {
            const penalty = peer.slowUntil > now ? 10 : 0;
            const latency = Math.min(4,estimate(peer)/500);
            const upload = peer.peerId === hostId && !urgent ? 1.25 : 0;
            return penalty + latency + upload + peer.inflight.size/peer.windowSize;
        };
        return pool.sort((a,b)=>cost(a)-cost(b))[0];
    }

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
