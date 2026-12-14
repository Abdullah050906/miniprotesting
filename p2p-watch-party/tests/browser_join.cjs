// Two disposable Chrome processes. JOIN_ORIGIN can point at the public app.
const assert = require('node:assert/strict');
const {tab, tabs, waitFor, delay, errors} = require('./browser_rooms.cjs');
const [origin, hostDebug, guestDebug] = process.argv.slice(2);
const room = 'join-check-' + Date.now();
const state = () => Promise.all(tabs.map(page => page.read(
    '[roomDisplay.textContent,roomError.textContent,roomSocket.readyState,guestBtn.disabled,peerTableBody.innerText.slice(0,150)]')));
const ready = page => page.read("peerTableBody.textContent.includes('open / control open')");
async function main() {
    assert.notEqual(hostDebug, guestDebug);
    const host = await tab();
    if (process.env.CHECK_RELAY) {
        const result = await host.read(`(async () => {
            const {createIceServersConfig} = await import('/js/peer-manager.js');
            const pc = new RTCPeerConnection({...createIceServersConfig(),iceTransportPolicy:'relay'});
            const report = {relays:0, errors:[]};
            const done = new Promise(resolve => {
                pc.onicecandidate = ({candidate}) => {
                    if (!candidate) resolve();
                    else if (candidate.type === 'relay') report.relays++;
                };
                pc.onicecandidateerror = e => report.errors.push(e.errorCode);
                setTimeout(resolve,22000);
            });
            pc.createDataChannel('test');
            await pc.setLocalDescription(await pc.createOffer());
            await done;
            report.state = pc.iceGatheringState;
            pc.close();
            return report;
        })()`);
        console.log('Configured relay candidate check',result);
        assert.ok(result.relays>0, 'No candidate from the configured TURN service');
    }
    await host.read("roomIdInput.value=" + JSON.stringify(room) + ";displayNameInput.value='Source'");
    await host.click('hostBtn');
    await waitFor(() => host.read("roomDisplay.textContent.includes('(Host)')"));
    await host.denyClipboardWrite();
    await host.click('copyRoomBtn');
    await waitFor(() => host.read("inviteLink.value.includes('#invite=')"));
    const invite = await host.read('inviteLink.value');
    await host.click('closeInviteBtn');
    const guest = await tab(invite, origin, guestDebug);
    assert.equal(await guest.read('roomIdInput.value'),room);
    await guest.read(`displayNameInput.value='Receiver';window.sameDocument=true;
        window.originalLink=location.href;
        window.RTCPeerConnection=class extends RTCPeerConnection {
            constructor(...args) { super(...args); window.peer=this; }
        };
        history.replaceState(null,'','#invite=invalid')`);
    await guest.click('guestBtn');
    await waitFor(() => guest.read("roomError.textContent.includes('valid invite') && !guestBtn.disabled"));
    assert.deepEqual(await host.rows(),[]);
    // Interrupt the first valid submission before it reaches the server.
    // Subsequent sockets use the unmodified native send implementation.
    const beforeJoin = guest.identity();
    await guest.read(`history.replaceState(null,'',originalLink);
        roomSocket.send = function(data) {
            if (JSON.parse(data).type === 'JOIN_ROOM') return this.close();
            return WebSocket.prototype.send.call(this,data);
        }; void 0`);
    await guest.click('guestBtn');
    await waitFor(() => guest.read("roomDisplay.textContent.includes('(Guest)')"));
    await waitFor(() => ready(guest));
    await waitFor(() => ready(host));
    assert.notEqual(guest.identity(),beforeJoin);
    console.log('Invalid invite denied. Interrupted guest submission recovered, channels open', await state());
    if (process.env.MP4_FIXTURES) {
        await guest.read(`window.framesShown=0;
            localVideo.requestVideoFrameCallback(function count(){
                framesShown++; localVideo.requestVideoFrameCallback(count);
            })`);
        const {root} = await host.call('DOM.getDocument');
        const {nodeId} = await host.call('DOM.querySelector',{nodeId:root.nodeId,selector:'#videoFilePicker'});
        const fixture = require('node:path').join(process.env.MP4_FIXTURES,'watch-48.mp4');
        await host.call('DOM.setFileInputFiles',{nodeId,files:[fixture]});
        await waitFor(() => host.read('localVideo.readyState>=3'));
        await host.read('hostPlayback.click()',true);
        await waitFor(() => guest.read('framesShown>8 && !localVideo.paused'));
    }
    const first = guest.identity();
    const offline = value => guest.call('Network.emulateNetworkConditions',
        {offline:value,latency:0,downloadThroughput:-1,uploadThroughput:-1});
    const start = Date.now();
    assert.deepEqual(errors,[]);
    await offline(true);
    await guest.read('roomSocket.close()');
    await waitFor(async () => (await host.rows()).length === 0);
    await delay(16500);
    console.log('During guest outage',await state());
    assert.equal(guest.identity(),first);
    const held = await guest.read('window.framesShown');
    const expected = errors.splice(0);
    assert.ok(expected.every(e => e.entry?.text?.includes('WebSocket connection')), 'Unexpected browser error while offline');
    await offline(false);
    await waitFor(() => guest.identity() !== first && guest.read("roomDisplay.textContent.includes('(Guest)')"));
    console.log('Rejoined after',Date.now()-start,'ms');
    assert.equal(await guest.read('window.sameDocument'), true);
    await waitFor(() => ready(guest));
    await waitFor(() => ready(host));
    // Progress updates may append a buffered duration to a member's name.
    const participants = async page => (await page.rows()).map(s=>s.split(' - ')[0]);
    assert.deepEqual(await participants(host),['Receiver (guest)']);
    assert.deepEqual(await participants(guest),['Source (host)']);
    await guest.read("chatInput.value='after reconnect'");
    await guest.click('sendChatBtn');
    await waitFor(() => host.read("chatMessages.textContent.includes('after reconnect')"));
    console.log('Recovered, chat received',await state());
    if (process.env.MP4_FIXTURES) {
        await waitFor(() => guest.read('!localVideo.paused && framesShown>'+ (held+24)));
        await waitFor(async () => {
            const [h,g] = await Promise.all([host,guest].map(p=>p.read('localVideo.currentTime')));
            return h>15 && Math.abs(h-g)<0.5;
        });
        console.log('Frames before and after recovery',held,await guest.read('framesShown'),
            'positions', await Promise.all([host,guest].map(p=>p.read('localVideo.currentTime'))));
    }
    // Drop the guest's data transport but keep both signaling sockets.
    const joinedId = guest.identity();
    const restart = Date.now();
    await guest.read('window.dropped=peer; peer.close()');
    await waitFor(() => guest.read("peer!==dropped && peer.connectionState==='connected'"));
    await waitFor(() => ready(guest));
    await waitFor(() => ready(host));
    assert.equal(guest.identity(),joinedId);
    assert.deepEqual(await participants(host),['Receiver (guest)']);
    console.log('Peer-only disconnect recovered in',Date.now()-restart,'ms');
    for (const p of [guest,host]) {
        await p.click('leaveRoomBtn');
        await waitFor(() => p.read("document.getElementById('roomSetupModal')?.classList.contains('hidden')===false"));
    }
    assert.deepEqual(errors,[]);
}
main().catch(async e => {
    console.error(e,await state().catch(()=>[]),errors.map(e=>e.exceptionDetails?.text || e.entry?.text?.split(':')[0]).slice(-8));
    process.exitCode=1;
}).finally(async()=>{for(const p of tabs)await p.close()});
