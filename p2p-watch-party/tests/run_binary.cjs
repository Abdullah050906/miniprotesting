const dbDir=require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'watch-test-'));
process.env.WATCH_DB=require('node:path').join(dbDir,'rooms.sqlite');
// Launch two disposable local Chrome profiles. CHROME_PATH overrides Windows default.
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {once} = require('node:events');
const {setTimeout:delay} = require('node:timers/promises');
let relayChild;
const {server,wss,database,configureRelay} = require(process.env.TEST_SERVER_PATH || '../server/index');
const browsers = [];
async function chrome() {
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bulk-test-'));
    const proc = spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
        ['--user-data-dir=' + dir, '--remote-debugging-port=0','--headless=new','--no-first-run',
         '--disable-background-timer-throttling','--disable-renderer-backgrounding','about:blank'],
        {windowsHide:true, stdio:'ignore'});
    proc.on('error', console.error);
    const browser = {dir,proc};
    browsers.push(browser);
    const file = path.join(dir,'DevToolsActivePort');
    for (let i=0;i<150;i++) {
        if (fs.existsSync(file)) {
            let port;
            try { port=fs.readFileSync(file,'utf8').split(/\s/)[0]; }
            catch(error) {
                if (!['EBUSY','ENOENT'].includes(error.code)) throw error;
                await delay(100);
                continue;
            }
            if (!/^\d+$/.test(port)) { await delay(100); continue; }
            const url = 'http://127.0.0.1:' + port;
            const version = await (await fetch(url+'/json/version')).json();
            console.log(version.Browser, url);
            browser.ws = version.webSocketDebuggerUrl;
            return url;
        }
        await delay(100);
    }
    throw Error('Chrome startup failed');
}
async function main() {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const fallback = process.argv.includes('--fallback');
    const target = (fallback || process.argv.includes('--join')) ? process.env.JOIN_ORIGIN :
        process.argv.includes('--progressive') && process.env.PLAYBACK_ORIGIN;
    const origin=target || 'http://127.0.0.1:'+server.address().port;
    if (fallback && !target) {
        const {launchRelay}=require('../server/launch-relay');
        const relay=await launchRelay(origin);
        relayChild=relay.child;
        configureRelay('ws://127.0.0.1:'+relay.port,relay.secret);
    }
    const args = [origin, await chrome(), await chrome()];
    const suite=['fallback','join','overflow','network','recovery','performance','soak','startup','progressive','sync','large','eight','swarm'].find(s=>process.argv.includes('--'+s));
    if (suite==='performance') args.push(process.env.TEST_MB||'100',...browsers.map(b=>b.proc.pid));
    if (suite==='overflow') args.push(await chrome());
    if (suite==='swarm') args.push(await chrome(),await chrome());
    const tests=suite ? ['browser_'+suite+'.cjs'] : ['browser_binary.cjs','browser_rooms.cjs'];
    for (const test of tests) {
        const child = spawn(process.execPath,[path.join(__dirname,test),...args],
            {stdio:'inherit',windowsHide:true,timeout:['soak','performance'].includes(suite)?2100000:420000});
        const [code] = await once(child,'exit');
        if (code !== 0) process.exitCode = 1;
        if (suite==='sync' && code===0) {
            const assert=require('node:assert/strict');
            const events=database.db.prepare('SELECT kind,body FROM events ORDER BY ordinal').all();
            const controls=events.filter(e=>e.kind==='PLAY_CONTROL').map(e=>JSON.parse(e.body));
            const media=JSON.parse(events.find(e=>e.kind==='MEDIA_ACTIVE').body);
            assert.match(media.digest,/^[a-f0-9]{64}$/);
            for (const action of ['play','pause','seek','snapshot'])
                assert.ok(controls.some(d=>d.action===action && d.mediaId===media.mediaId),action);
            assert.ok(controls.every((d,i)=>i===0 || d.sequence>controls[i-1].sequence));
            assert.ok(events.every(e=>e.body.length<1024 && !/sdp|inviteToken|resumeToken/.test(e.body)));
            assert.ok(database.writes>0);
            console.log('Committed controls',controls.length,'diagnostic rows written',database.writes);
        }
    }
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
    for (const {ws,dir,proc} of browsers) {
        if (ws && proc.exitCode === null) {
            const client = new WebSocket(ws);
            client.onopen = () => client.send(JSON.stringify({id:1,method:'Browser.close'}));
            await Promise.race([once(proc,'exit'),delay(10000,undefined,{ref:false})]);
            client.close();
        }
        if (proc.exitCode === null && proc.pid) proc.kill();
        // Windows can hold the media cache open after Chrome exits.
        try {
            await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:300});
        } catch (error) {
            console.warn('Temporary Chrome profile cleanup failed',dir,error.code);
            process.exitCode=1;
        }
    }
    if (relayChild?.connected) relayChild.disconnect();
    wss.close(()=>fs.rmSync(dbDir,{recursive:true,force:true}));
    server.close();
});
