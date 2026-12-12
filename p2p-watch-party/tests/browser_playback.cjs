const assert = require('node:assert/strict');
const { tab, tabs, waitFor, delay, errors } = require('./browser_rooms.cjs');
const [origin, , filename] = process.argv.slice(2);
const room = 'media-test-' + Date.now();
const state = "({duration:localVideo.duration,time:localVideo.currentTime, paused:localVideo.paused, ready:localVideo.readyState, frames:window.framesShown, loader:getComputedStyle(videoLoader).display, chunks:swarmStatsText.textContent, error:localVideo.error?.message})";

async function main() {
    const host = await tab();
    const guest = await tab('/', origin.replace('localhost', '127.0.0.1'), process.env.GUEST_DEBUG_URL);
    const delayed = process.argv.includes('--delay-chunks');
    if (delayed) {
        await guest.read(`const rtcSend = RTCDataChannel.prototype.send;
            window.releaseRequests = [];
            RTCDataChannel.prototype.send = function(data) {
                if (window.releaseRequests && typeof data === 'string' && JSON.parse(data).type === 'REQUEST_CHUNK') {
                    releaseRequests.push(() => rtcSend.call(this, data));
                } else rtcSend.call(this, data);
            }`);
    }
    await host.join(room, 'Host', 'host');
    await guest.join(room, 'Guest', 'guest');
    await waitFor(() => host.read("peerTableBody.textContent.includes('Active')"));
    for (const page of [host, guest]) {
        await page.read("window.framesShown = 0; localVideo.requestVideoFrameCallback(function frame(){framesShown++;localVideo.requestVideoFrameCallback(frame)})");
    }
    await host.call('Page.bringToFront');
    const {root} = await host.call('DOM.getDocument');
    const {nodeId} = await host.call('DOM.querySelector', {nodeId:root.nodeId,selector:'#videoFilePicker'});
    await host.call('DOM.setFileInputFiles', {nodeId, files:[filename]});
    try {
        await waitFor(() => host.read('localVideo.readyState >= 3'));
        if (delayed) {
            await waitFor(() => guest.read('releaseRequests.length > 0'));
            await delay(16000);
        }
        const button = await host.read("!!document.getElementById('hostPlayback')");
        if (button) await host.read('hostPlayback.click()', true);
        else await host.read('localVideo.play()', true);
        await guest.call('Page.bringToFront');
        if (delayed) {
            await waitFor(() => guest.read('releaseRequests.length > 0'));
            await delay(500);
            assert.equal(await guest.read('window.framesShown'), 0);
            assert.equal(await guest.read('localVideo.currentTime'), 0);
            await guest.read('const queued=releaseRequests;window.releaseRequests=null;queued.forEach(send=>send())');
            await waitFor(() => guest.read('localVideo.readyState >= 3'));
        }
        await waitFor(() => guest.read('window.framesShown >= 5'));
        const before = await guest.read(state);
        await delay(800);
        const after = await guest.read(state);
        console.log('Guest playing', before, after);
        assert.ok(after.frames > before.frames && after.time > before.time);
        assert.equal(after.loader, 'none');
        if (button) {
            assert.match(await host.read('hostPlayback.textContent'), /Pause/);
            await host.read('hostPlayback.click()', true);
            assert.match(await host.read('hostPlayback.textContent'), /Play/);
        } else await host.read('localVideo.pause()');
        await waitFor(() => guest.read('localVideo.paused'));
        const paused = await guest.read('localVideo.currentTime');
        await delay(500);
        assert.ok(Math.abs(await guest.read('localVideo.currentTime') - paused) < 0.05);
        if (button) await host.read('hostPlayback.click()', true);
        else await host.read('localVideo.play()', true);
        await waitFor(() => guest.read('!localVideo.paused && localVideo.currentTime > ' + (paused + 0.2)));
        if (await host.read('localVideo.duration < 8')) {
            await waitFor(() => host.read('localVideo.ended'));
            assert.match(await host.read('hostPlayback.textContent'), /Play/);
        }
        assert.deepEqual(errors, []);
    } finally {
        for (const p of [host,guest]) console.log(await p.read(state));
    }
}
main().catch(e => { console.error(e); process.exitCode=1; }).finally(async () => {
    for (const t of tabs) await t.close();
});
