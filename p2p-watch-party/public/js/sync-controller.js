// All timestamps are milliseconds on the estimated server clock. Positions are seconds.
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const median = values => {
    const sorted = [...values].sort((a,b) => a-b);
    const mid = Math.floor(sorted.length/2);
    return (sorted[mid] + sorted[sorted.length-1-mid])/2;
};

export class RoomClock {
    constructor() {
        this.reset();
    }

    reset() {
        this.pending = new Set();
        this.samples = [];
        this.offset = 0;
        this.rtt = 0;
        this.last = -Infinity;
    }

    ping(now) {
        if (now - this.last > 45000 && this.samples.length) this.reset();
        this.pending.add(now);
        if (this.pending.size > 8) this.pending.delete(this.pending.values().next().value);
        return {type:'NTP_PING', t1:now};
    }

    pong({t1,t2,t3}, t4) {
        if (!this.pending.delete(t1) || t1 <= this.last ||
            ![t1,t2,t3,t4].every(Number.isFinite) || t4 < t1 || t3 < t2 || t4-t1 > 3000) return false;
        const rtt = (t4-t1)-(t3-t2);
        const offset = ((t2-t1)+(t3-t4))/2;
        if (rtt < 0 || rtt > 2000 || !Number.isFinite(offset)) return false;
        if (this.samples.length >= 3 && (rtt > Math.max(150, this.rtt*4) ||
            Math.abs(offset-this.offset) > Math.max(100,this.rtt))) return false;
        this.last = t1;
        this.samples.push({rtt,offset});
        if (this.samples.length > 9) this.samples.shift();
        const best = [...this.samples].sort((a,b)=>a.rtt-b.rtt).slice(0,5);
        this.offset = median(best.map(s=>s.offset));
        this.rtt = median(best.map(s=>s.rtt));
        return true;
    }
}

export function projectedPosition(frame, now, duration = Infinity) {
    const elapsed = frame.state === 'playing' ? clamp(now-frame.sentAt,0,2000)/1000 : 0;
    return Math.min(duration, frame.position + elapsed * frame.rate);
}

export class SyncController {
    constructor({deadbandThresholdS=0.03, hardSeekThresholdS=1, maxRateDeviation=0.08}={}) {
        this.deadband = deadbandThresholdS;
        this.threshold = hardSeekThresholdS;
        this.limit = Math.min(0.08,maxRateDeviation);
        this.reset();
    }

    reset(context) {
        this.context = context;
        this.frame = null;
        this.pending = null;
        this.lastSeek = -Infinity;
        this.resetFilter();
    }

    resetFilter() {
        this.errors = [];
        this.locked = false;
    }

    accept(msg, sender, now, reliable) {
        const c = this.context;
        if (!c?.hostId || !c.roomId || !Number.isSafeInteger(c.hostEpoch) || c.hostEpoch < 1 || !c.mediaId || sender !== c.hostId || !msg ||
            msg.version !== 1 || msg.roomId !== c.roomId || msg.hostEpoch !== c.hostEpoch ||
            msg.mediaId !== c.mediaId || !Number.isSafeInteger(msg.sequence) ||
            msg.sequence <= (this.frame?.sequence ?? 0) ||
            !Number.isSafeInteger(msg.revision) || msg.revision < 0 ||
            !Number.isFinite(msg.sentAt) || !Number.isFinite(now) ||
            now-msg.sentAt > 2000 || msg.sentAt-now > 250 ||
            !Number.isFinite(msg.position) || msg.position < 0 ||
            !Number.isFinite(msg.rate) || msg.rate <= 0 || msg.rate > 16 ||
            !['playing','paused'].includes(msg.state)) return false;
        if (reliable) {
            if (msg.type !== 'PLAY_CONTROL' || !['play','pause','seek','snapshot'].includes(msg.action) ||
                (msg.action === 'play' && msg.state !== 'playing') ||
                (msg.action === 'pause' && msg.state !== 'paused') ||
                msg.revision < (this.frame?.revision ?? 0) ||
                (msg.action !== 'snapshot' && msg.revision === this.frame?.revision)) return false;
            // A refresh of the same revision is not another seek. Keep any
            // unconsumed command (e.g. a seek that is waiting for metadata).
            if (msg.action==='snapshot' && msg.revision===this.frame?.revision &&
                msg.state===this.frame.state) {
                this.frame=msg;
                return true;
            }
            // A start arriving while a seek is blocked must retain its target.
            this.pending = msg.action === 'play' && this.pending ? 'snapshot' : msg.action;
            this.resetFilter();
        } else if (msg.type !== 'SYNC_BEACON' || msg.revision !== this.frame?.revision ||
            msg.state !== this.frame.state) return false;
        this.frame = msg;
        return true;
    }

    evaluate(skew, gain = this.limit/this.threshold) {
        const abs = Math.abs(skew);
        if (abs < this.deadband) return {zone:'sync',playbackRate:1,status:'In sync'};
        const large = abs > this.threshold;
        const adjustment = Math.min(this.limit, abs*gain);
        return {zone:large?'large':skew<0?'stretch':'compress',
            playbackRate:1-Math.sign(skew)*adjustment, status:skew<0?'Catching up':'Slowing down'};
    }

    step({now, position, duration, paused, seeking, buffering, activation, targetReady, starvation=false, decoderLate=false}) {
        const frame = this.frame;
        const idle = status => ({status,playbackRate:1});
        if (!frame || now-frame.sentAt>2000 || frame.sentAt-now>250) return idle('Waiting for host');
        const target = projectedPosition(frame,now,duration);
        const skew = position-target;
        const stopped = frame.state === 'paused';
        const base=clamp(frame.rate,1-this.limit,1+this.limit);
        const hold = status => ({...idle(status),pause:stopped && !paused});
        if (seeking || buffering || activation || !Number.isFinite(duration) || !Number.isFinite(position)) {
            this.resetFilter();
            return hold(activation?'Enable playback':seeking?'Seeking':starvation?'Network starvation':'Buffering');
        }
        const action = this.pending;
        this.pending = null;
        // Explicit timeline changes may request a new range. Automatic seeks require buffered data.
        const atEnd = stopped && target === duration && position < duration;
        if (action && (atEnd || Math.abs(skew) >= this.deadband) &&
            (action === 'seek' || action === 'snapshot' || stopped)) {
            this.lastSeek = now;
            return {...hold('Aligning'), seek:target, corrective:false};
        }
        if (stopped) return hold('Paused');
        if (paused) return {...idle('Starting'),play:true};
        if (starvation || decoderLate) {
            this.resetFilter();
            return {...idle(starvation?'Network starvation':'Frame delay'),skew};
        }
        this.errors.push(skew);
        if (this.errors.length > 3) this.errors.shift();
        const filtered = median(this.errors);
        if (Math.abs(skew)<this.deadband || Math.abs(filtered)<this.deadband ||
            Math.sign(filtered)!==Math.sign(skew) || (this.locked && Math.abs(filtered)<this.deadband+0.01)) {
            this.locked = true;
            this.errors = [];
            return {status:'In sync',playbackRate:base,skew};
        }
        this.locked = false;
        if (Math.abs(skew)>this.threshold && Math.abs(filtered)>this.threshold &&
            this.errors.length>=2 && targetReady && now-this.lastSeek>=3000) {
            this.lastSeek = now;
            this.resetFilter();
            return {...idle('Resynchronizing'),seek:target,corrective:true,skew};
        }
        // Gain of 0.35/s gives useful convergence at small errors; saturate at +/-8%.
        const result=this.evaluate(filtered,0.35);
        return {skew,...result,playbackRate:clamp(base+(result.playbackRate-1),1-this.limit,1+this.limit)};
    }
}
