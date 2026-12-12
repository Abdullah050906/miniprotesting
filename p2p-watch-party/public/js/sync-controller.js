export class SyncController {
    constructor(config) {
        this.deadbandThresholdS = config.deadbandThresholdS;
        this.hardSeekThresholdS = config.hardSeekThresholdS;
        this.maxRateDeviation = config.maxRateDeviation;
    }

    evaluate(skewSec) {
        const absSkewSec = Math.abs(skewSec);
        if (absSkewSec <= this.deadbandThresholdS) {
            return { zone: 'sync', playbackRate: 1.0, status: 'In Sync (Locked)' };
        }
        if (absSkewSec > this.hardSeekThresholdS) {
            return {
                zone: 'large',
                playbackRate: skewSec < 0
                    ? 1.0 + this.maxRateDeviation
                    : 1.0 - this.maxRateDeviation,
                status: skewSec < 0 ? 'Catching Up' : 'Slowing Down'
            };
        }

        const adjustment = Math.min(
            this.maxRateDeviation,
            Math.max(0.015, (absSkewSec / this.hardSeekThresholdS) * this.maxRateDeviation)
        );
        return skewSec < 0
            ? { zone: 'stretch', playbackRate: 1.0 + adjustment, status: 'Stretching' }
            : { zone: 'compress', playbackRate: 1.0 - adjustment, status: 'Compressing' };
    }
}
