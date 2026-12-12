const assert = require('node:assert/strict');
const { tab, tabs, waitFor, delay, errors } = require('./browser_rooms.cjs');
const [origin, , guestDebug, lateDebug, videoFile] = process.argv.slice(2);
const room = 'late-join-' + Date.now();

async function main() {
    const host = await tab();
    const guest = await tab('/', origin, guestDebug);
    const late = await tab('/', origin, lateDebug);
    // Hold a reference to the real connection for a transient ICE notification test.
    await guest.read(`window.links = []; window.RTCPeerConnection = class extends RTCPeerConnection {
        constructor(...args) { super(...args); links.push(this); }
    }`);
    await host.join(room, 'Host', 'host');
    await guest.join(room, 'First guest', 'guest');
    const trackFrames = p => p.read(`window.presented = 0;
        localVideo.requestVideoFrameCallback(function next() {
            presented++; localVideo.requestVideoFrameCallback(next);
        })`);
    await trackFrames(guest);
    const {root} = await host.call('DOM.getDocument');
    const {nodeId} = await host.call('DOM.querySelector', {nodeId:root.nodeId, selector:'#videoFilePicker'});
    await host.call('DOM.setFileInputFiles', {nodeId, files:[videoFile]});
    await waitFor(() => guest.read('localVideo.readyState >= 3'));
    await host.read('hostPlayback.click()', true);
    await waitFor(() => guest.read('presented > 3'));
    for (let retry = 0; retry < 2; retry++) {
        await late.join(room, 'Retry guest', 'guest');
        await waitFor(() => late.read('peerTableBody.rows.length === 2'));
        await late.read('leaveRoomBtn.click()', true);
        await waitFor(() => late.read("!roomSetupModal.classList.contains('hidden')"));
        await waitFor(async () => (await guest.rows()).length === 1);
    }
    await late.join(room, 'Retry guest', 'guest');
    await trackFrames(late);
    await waitFor(() => late.read('presented > 3'));
    while (await host.read('localVideo.currentTime < 10')) {
        await delay(300);
        if (await host.read('localVideo.paused')) throw Error('Host paused before 10 s');
    }
    for (const p of [guest, late]) {
        const frames = await p.read('presented');
        await waitFor(() => p.read('localVideo.currentTime > 12 && presented > ' + (frames + 2)));
        console.log('Guest at', await p.read('localVideo.currentTime'), 'seconds, frames', await p.read('presented'));
    }
    const survived = await guest.read(`const pc = links[0];
        Object.defineProperty(pc, 'iceConnectionState', {configurable:true,value:'disconnected'});
        pc.dispatchEvent(new Event('iceconnectionstatechange'));
        delete pc.iceConnectionState;
        pc.connectionState !== 'closed'`);
    assert.ok(survived, 'A temporary ICE notification closed the live host connection');
    // Ask the application's failure handler to restart ICE and check that the
    // browsers really negotiate new ICE credentials over the signaling socket.
    await guest.read(`window.initialIce = pc.localDescription.sdp.match(/a=ice-ufrag:(.+)/)[1];
        Object.defineProperty(pc, 'iceConnectionState', {configurable:true,value:'failed'});
        pc.dispatchEvent(new Event('iceconnectionstatechange'));
        delete pc.iceConnectionState;`);
    await waitFor(() => guest.read(`pc.signalingState === 'stable' &&
        pc.localDescription.sdp.match(/a=ice-ufrag:(.+)/)[1] !== initialIce &&
        ['connected','completed'].includes(pc.iceConnectionState)`));
    console.log('ICE restarted with new credentials');
    await host.read('localVideo.pause()');
    await waitFor(() => guest.read('localVideo.paused'));
    await host.read('localVideo.play()', true);
    await waitFor(() => guest.read('!localVideo.paused'));
    assert.deepEqual(errors, []);
}
main().catch(e => {console.error(e); process.exitCode=1}).finally(async () => {
    for (const p of tabs) await p.close();
});
