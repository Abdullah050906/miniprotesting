function createClockPong(t1, serverTime = Date.now()) {
    return {
        type: 'NTP_PONG',
        t1,
        t2: serverTime
    };
}

module.exports = { createClockPong };
