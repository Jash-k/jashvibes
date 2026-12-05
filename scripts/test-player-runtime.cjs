const fs=require('fs'),assert=require('assert/strict');
(async()=>{
 const {runtimeTotal,playbackTimeLabel,fmtTime}=await import('data:text/javascript;base64,'+Buffer.from(fs.readFileSync('lib/player/labels.js')).toString('base64'));
 // No real runtime → no readout: live (Infinity), NaN, 0, negative, junk, placeholder.
 for(const d of [Infinity,-Infinity,NaN,0,-5,undefined,null,'',86400,86401])assert.equal(runtimeTotal(d),0,String(d));
 for(const d of [1,6300,86399,'6300'])assert.ok(runtimeTotal(d)>0);
 assert.equal(playbackTimeLabel({time:10,duration:Infinity}),null);
 assert.equal(playbackTimeLabel({time:10,duration:0}),null);
 assert.equal(playbackTimeLabel({time:10}),null);
 // Elapsed runs from the seek-window start, so a DVR-style window still counts from 0:00.
 assert.deepEqual(playbackTimeLabel({time:754,start:0,duration:6300}),{elapsed:754,total:6300,short:'12:34',pair:'12:34 / 1:45:00'});
 assert.equal(playbackTimeLabel({time:814,start:60,duration:6300}).short,'12:34');
 assert.equal(playbackTimeLabel({time:-30,start:0,duration:6300}).elapsed,0);
 assert.equal(fmtTime(3600),'1:00:00');
 // Sub-hour totals stay short; the pair is what the bar renders above the sm breakpoint.
 assert.equal(playbackTimeLabel({time:59,duration:3599}).pair,'0:59 / 59:59');
 assert.equal(playbackTimeLabel({time:0,duration:6300}).pair,'0:00 / 1:45:00');
 const js=fs.readFileSync('components/player/JashPlayer.js','utf8');
 assert.ok(js.includes("import { fmtTime, playbackTimeLabel, warnForSource }"));
 assert.ok(js.includes("time, duration, model"));
 assert.ok(js.includes('data-dvp="runtime"'));
 // Glass deck: the runtime moved out of the transport into the deck head, so it sits on
 // the title's line; on a phone only the elapsed number is printed.
 assert.ok(js.includes('className="jvp-runtime"'),'runtime readout lives on the deck head line');
 assert.ok(js.includes('className="jvp-runtime-total"'),'the total is a separately styled span');
 assert.ok(js.includes('className={`jvp-track group/track relative cursor-pointer touch-none select-none'),'scrub rail keeps the group/track hover contract');
 assert.ok(js.includes('className="jvp-track-hit"'),'the scrub rail is a hairline inside a 22px hit area');
 assert.ok(js.includes('data-jash-command="seekBack"'),'the -10s button survives');
 assert.ok(!js.includes('hidden h-8 w-8 place-items-center rounded-full text-white transition hover:bg-white/10 sm:grid'),'skip buttons are no longer hidden on phones');
 assert.ok(js.includes('playbackPolicy?.ambient !== false'),'ambient gate must honor the live playback policy opt-out (whole-page blur bug)');
 // /live shell: TV Mode is gone, the mid-height circular zap buttons are gone,
 // but the white TopBar chevrons + keyboard zap (onPrev/onNext) must survive.
 const livePage=fs.readFileSync('components/live/LivePage.jsx','utf8');
 assert.ok(!/TvMode|TV Mode|useTvMode/.test(livePage),'TV Mode must be removed completely');
 assert.ok(!fs.existsSync('components/live/TvMode'),'TvMode overlay directory must be deleted');
 assert.ok(!fs.existsSync('components/live/hooks/useTvMode.js'),'useTvMode hook must be deleted');
 const liveShell=fs.readFileSync('components/live/Player.jsx','utf8');
 assert.ok(!liveShell.includes('aria-label="Previous channel"'),'mid-height previous button must be removed');
 assert.ok(!liveShell.includes('aria-label="Next channel"'),'mid-height next button must be removed');
 assert.ok(liveShell.includes('onPrev={hasZap ? onPrev : undefined}'),'white TopBar previous chevron must keep working');
 assert.ok(liveShell.includes('onNext={hasZap ? onNext : undefined}'),'white TopBar next chevron must keep working');
 assert.ok(!/\baspect=/.test(liveShell),'dead aspect prop on JashPlayer must stay removed (box sizing uses display.aspect)');
 assert.ok(liveShell.includes("aspect: fill ? 'fill' : undefined"),'live shell must fill the whole frame so no black strip survives below the video');
 assert.ok(liveShell.includes('pipOnHide'),'minimizing/hiding must auto-enter Picture-in-Picture so live playback continues');
 assert.ok(liveShell.includes('mediaSession: {'),'live player must register a MediaSession so Android keeps background audio and shows system controls');
 assert.ok(liveShell.includes("artist: 'JaSH Vibes Live'"),'MediaSession must carry a live-channel artist label');
 assert.ok(liveShell.includes('onPrev: hasZap'),'system media controls must wire to the channel zap handlers');
 assert.ok(js.includes('videoEl.autoPictureInPicture = true'),'video must carry autoPictureInPicture: a gesture-less requestPiP is rejected on visibilitychange');
 assert.ok(js.includes('webkitSetPresentationMode'),'iPad Safari presentation-mode PiP must be used as the fallback');
 assert.ok(js.includes('document.exitPictureInPicture'),'returning to the page must close the auto-PiP window and resume inline playback');
 // Mobile framing: the frame (not just the player root) must own the 16:9 box so
 // an Android hardware-surface desync can never stretch the player tall or paint
 // an offset gray video rectangle outside the frame.
 assert.ok(liveShell.includes("'aspect-video w-full jvp-live-frame'"),'mobile frame must own an explicit 16:9 box plus the compositing-layer class');
 // Desktop framing: the page hands the player its whole column, and the frame
// is the largest 16:9 box that fits — never a bare `flex-1`, which collapses
// to nothing in a block parent, and never a box taller than the picture.
assert.ok(liveShell.includes('jvp-live-fill h-full min-h-0 w-full') && liveShell.includes("'jvp-live-box'"),'desktop frame chain must stay intact: a full-height wrapper around the 16:9 box');
 assert.ok(js.includes('leavepictureinpicture') && js.includes('orientationchange'),'player must re-sync the video surface when PiP exits or the device rotates');
 assert.ok(/resyncSurface[\s\S]*?translateZ\(0\)/.test(js),'surface resync must nudge the video element through a compositing layer without touching playback');
 // Fullscreen: the JashPlayer root wrapper needs an explicit viewport-fill rule
 // or it keeps its aspect-video box inside the fullscreen viewport (square bug).
 const css=fs.readFileSync('app/globals.css','utf8');
 assert.ok(css.includes('.jvp-live-frame') && /\.jvp-live-frame\s*\{[^}]*translateZ\(0\)/.test(css),'live frame must promote to its own compositing layer so overflow clipping covers the video surface');
assert.ok(/\.jvp-live-fill\s*\{\s*container-type:\s*size/.test(css) && /\.jvp-live-fill\s*>\s*\.jvp-live-box\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/.test(css),'desktop frame must stay the largest 16:9 box of its column');
 assert.ok(css.includes('[data-dvp="root"]:fullscreen'),'fullscreen CSS must size the JashPlayer root to the viewport');
 assert.ok(/\[data-dvp="root"\]:fullscreen[\s\S]*?100dvw[\s\S]*?100dvh/.test(css),'fullscreen rule must force 100dvw/100dvh');
 console.log('Player runtime readout: live/unknown suppression, window-relative elapsed, phone/desktop forms and wiring passed.');
})().catch(e=>{console.error(e);process.exitCode=1});
