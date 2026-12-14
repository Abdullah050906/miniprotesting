const {fork}=require('node:child_process');
const {randomBytes}=require('node:crypto');

// Random per launch, shared over process inheritance only. No secret in
// command lines, browser assets, temporary files or the app database.
function launchRelay(origin) {
    const secret=randomBytes(32).toString('base64url');
    const child=fork(require.resolve('./media-relay'),[],{windowsHide:true,env:{
        SystemRoot:process.env.SystemRoot, WATCH_RELAY_SECRET:secret,
        WATCH_APP_ORIGIN:origin, WATCH_RELAY_PORT:'0'
    }});
    return new Promise((resolve,reject)=>{
        const timeout=setTimeout(()=>{child.kill();reject(Error('Relay startup timeout'))},10000);
        child.once('error',reject);
        child.once('exit',()=>{clearTimeout(timeout);reject(Error('Relay stopped during startup'))});
        child.once('message',({port})=>{
            clearTimeout(timeout);
            resolve({secret,child,port});
        });
    });
}
module.exports={launchRelay};
