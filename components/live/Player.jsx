'use client';
import { useEffect, useState, useCallback, useRef } from 'react';
import JashPlayer from '@/components/player/JashPlayerLazy';
import { createLiveTvPolicy } from '@/lib/player/policy/liveTv';

/**
 * LivePlayer — the /live player shell.
 *
 * It resolves ONE stream variant, hands it to the player, and when that stream
 * is refused it asks the page for the next variant (`onErrorFallback`). Only
 * when no variant is left does it show an error, with a Retry button. Nothing
 * is hidden or removed automatically.
 *
 *   onPrev/onNext  wrap-around zap within the page's filtered list; wired to
 *                  the player's PageUp/PageDown + media keys.
 *   liveBrowser    feeds the in-player channel drawer (G key / guide button).
 */
export default function LivePlayer({ logical, variantIdx = 0, onErrorFallback, onPrev, onNext, liveBrowser = null, fill = false }) {
  const hasZap = typeof onPrev === 'function' && typeof onNext === 'function';
  const variants = logical?.variants || [];
  const variant = variants[variantIdx] || variants[0];
  const [resolved, setResolved] = useState(null);
  const [err, setErr] = useState('');
  const gen = useRef(0);
  const fatalHandled = useRef(false);

  // Depend on stable ids, not on the objects: any parent re-render that
  // rebuilt them (catalogue refresh, filters) must not restart the stream.
  const latest = useRef({ variant, logical, variantIdx });
  latest.current = { variant, logical, variantIdx };
  const channelId = variant?.channelId || '';
  const variantCount = variants.length;

  const resolve = useCallback(async () => {
    const { variant, logical, variantIdx } = latest.current;
    if (!variant) return;
    const my = ++gen.current;
    fatalHandled.current = false;
    setErr('');
    setResolved(null);
    try {
      const res = await fetch(`/api/live/resolve?channelId=${encodeURIComponent(variant.channelId)}`, { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (my !== gen.current) return;
      if (!res.ok || data?.ok !== true) throw new Error(data?.error || 'This stream could not be prepared.');
      const channel = {
        ...data.channel,
        channelId: variant.channelId,
        cookie: data.cookie ?? data.channel?.cookie ?? '',
        format: data.format || data.channel?.format,
      };
      const policy = createLiveTvPolicy(channel, { origin: typeof window !== 'undefined' ? window.location.origin : '', allowNativeHls: true });
      setResolved({ originUrl: data.originUrl, policy, channel });
    } catch (e) {
      if (my !== gen.current) return;
      if (onErrorFallback?.(logical, variantIdx)) return;
      setErr(e.message || 'This stream could not be prepared.');
    }
  }, [channelId, variantCount, variantIdx, onErrorFallback]);

  useEffect(() => { resolve(); return () => { gen.current += 1; }; }, [resolve]);

  const onFatal = useCallback(() => {
    if (fatalHandled.current) return;
    fatalHandled.current = true;
    const { logical, variantIdx } = latest.current;
    if (onErrorFallback?.(logical, variantIdx)) return;
    setErr(variantCount > 1 ? `All ${variantCount} streams for this channel failed.` : 'This stream failed.');
  }, [onErrorFallback, variantCount]);

  if (!variant) {
    return (
      <div className="rounded-xl border border-white/10 bg-zinc-950 p-6 text-zinc-400">
        No playable stream for {logical?.name || 'this channel'} yet. Re-sync its source in Admin → TV → Sources.
      </div>
    );
  }

  if (err) {
    const hasNext = variantIdx + 1 < variantCount;
    return (
      <div className="rounded-xl border border-red-500/30 bg-red-950/20 p-4">
        <p className="text-sm text-red-200">{err}</p>
        <p className="mt-2 text-xs text-zinc-400">
          {variantCount > 1 ? `Stream ${variantIdx + 1} of ${variantCount} (${variant.sourceLabel || 'source'}) did not play.` : `Source: ${variant.sourceLabel || 'unknown'}.`}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {hasNext ? (
            <button type="button" onClick={() => onErrorFallback?.(logical, variantIdx)} className="rounded-full bg-white px-4 py-1.5 text-xs font-bold text-black">
              Try next stream →
            </button>
          ) : null}
          <button type="button" onClick={resolve} className="rounded-full bg-white/10 px-3 py-1 text-xs font-bold text-white hover:bg-white/20">Retry</button>
        </div>
      </div>
    );
  }

  if (!resolved) {
    return <div className="grid h-full place-items-center rounded-xl border border-white/10 bg-black p-6 text-zinc-400">Loading {variant.sourceLabel || 'stream'}…</div>;
  }

  // `source.url` identifies the stream (source key, chrome, stats); the policy
  // resolves the actual playback URL. A per-channel key remounts the engine
  // cleanly on every zap / variant switch.
  return (
    <div className={fill ? 'flex h-full min-h-0 flex-col gap-2' : 'space-y-2'}>
      {/*
        Mobile/tablet (fill=false): the frame itself owns the 16:9 box instead
        of trusting the player root's aspect class alone, and promotes itself to
        a compositing layer (jvp-live-frame) so clipping covers a hardware
        video surface that desyncs after PiP/fullscreen/rotation.
      */}
      <div className={`group/player relative overflow-hidden rounded-2xl border border-white/10 bg-black ${fill ? 'min-h-0 flex-1' : 'aspect-video w-full jvp-live-frame'}`}>
        <JashPlayer
          key={`${resolved.channel.channelId}:${variantIdx}`}
          source={{ url: resolved.originUrl, kind: 'auto', label: resolved.channel.name }}
          playbackPolicy={resolved.policy}
          live
          poster={resolved.channel.logo || ''}
          display={{
            title: resolved.channel.name,
            poster: resolved.channel.logo || '',
            aspect: fill ? 'fill' : undefined,
            mediaSession: {
              title: resolved.channel.name,
              artist: 'JaSH Vibes Live',
              artwork: resolved.channel.logo ? [{ src: resolved.channel.logo, sizes: '512x512' }] : [],
              onPrev: hasZap ? () => onPrev() : undefined,
              onNext: hasZap ? () => onNext() : undefined,
            },
          }}
          pipOnHide
          onPrev={hasZap ? onPrev : undefined}
          onNext={hasZap ? onNext : undefined}
          on={{ onFatal }}
          liveBrowser={liveBrowser}
        />
      </div>
      <div className="flex items-center justify-between text-[11px] text-zinc-500">
        <span>{resolved.channel.name} · {variant.sourceLabel || 'Live'}</span>
        <span className="hidden sm:inline">{hasZap ? 'PageUp/PageDown changes channel · G opens the guide' : ''}</span>
      </div>
    </div>
  );
}
