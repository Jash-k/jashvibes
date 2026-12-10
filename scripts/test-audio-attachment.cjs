const fs = require('node:fs');
const assert = require('node:assert/strict');
(async () => {
  let effect, refs = [];
  globalThis.__audioTest = { useEffect: fn => { effect = fn; }, useRef: value => { const ref = { current: value }; refs.push(ref); return ref; }, isHlsUrl: () => false };
  const source = fs.readFileSync('hooks/useAudioPlayback.js', 'utf8')
    .replace("import { useEffect, useRef } from 'react';", 'const { useEffect, useRef } = globalThis.__audioTest;')
    .replace("import { isHlsUrl } from '@/lib/musicCore';", 'const { isHlsUrl } = globalThis.__audioTest;');
  const { useAudioPlayback } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const listeners = new Map(); let errors = [], ready = 0;
  const audio = { error: null, duration: 100, currentTime: 0, pause() {}, removeAttribute() {}, load() { this.emit('error'); },
    play: () => Promise.resolve(), canPlayType: () => '', addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener(name, fn) { if (listeners.get(name) === fn) listeners.delete(name); }, emit(name) { listeners.get(name)?.(); } };
  useAudioPlayback({ elementRef: { current: audio }, trackKey: 'a', url: 'a.mp3', autoplay: true,
    onReady: () => ready++, onError: (...args) => errors.push(args) });
  const cleanup = effect();
  assert.equal(errors.length, 0, 'reset and stale media error without an active MediaError are ignored');
  audio.emit('canplay'); audio.emit('canplay'); assert.equal(ready, 1, 'ready announced once');
  audio.error = { code: 2 }; audio.emit('error'); audio.emit('error');
  assert.equal(errors.length, 1, 'one actual media error triggers one recovery');
  assert.equal(errors[0][1], 'stream');
  cleanup(); audio.emit('error'); assert.equal(errors.length, 1, 'cleanup disconnects old attachment');
  delete globalThis.__audioTest;
  console.log('PASS audio attachment: reset errors, one ready, bounded error, cleanup');
})().catch(error => { console.error(error); process.exitCode = 1; });
