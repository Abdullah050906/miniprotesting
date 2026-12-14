export class ChunkScheduler {
    // Only missing pieces with an advertised owner enter this index. Each
    // source has its own buckets so a saturated rare owner cannot hide work.
    reset() {
        this.owners=new Map();
        this.buckets=new Map();
    }

    offer(peer,index) {
        if (!this.owners) this.reset();
        let owners=this.owners.get(index);
        if (!owners) this.owners.set(index,owners=new Set());
        if (owners.has(peer)) return;
        if (!this.buckets.has(peer)) this.buckets.set(peer,[]);
        this.move(index,owners,peer,true);
    }

    move(index,owners,peer,add) {
        for (const p of owners) this.buckets.get(p)[owners.size].delete(index);
        if (add) owners.add(peer);
        else owners.delete(peer);
        if (!owners.size) this.owners.delete(index);
        for (const p of owners) (this.buckets.get(p)[owners.size]??=new Set()).add(index);
    }

    withdraw(peer,index) {
        const owners=this.owners?.get(index);
        if (owners?.has(peer)) this.move(index,owners,peer,false);
    }

    disconnect(peer) {
        if (!this.buckets?.has(peer)) return;
        for (const i of peer.hasChunks) this.withdraw(peer,i);
        this.buckets.delete(peer);
    }

    complete(index) {
        const owners=this.owners?.get(index);
        if (!owners) return;
        for (const p of owners) this.buckets.get(p)[owners.size].delete(index);
        this.owners.delete(index);
    }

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

        // An estimated seek band follows real worker demand. A VBR seek
        // becomes exact as soon as the browser asks for its sample range.
        if (Number.isInteger(deadlines.seek)) {
            const end=Math.min(total,deadlines.seek+Math.min(128,deadlines.band));
            for (let i=deadlines.seek;i<end;i++) add(i);
        }

        // Global rarity includes skipped ranges. Keep candidates per source
        // so a busy sole owner cannot hide usable pieces from another peer.
        // Legacy single-source callers may supply only a contiguous prefix.
        if (!this.owners && width===1 && sources.length===1 && !sources[0].hasChunks) {
            for (let i=prefix;i<total && order.size<24;i++) add(i);
            return [...order];
        }
        // Standalone callers can supply a snapshot. The live app calls
        // reset on media change and streams inventory deltas via offer.
        if (!this.owners) {
            this.reset();
            for (const peer of sources) for (const i of peer.hasChunks) this.offer(peer,i);
        }
        const candidates=[];
        for (const peer of sources) {
            if (peer.inflight?.size>=Math.floor(peer.windowSize)) continue;
            const groups=this.buckets.get(peer);
            if (!groups) continue;
            let budget=24;
            for (let rarity=1;rarity<groups.length && budget;rarity++) {
                const bucket=groups[rarity];
                if (!bucket?.size) continue;
                // Examine a bounded window. Rotate blocked entries rather
                // than scanning the entire file on every completion.
                let remaining=Math.min(bucket.size,96);
                for (const i of bucket) {
                    if (remaining--===0) break;
                    if (order.has(i) || !eligible(i)) {
                        bucket.delete(i);
                        bucket.add(i);
                        continue;
                    }
                    candidates.push({i,rarity,other:Number(i%width!==lane)});
                    if (!--budget) break;
                }
            }
        }
        candidates.sort((a,b)=>a.rarity-b.rarity || a.other-b.other);
        for (const c of candidates) order.add(c.i);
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
            const latency = estimate(peer);
            // Prefer a seed when delivery estimates are close. Never give a
            // slow guest a fixed head start over a much faster host.
            const upload = peer.peerId === hostId && !urgent ? 1.15 : 1;
            return penalty*500 + latency*upload*(1+0.1*peer.inflight.size/peer.windowSize);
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
