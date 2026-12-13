const CRITICAL_TYPES = new Set(['JOINED_ROOM','ROOM_PEERS','HOST_CHANGED','PEER_LEFT',
    'PLAY_CONTROL','ROOM_CHAT','CHUNK_INTEGRITY','MEDIA_ACTIVE']);
const keyOf = d=>JSON.stringify([d.generation??d.roomId,d.mediaId,d.peerId,d.type]);
function compactStateUpdates(updates) {
    const output=[], latest=new Map();
    for (const d of updates) {
        if (!['SYNC_BEACON','PEER_PROGRESS'].includes(d.type)) { output.push(d); continue; }
        const key=keyOf(d), prev=latest.get(key);
        if (!prev || (d.sequence??Infinity)> (prev.sequence??-1)) latest.set(key,d);
    }
    return output.concat([...latest.values()]);
}

function windowMs(rtt) {
    return !Number.isFinite(rtt) || rtt<100 ? 250 : rtt<300 ? 1000 : 3000;
}
class Compactor {
    constructor(publish,enabled=true) {
        this.pending=new Map();
        this.publish=publish;
        this.enabled=enabled;
    }
    offer(d,rtt,now=Date.now()) {
        if (d.type!=='PEER_PROGRESS') throw Error('Not replaceable');
        const key=keyOf(d), prev=this.pending.get(key);
        if (prev && prev.sequence>=d.sequence) return;
        const firstAt=prev?.firstAt??now;
        this.pending.set(key,{...d,firstAt,lastAt:now,due:firstAt+windowMs(rtt)});
        if (!this.enabled) this.flush(Infinity);
        else this.flush(now);
    }
    adapt(peerId,rtt,now=Date.now()) {
        for (const d of this.pending.values()) if (d.peerId===peerId) d.due=d.firstAt+windowMs(rtt);
        this.flush(now);
    }
    flush(now=Date.now(),generation) {
        const batch=[...this.pending.values()].filter(d=>d.due<=now && (!generation || d.generation===generation));
        if (!batch.length) return;
        this.publish(batch);
        for (const d of batch) this.pending.delete(keyOf(d));
    }
}
module.exports={CRITICAL_TYPES,compactStateUpdates,Compactor,windowMs};
