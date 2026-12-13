const test = require('node:test');
const assert = require('node:assert');

// Baseline Naive Hard-Seek Controller
class NaiveHardSeekController {
    constructor() {
        this.currentTime = 0;
        this.hardSeeks = 0;
        this.playbackRate = 1.0;
    }

    tick(dt, hostTime) {
        this.currentTime += dt * this.playbackRate;
        const skew = this.currentTime - hostTime;
        // Naive logic: if drift exceeds 50ms, hard seek!
        if (Math.abs(skew) > 0.050) {
            this.currentTime = hostTime;
            this.hardSeeks++;
        }
        return { skew: this.currentTime - hostTime, rate: this.playbackRate, hardSeeks: this.hardSeeks };
    }
}

test('Adaptive Playout Controller vs Naive Hard-Seek Comparative Evaluation', async (t) => {
    const {SyncController}=await import('../public/js/sync-controller.js');
    class AdaptivePlayoutController {
        currentTime=0;
        playbackRate=1;
        hardSeeks=0;
        controller=new SyncController();
        tick(dt,hostTime) {
            this.currentTime+=dt*this.playbackRate;
            const decision=this.controller.evaluate(this.currentTime-hostTime,0.35);
            if (decision.zone==='large') {
                this.currentTime=hostTime;
                this.hardSeeks++;
                this.playbackRate=1;
            } else this.playbackRate=decision.playbackRate;
            return {skew:this.currentTime-hostTime};
        }
    }
    await t.test('Small drift scenario with clock skew: AMP achieves 0 hard seeks while Naive triggers dozens', () => {
        const naive = new NaiveHardSeekController();
        const amp = new AdaptivePlayoutController();

        // Simulate 60 seconds of video playback
        // Host has a clock running at normal speed
        // Follower device experiences small clock drift (e.g. 2000 ppm / 2ms/s drift) + random jitter
        const DURATION_SEC = 60;
        const DT = 0.1; // 100ms ticks
        let hostTime = 0;

        let naiveTotalDrift = 0;
        let ampTotalDrift = 0;

        for (let tSec = 0; tSec < DURATION_SEC; tSec += DT) {
            // Host progresses with small cumulative clock drift (2ms/s) + 15ms periodic jitter
            hostTime += DT;
            const hostProgressWithDrift = hostTime + (tSec * 0.003) + (Math.sin(tSec * 2) * 0.020);

            const naiveRes = naive.tick(DT, hostProgressWithDrift);
            const ampRes = amp.tick(DT, hostProgressWithDrift);

            naiveTotalDrift += Math.abs(naiveRes.skew);
            ampTotalDrift += Math.abs(ampRes.skew);
        }

        console.log(`\n--- 60s Playback Drift Simulation Results ---`);
        console.log(`Naive Baseline Hard Seeks: ${naive.hardSeeks} (Audio/Video stutter interruptions)`);
        console.log(`Adaptive Playout (AMP) Hard Seeks: ${amp.hardSeeks} (Smooth continuous playout)`);
        console.log(`AMP Mean Drift: ${(ampTotalDrift / (DURATION_SEC / DT) * 1000).toFixed(1)} ms`);

        // Assert AMP resulted in ZERO disruptive hard seeks for normal drift
        assert.strictEqual(amp.hardSeeks, 0, 'Adaptive Playout Controller must not trigger disruptive hard seeks on small drift');
        assert.ok(naive.hardSeeks >= 3, 'Naive approach triggers frequent disruptive seeks on drift');
    });

    await t.test('Large seek scenario: AMP safely detects major drift and performs intentional hard seek', () => {
        const amp = new AdaptivePlayoutController();
        amp.currentTime = 10.0;
        const hostTime = 45.0; // Host jumped forward 35 seconds (chapter seek)

        const res = amp.tick(0.1, hostTime);
        assert.strictEqual(amp.hardSeeks, 1, 'Major seek must trigger hard seek');
        assert.ok(Math.abs(amp.currentTime - hostTime) < 0.1);
        assert.strictEqual(amp.playbackRate, 1.0);
    });
});
