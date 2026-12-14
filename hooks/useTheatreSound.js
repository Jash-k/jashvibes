'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { makeTheatreGraph, theatreSourceAllowed } from '@/lib/player/theatreGraph';

// MediaElementSource permanently takes ownership of an element. Restoring true
// native audio therefore requires the owner to replace that element, not just
// disconnect the audio graph. Never create a graph for opaque direct streams:
// browsers silence their output, even when ordinary playback works.
export function useTheatreSound(element, restoreNative, prepareSource = null) {
  const graph = useRef(null);
  const generation = useRef(0);
  const [mode, setMode] = useState('original');
  const [message, setMessage] = useState('');
  const cleanup = useCallback(() => {
    generation.current += 1;
    const old = graph.current; graph.current = null;
    if (!old) return;
    old.element.removeEventListener('loadstart', old.onLoad);
    try { old.source.disconnect(); } catch {}
    try { old.context.close(); } catch {}
  }, []);
  useEffect(() => { setMode('original'); return () => { cleanup(); }; }, [element, cleanup]);

  const original = useCallback(() => {
    if (!graph.current) { cleanup(); setMode('original'); setMessage(''); return; }
    const old = graph.current.element;
    const state = { time: Number(old.currentTime) || 0, playing: !old.paused };
    cleanup(); setMode('original'); setMessage('');
    restoreNative?.(state);
  }, [cleanup, restoreNative]);

  const activate = useCallback(async (requested) => {
    if (requested === 'original') { original(); return; }
    if (!element || !element.currentSrc) { setMessage('Start playback before enabling Theatre Mode.'); return; }
    if (!theatreSourceAllowed(element)) {
      // Some music CDNs allow CORS, but the currently playing element was loaded
      // without it. Verify access first; only then allow the owner to reload it
      // in anonymous mode. Never attach a Web Audio graph to an opaque response.
      if (!element.mediaKeys && prepareSource && /^https?:/i.test(element.currentSrc)) {
        const token = ++generation.current, url = element.currentSrc;
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 4000);
        try {
          const response = await fetch(url, { mode: 'cors', credentials: 'omit', headers: { Range: 'bytes=0-0' }, cache: 'no-store', signal: controller.signal });
          const ok = response.ok; await response.body?.cancel();
          if (token !== generation.current || element.currentSrc !== url) return;
          if (ok) {
            prepareSource({ url, time: Number(element.currentTime) || 0, playing: !element.paused });
            setMessage('Source prepared. Select Theatre mode again after playback resumes.'); return;
          }
        } catch { if (token !== generation.current) return; /* CORS, network, timeout or host refusal */ }
        finally { window.clearTimeout(timer); }
      }
      setMessage('Theatre Mode is unavailable for this stream. Original audio is unchanged.'); return;
    }
    if (graph.current) { setMessage('Select Original before changing Theatre modes.'); return; }
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) { setMessage('This browser does not support Theatre Mode.'); return; }
    const token = ++generation.current;
    let context, source;
    try {
      context = new AudioContextClass();
      const splitter = makeTheatreGraph(context, requested);
      await context.resume();
      if (token !== generation.current) { await context.close(); return; }
      if (context.state !== 'running') throw new Error('Audio processing could not start; original audio is unchanged.');
      // This is intentionally the final potentially irreversible operation.
      source = context.createMediaElementSource(element);
      source.connect(splitter);
      const onLoad = () => {
        // A new native source may not be CORS-safe. Replace the routed element.
        const old = graph.current; if (!old) return;
        cleanup(); setMode('original'); setMessage('Source changed; Theatre Mode returned to Original.');
        restoreNative?.({ time: 0, playing: true });
      };
      element.addEventListener('loadstart', onLoad);
      graph.current = { context, source, element, onLoad };
      setMode(requested); setMessage(requested === 'surround' ? 'Simulated 5.1 requested; actual output depends on the TV.' : 'Theatre Stereo enabled.');
    } catch (error) {
      if (source) { try { source.disconnect(); } catch {} restoreNative?.({ time: Number(element.currentTime) || 0, playing: !element.paused }); }
      try { context?.close(); } catch {}
      setMode('original'); setMessage(error.message || 'Theatre Mode unavailable; original audio restored.');
    }
  }, [element, original, cleanup, restoreNative, prepareSource]);
  return { mode, message, activate };
}
