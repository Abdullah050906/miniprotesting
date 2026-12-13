// Forecast in seconds. The controller never waits for this many seconds to
// start playback. The window only changes allocation of outstanding reads.
export function bufferPlan({size,duration,rate,buffered,sources,now,missing,waiting}) {
    const demand=Number.isFinite(duration) && duration>0 ? size*rate/duration : 0;
    let supply=0,margin=0,measured=false;
    for (const p of sources) {
        const d=p.delivery;
        if (d.last===null) continue;
        if (d.goodput>0) measured=true;
        if (now-d.last<=Math.max(3000,2*p.responseMs)) supply+=d.goodput;
        if (p.inflight.size) margin=Math.max(margin,(p.responseMs+2*d.jitter)/1000);
    }
    const ratio=measured && demand>0 ? supply/demand : null;
    // Keep the former six-second horizon for unmeasured paths. Allow extra
    // headroom for a delayed refill, bounded by the scheduler's 128 pieces.
    const lead=6+Math.min(6,margin+(ratio===null?0:Math.max(0,1-ratio)*6));
    const atRisk=missing && waiting && buffered<Math.max(.25,margin) && ratio!==null && ratio<1;
    return {supply,demand,lead,atRisk,ratio};
}

export function recoveryAction({failed,has,broken,elapsed,attempts}) {
    if (attempts>=2) return 'manual';
    if (failed!==null && !has(failed)) return 'wait';
    if (failed!==null && (broken || elapsed>=17000)) return 'reopen';
    if (broken && elapsed>=17000) return 'reopen';
    return elapsed>=17000 ? 'manual' : 'wait';
}
