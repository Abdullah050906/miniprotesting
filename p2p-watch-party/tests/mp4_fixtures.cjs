// Generate deterministic test sources without redistributing media or FFmpeg.
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'progressive-fixtures-'));
console.log('Fixture directory',root);
for(const duration of [2,48]) {
    const filename = path.join(root,'watch-'+duration+'.mp4');
    execFileSync(process.env.FFMPEG_PATH || 'ffmpeg',[
        '-loglevel','error','-f','lavfi','-i','testsrc2=size=640x360:rate=24',
        '-f','lavfi','-i','sine=frequency=440','-t',String(duration),
        '-c:v','libx264','-preset','ultrafast','-g','24','-pix_fmt','yuv420p',
        '-c:a','aac','-ac','2','-movflags','+faststart',filename
    ],{windowsHide:true,stdio:'inherit'});
    console.log(filename,fs.statSync(filename).size);
}

for (const variant of ['tail','silent']) {
    const output = path.join(root,'watch-'+variant+'.mp4');
    execFileSync(process.env.FFMPEG_PATH || 'ffmpeg',[
        '-loglevel','error','-i',path.join(root,'watch-48.mp4'),'-c','copy',
        ...(variant === 'silent' ? ['-an','-movflags','+faststart'] : []),output
    ],{windowsHide:true,stdio:'inherit'});
    console.log(output,fs.statSync(output).size);
}

if (process.argv.includes('--large')) {
    const output=path.join(root,'watch-large.mp4');
    execFileSync(process.env.FFMPEG_PATH || 'ffmpeg',[
        '-loglevel','error','-f','lavfi','-i','testsrc2=size=960x540:rate=24',
        '-f','lavfi','-i','sine=frequency=440','-t','179','-c:v','libx264','-threads','3',
        '-preset','ultrafast','-g','24','-b:v','9580k','-minrate','9580k','-maxrate','9580k',
        '-bufsize','9580k','-x264-params','nal-hrd=cbr','-pix_fmt','yuv420p','-c:a','aac',
        '-ac','2','-movflags','+faststart',output
    ],{windowsHide:true,stdio:'inherit'});
    console.log(output,fs.statSync(output).size);
}

if (process.argv.includes('--soak')) {
    const minute=path.join(root,'minute.mp4');
    const ff=args=>execFileSync(process.env.FFMPEG_PATH || 'ffmpeg',['-loglevel','error',...args],{windowsHide:true,stdio:'inherit'});
    ff(['-f','lavfi','-i','testsrc=size=320x180:rate=24','-f','lavfi','-i','sine=frequency=440',
        '-t','60','-c:v','libx264','-preset','veryfast','-g','24','-pix_fmt','yuv420p',
        '-c:a','aac','-b:a','64k','-ac','2',minute]);
    ff(['-stream_loop','31','-i',minute,'-c','copy','-movflags','+faststart',path.join(root,'watch-soak.mp4')]);
}

if (process.argv.includes('--performance')) {
    const ff = args => execFileSync(process.env.FFMPEG_PATH || 'ffmpeg',
        ['-loglevel','error','-n',...args], {windowsHide:true,stdio:'inherit'});
    const base = path.join(root,'base.mp4');
    ff(['-f','lavfi','-i','testsrc2=size=640x360:rate=24','-f','lavfi','-i','sine=frequency=440',
        '-t','24','-c:v','libx264','-preset','ultrafast','-g','24','-pix_fmt','yuv420p',
        '-b:v','5700k','-minrate','5700k','-maxrate','5700k','-bufsize','11400k',
        '-x264-params','nal-hrd=cbr','-c:a','aac','-b:a','96k','-ac','2',base]);
    for (const mb of [100,500,1000]) {
        ff(['-stream_loop','-1','-i',base,'-fs',String(mb*1000000),'-c','copy','-movflags',
            '+faststart',path.join(root,mb+'.mp4')]);
    }
}
