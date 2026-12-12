export function projectHostTime(beacon, globalNow, ntpSampleCount) {
    let projectedHostTime = beacon.hostTime;
    if (beacon.state !== 'playing') return projectedHostTime;

    const rawTransitSec = (globalNow - beacon.globalTimestamp) / 1000;
    const transitDelaySec = ntpSampleCount > 0
        ? Math.min(2.0, Math.max(0, rawTransitSec))
        : 0;
    return projectedHostTime + transitDelaySec * beacon.playbackRate;
}

export function canApplyMediaState(readyState, seeking) {
    return readyState >= 3 && !seeking;
}
