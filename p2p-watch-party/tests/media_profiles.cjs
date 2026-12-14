// Generate additional profiles and inspect actual packets with FFmpeg.
// Usage: MP4_FIXTURES=<benchmark dir> node tests/media_profiles.cjs --generate
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {execFileSync}=require('child_process');
const root=process.env.MP4_FIXTURES;
const ff=(...args)=>execFileSync(process.env.FFMPEG_PATH||'ffmpeg',
    ['-loglevel','error','-n',...args],{windowsHide:true,encoding:'utf8',maxBuffer:32*1024**2});
const filename=name=>path.join(root,name+'.mp4');
if(process.argv.includes('--generate')){
    for(const [name,dimensions,rate,seconds,kbps,gop] of [
        ['hd','1920x1080',30,66,14000,150],
        ['minute','640x360',24,60,1500,96],
        ['unsupported','320x180',24,3,500,24]
    ]){
        const codec=name==='unsupported'?['-c:v','mpeg4']:['-c:v','libx264','-preset','ultrafast',
            '-maxrate',kbps+'k','-minrate',kbps+'k','-bufsize',2*kbps+'k','-x264-params','nal-hrd=cbr'];
        ff('-f','lavfi','-i','testsrc2=size='+dimensions+':rate='+rate,'-f','lavfi','-i','sine=frequency=440',
            '-t',String(seconds),...codec,'-threads','2','-g',String(gop),'-pix_fmt','yuv420p','-b:v',kbps+'k',
            '-c:a','aac','-ac','2','-b:a','96k','-movflags','+faststart',filename(name));
    }
    ff('-stream_loop','19','-i',filename('minute'),'-c','copy','-movflags','+faststart',filename('long'));
}
async function describe(name){
    const file=filename(name);
    const info=ff('-i',file,'-map','0:v:0','-map','0:a:0?','-c','copy','-f','framecrc','-');
    const tb=[],bins=[],codecs=[];
    let frames=0,duration=0,gop=0,key=0,dimensions;
    for(const line of info.split('\n')){
        const match=line.match(/^#tb (\d+): (\d+)\/(\d+)/);
        if(match)tb[match[1]]=match[2]/match[3];
        if(line.startsWith('#codec_id'))codecs.push(line.split(': ')[1].trim());
        if(line.startsWith('#dimensions'))dimensions=line.split(': ')[1].trim();
        if(!/^\d+,/.test(line))continue;
        const [stream,dts,pts,ticks,bytes]=line.split(',').slice(0,5).map(Number);
        const second=Math.max(0,Math.floor(dts*tb[stream]));
        bins[second]=(bins[second]||0)+bytes;
        duration=Math.max(duration,(pts+ticks)*tb[stream]);
        if(stream===0){
            if(!line.includes('F=0x0')){gop=Math.max(gop,frames-key);key=frames}
            frames++;
        }
    }
    const hash=crypto.createHash('sha256');
    for await(const data of fs.createReadStream(file))hash.update(data);
    const bytes=fs.statSync(file).size;
    console.log([name,bytes,duration.toFixed(3),'MP4',codecs[0],codecs[1]||'none',dimensions,(frames/duration).toFixed(2),
        (8*bytes/duration/1e6).toFixed(3),(Math.max(...bins)*8/1e6).toFixed(3),
        Math.max(gop,frames-key),hash.digest('hex')].join(','));
}
(async()=>{
    console.log('fixture,bytes,seconds,container,video,audio,resolution,fps,average_mbps,peak_1s_mbps,max_gop,sha256');
    for(const name of ['100','500','1000','high','hd','long','unsupported','watch-48','watch-2','watch-tail','watch-silent','watch-large'])
        if(fs.existsSync(filename(name)))await describe(name);
})();
