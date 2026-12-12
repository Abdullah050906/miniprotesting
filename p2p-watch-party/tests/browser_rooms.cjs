/* Run against an empty test server and a dedicated Chrome debugging session. */
const assert = require('node:assert/strict');
const [origin, debuggerUrl] = process.argv.slice(2);
const tabs = [];
const errors = [];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(check) {
    for (let i = 0; i < 80; i++) {
        if (await check()) return;
        await delay(100);
    }
    throw Error('Timed out: ' + check);
}
async function tab(path = '/', pageOrigin = origin, debug = debuggerUrl) {
    const target = await (await fetch(debug + '/json/new?about:blank', {method:'PUT'})).json();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise(resolve => ws.onopen = resolve);
    let welcomed = false;
    const pending = new Map();
    let seq = 0;
    ws.onmessage = ({data}) => {
        const m = JSON.parse(data);
        if (m.method === "Network.webSocketFrameReceived" && m.params.response.payloadData.includes('"WELCOME"')) welcomed = true;
        if (m.id) pending.get(m.id)?.(m);
        if (m.method === 'Runtime.exceptionThrown' || (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') || (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error')) errors.push(m.params);
    };
    async function call(method, params = {}) {
        const id = ++seq;
        const reply = new Promise(resolve => pending.set(id, resolve));
        ws.send(JSON.stringify({id, method, params}));
        const m = await reply;
        pending.delete(id);
        if (m.error) throw Error(m.error.message);
        return m.result;
    }
    const page = {
        call,
        async read(expression, userGesture = false) {
            const r = await call('Runtime.evaluate', {expression, userGesture, awaitPromise:true, returnByValue:true});
            if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
            return r.result.value;
        },
        async navigate() {
            welcomed = false;
            await call('Page.navigate', {url:pageOrigin + path});
            await waitFor(() => welcomed);
            await waitFor(() => page.read("typeof document.querySelector('#hostBtn')?.onclick === 'function'"));
        },
        async join(room, name, role) {
            await page.read('roomIdInput.value=' + JSON.stringify(room) + ';displayNameInput.value=' + JSON.stringify(name) + ';document.getElementById(' + JSON.stringify(role + 'Btn') + ').click()', true);
            await waitFor(() => welcomed);
            await waitFor(() => page.read("roomDisplay.textContent.includes('(')"));
            return page.read('roomDisplay.textContent');
        },
        rows: () => page.read("Array.from(document.querySelectorAll('#peerTableBody tr'),r=>r.cells[0].textContent)"),
        async close() {
            if (!ws || ws.readyState !== 1) return;
            ws.close();
            await fetch(debug + '/json/close/' + target.id);
        }
    };
    tabs.push(page);
    await call('Runtime.enable');
    await call('Log.enable');
    await call('Network.enable');
    await call('Page.enable');
    await page.navigate();
    return page;
}
async function main() {
    const status = async () => (await (await fetch(origin + '/api/status')).json()).rooms;
    assert.equal((await status()).length, 0);
    const a = await tab(), b = await tab('/?room=MiXeD'), c = await tab(), d = await tab();
    assert.match(await a.read('document.title'), /Watch Party/);
    assert.equal(await b.read('roomIdInput.value'), 'MiXeD');
    console.log('Host', await a.join(' Mixed ', 'Alice', 'host'));
    console.log('Guest', await b.join('MiXeD', 'Bob', 'guest'));
    console.log('Guest', await c.join('mixed', 'Guest <b>Two</b>', 'guest'));
    console.log('Empty room and name', await d.join('', '', 'guest'));
    await waitFor(async () => (await a.rows()).length === 2);
    assert.deepEqual(await a.rows(), ['Bob (guest)', 'Guest <b>Two</b> (guest)']);
    assert.deepEqual(await d.rows(), []);
    assert.deepEqual((await status()).map(r => [r.roomId, r.peerCount]), [['mixed', 3], ['alpha-room', 1]]);
    console.log('Rosters', await a.rows(), await b.rows(), await d.rows(), await status());
    await b.navigate();
    await waitFor(async () => (await a.rows()).length === 1);
    assert.equal(await b.read("document.querySelector('#roomSetupModal').classList.contains('hidden')"), false);
    assert.equal(await b.join('mixed', 'Bob', 'host'), 'Room: mixed (Guest)');
    assert.equal(await b.read("hostControls.classList.contains('hidden')"), true);
    await b.navigate();
    assert.equal(await b.join('   ', '   ', 'guest'), 'Room: alpha-room (Guest)');
    await waitFor(async () => (await d.rows()).includes('Guest (guest)'));
    await a.close();
    await waitFor(async () => (await c.rows()).length === 0);
    assert.equal(await c.read('roomDisplay.textContent'), 'Room: mixed (Host - Promoted)');
    assert.equal(await c.read("!hostControls.classList.contains('hidden')"), true);
    console.log('After host closes', await c.read('roomDisplay.textContent'), await c.read("!hostControls.classList.contains('hidden')"));
    for (const t of tabs) await t.close();
    await waitFor(async () => (await status()).length === 0);
    assert.deepEqual(errors, []);
    console.log('Cleanup passed. Browser errors', JSON.stringify(errors));
}
module.exports = { tab, tabs, waitFor, delay, errors };
if (require.main === module) main().catch(e => {console.error(e);process.exitCode=1}).finally(async () => {for (const t of tabs) await t.close()});
