// Optional public demo. Each Cloudflare tunnel forwards to a different
// loopback listener. The media relay runs in its own child process.
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const path=require('node:path');
const {launchRelay}=require('./launch-relay');
process.env.WATCH_DB ||= path.join(__dirname,'../data/public.sqlite');
const {server,configureRelay,shutdown}=require('./index');
const children=[];
let stopping=false;

function stop(error) {
    if (stopping) return;
    stopping=true;
    if (error) { console.error(error.message);process.exitCode=1; }
    for (const proc of children) {
        if (proc.connected) proc.disconnect();
        else if (proc.exitCode===null && proc.pid) proc.kill();
    }
    shutdown();
}
function tunnel(port,label) {
    const proc=spawn('cloudflared',['tunnel','--no-autoupdate','--protocol','http2',
        '--url','http://127.0.0.1:'+port],{windowsHide:true,stdio:['ignore','ignore','pipe']});
    children.push(proc);
    return new Promise((resolve,reject)=>{
        let log='',registered=false;
        const timer=setTimeout(()=>reject(Error(label+' Cloudflare tunnel did not register')),45000);
        proc.once('error',error=>{clearTimeout(timer);reject(error)});
        proc.once('exit',()=>{
            clearTimeout(timer);
            const error=Error(label+' tunnel stopped');
            reject(error);
            stop(error);
        });
        proc.stderr.on('data',chunk=>{
            const lines=chunk.toString();
            if (registered) {
                if (lines.includes('Registered tunnel connection')) console.log(label+' tunnel reconnected');
                if (lines.includes('Lost connection with the edge')) console.warn(label+' tunnel disconnected');
                return;
            }
            log=(log+lines).slice(-16384);
            const url=log.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i)?.[0];
            if (url && log.includes('Registered tunnel connection')) {
                registered=true;
                clearTimeout(timer);
                resolve(url);
            }
        });
    });
}
// Registration can precede publication of the public DNS records by
// several minutes. Never print a shareable link on registration alone.
async function waitForPublic(url,room) {
    const until=Date.now()+360000;
    while (!stopping && Date.now()<until) {
        try {
            const response=await fetch(url,{signal:AbortSignal.timeout(5000),redirect:'error'});
            if (response.status===200 && (!room || (await response.json()).status==='online')) return;
        } catch (error) {
            if (error.name!=='TypeError' && error.name!=='TimeoutError') throw error;
        }
        await new Promise(resolve=>setTimeout(resolve,5000));
    }
    throw Error('Cloudflare public HTTPS check failed');
}
async function start() {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const origin=await tunnel(server.address().port,'Room');
    const relay=await launchRelay(origin);
    children.push(relay.child);
    relay.child.once('exit',()=>stop(Error('Media process stopped')));
    const media=await tunnel(relay.port,'Media');
    configureRelay(media.replace('https:', 'wss:'),relay.secret);
    console.log('Checking public HTTPS and DNS for both tunnels...');
    await Promise.all([waitForPublic(origin+'/api/status',true),waitForPublic(media+'/health',false)]);
    console.log('Room URL',origin);
    console.log('Media relay ready on separate tunnel',media);
}
process.once('SIGINT',()=>stop());
process.once('SIGTERM',()=>stop());
start().catch(stop);
