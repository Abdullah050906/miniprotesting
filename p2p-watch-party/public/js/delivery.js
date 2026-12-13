import {CHUNK_SIZE} from './binary-transfer.js';

export function selectedRoute(stats) {
    for (const transport of stats.values()) {
        if (transport.type!=='transport' || !transport.selectedCandidatePairId) continue;
        const pair=stats.get(transport.selectedCandidatePairId);
        if (!pair) continue;
        const local=stats.get(pair.localCandidateId)?.candidateType;
        const remote=stats.get(pair.remoteCandidateId)?.candidateType;
        const route=local==='relay'||remote==='relay' ? 'relay' : local && remote ? 'direct' : 'unknown';
        return {route,local,remote,rtt:pair.currentRoundTripTime*1000};
    }
    return {route:'unknown'};
}

export function deliveryStats() {
    return {goodput:0,jitter:0,since:null,bytes:0,last:null,firstMs:0,verifyMs:0,
        retries:0,timeouts:0,refusals:0,sendFailures:0,queueMs:0,peakQueue:0,peakBuffered:0,
        sent:{unknown:0,direct:0,relay:0},received:{unknown:0,direct:0,relay:0}};
}

// Sample only verified bytes. Accumulate several completions so an SCTP burst
// does not look like a network bandwidth increase.
export function delivered(peer,req,bytes,now,cap) {
    const d=peer.delivery;
    const elapsed=now-req.sent;
    const first=(req.firstAt??now)-req.sent;
    const mean=(old,value)=>old ? old*.8+.2*value : value;
    d.jitter=mean(d.jitter,Math.abs(elapsed-(peer.responseMs||elapsed)));
    peer.responseMs=mean(peer.responseMs,elapsed);
    d.firstMs=mean(d.firstMs,first);
    d.verifyMs=mean(d.verifyMs,now-(req.verifyAt??now));
    if (d.last!==null && req.sent-d.last>3000) {
        d.since=null;
        d.bytes=d.goodput=0;
    }
    d.since??=req.sent;
    d.last=now;
    d.bytes+=bytes;
    if (now-d.since>=500) {
        d.goodput=mean(d.goodput,1000*d.bytes/(now-d.since));
        d.bytes=0;
        d.since=now;
    }
    // Approximately one service window plus jitter margin and one probe.
    const target=d.goodput ? Math.ceil(d.goodput*(peer.responseMs+d.jitter)/1000/CHUNK_SIZE)+1 : cap;
    const ceiling=Math.min(cap,Math.max(3,target));
    if (peer.queue.bytes || peer.bulkChannel.bufferedAmount>=512*1024)
        peer.windowSize=Math.max(1,peer.windowSize-1);
    else {
        // Leave room to probe above the observed BDP. Shrinking to the BDP
        // on every ACK makes a small window self-reinforcing on a fast path.
        const growth=peer.windowSize<ceiling ? 1 : .5;
        peer.windowSize=Math.min(cap,peer.windowSize+growth/peer.windowSize);
    }
}

export function arrivalMs(peer) {
    const d=peer.delivery;
    if (!d?.goodput) return peer.responseMs || 150;
    return Math.max(peer.responseMs,d.firstMs+(peer.inflight.size+1)*CHUNK_SIZE*1000/d.goodput)+d.jitter;
}

export function spare(peer,urgent) {
    const limit=Math.floor(peer.windowSize);
    return peer.inflight.size < limit-Number(!urgent && limit>2);
}

export function shouldSwitch(req,peer,now,alternate) {
    if (!alternate || req.verifying) return false;
    const age=now-(req.progressAt??req.sent);
    return age>=Math.max(750,2*(peer.responseMs||0),arrivalMs(alternate));
}
