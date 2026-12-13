function createClockPong(t1, serverTime = Date.now(), sentAt = Date.now()) {
    return {
        type: 'NTP_PONG',
        t1,
        t2: serverTime,
        t3: sentAt
    };
}

module.exports = { createClockPong };
