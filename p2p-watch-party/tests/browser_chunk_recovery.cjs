const assert = require('node:assert/strict');
const fs = require('node:fs');
const { tab, tabs, waitFor, delay, errors } = require('./browser_rooms.cjs');
const [origin, , guestDebug, slowDebug, filename] = process.argv.slice(2);

async function main() {
    const host = await tab();
    const guest = await tab('/', origin, guestDebug);
    const slow = await tab('/', origin, slowDebug);
    const room = 'chunk-test-' + Date.now();
    await slow.read(`const send = RTCDataChannel.prototype.send;
        window.requests = []; window.blocked = true;
        RTCDataChannel.prototype.send = function(data) {
            if (typeof data === 'string') {
                const msg = JSON.parse(data);
                if (msg.type === 'REQUEST_CHUNK' && msg.index >= 38 && blocked) {
                    requests.push(msg.index);
                    return;
                }
            }
            send.call(this, data);
        }`);
    for (const [name, page] of [['host',host],['full',guest],['slow',slow]]) {
        await page.join(room,name,page === host ? 'host':'guest');
    }
    const {root} = await host.call('DOM.getDocument');
    const {nodeId} = await host.call('DOM.querySelector',{nodeId:root.nodeId, selector:'#videoFilePicker'});
    await host.call('DOM.setFileInputFiles',{nodeId,files:[filename]});
    await waitFor(() => guest.read("swarmStatsText.textContent.includes('58/58')"));
    await waitFor(() => slow.read("swarmStatsText.textContent.includes('38/58')"));
    await delay(9500);
    const repeats = await slow.read('requests.length');
    console.log('Requests held during stall', repeats);
    await slow.read('blocked=false');
    for (let i=0; i<40; i++) {
        if (await slow.read("swarmStatsText.textContent.includes('58/58')")) break;
        await delay(1000);
    }
    assert.ok(await slow.read("swarmStatsText.textContent.includes('58/58')"));
    await waitFor(() => host.read("peerTableBody.rows.length === 2 && Array.from(peerTableBody.rows).every(row => row.cells[2].textContent === '58/58')"));
    const expected = fs.readFileSync(filename).subarray(-512).toString('hex');
    for (const page of [guest, slow]) {
        await page.call('ServiceWorker.enable');
        await page.call('ServiceWorker.stopAllWorkers');
        const hex = await page.read(`(async () => {
            const response = await fetch(localVideo.currentSrc, {headers:{Range:'bytes=-512'}});
            if (response.status !== 206) throw Error('Range status ' + response.status);
            return Array.from(new Uint8Array(await response.arrayBuffer()), n => n.toString(16).padStart(2,'0')).join('');
        })()`);
        assert.equal(hex,expected);
    }
    await host.read('hostPlayback.click()',true);
    for (const page of [guest,slow]) {
        await waitFor(() => page.read('localVideo.currentTime > 0.5 && !localVideo.paused'));
        const frames = await page.read('localVideo.getVideoPlaybackQuality().totalVideoFrames');
        await waitFor(() => page.read('localVideo.getVideoPlaybackQuality().totalVideoFrames > ' + (frames+3)));
    }
    if (process.argv.includes('--soak')) {
        await host.read('localVideo.loop = true');
        for (let sample = 0; sample < 12; sample++) {
            const frameCounts = await Promise.all([guest,slow].map(p => p.read('localVideo.getVideoPlaybackQuality().totalVideoFrames')));
            await delay(10000);
            for (const [i,p] of [guest,slow].entries()) {
                const current = await p.read('localVideo.getVideoPlaybackQuality().totalVideoFrames');
                assert.ok(current > frameCounts[i] + 5, 'Guest stopped decoding during soak interval ' + sample);
            }
        }
        console.log('Both guest frame counts advanced across every 10-second sample for 120 seconds.');
    }
    console.log('Final host rows', await host.read("Array.from(peerTableBody.rows,r=>[r.cells[2].textContent,r.cells[4].textContent,r.cells[6].textContent])"));
    assert.deepEqual(errors,[]);
    console.log('Both obtained all 58 pieces, served exact suffix after worker stop, and played frames.');
}
main().catch(e => {console.error(e);process.exitCode=1}).finally(async () => {for (const page of tabs) await page.close()});
