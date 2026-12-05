'use client';
import { useEffect, useState, useCallback, useRef } from 'react';
import JashPlayer from '@/components/player/JashPlayerLazy';
import { createLiveTvPolicy } from '@/lib/player/policy/liveTv';

/**
 * LivePlayer — the /live player shell.
 *
 * It resolves ONE stream variant, hands it to the player, and when that stream
 * is refused it asks the page for the next variant (`onErrorFallback`) — the
 * same channel's other streams, from the same source. Only when no variant is
 * left does it show the error screen: what went wrong, Try again, and the
 * other sources that carry this channel, which the viewer can pick by hand
 * (`onPickAlternative`). Nothing is hidden, removed or switched automatically.
 *
 *   onPrev/onNext  wrap-around zap within the page's filtered list; wired to
 *                  the player's PageUp/PageDown + media keys.
 *   liveBrowser    feeds the in-player channel drawer (G key / guide button).
 *   streams        the channel's streams, shown in the player's settings panel.
 */

function Frame({ fill, children }) {
  const inner = `group/player relative overflow-hidden rounded-2xl border border-white/10 bg-black ${fill ? 'jvp-live-box' : 'aspect-video w-full jvp-live-frame'}`;
  // Desktop: the page hands the player its whole column and the box is the
  // largest 16:9 rectangle that fits it (see .jvp-live-fill in globals.css).
  // A bare `flex-1` there would collapse to nothing, since the parent is not a
  // flex container.
  if (fill) return <div className="jvp-live-fill h-full min-h-0 w-full"><div className={inner}>{children}</div></div>;
  return <div className={inner}>{children}</div>;
}

/** Logo, name and a spinner: what the viewer sees while a stream starts. */
function Starting({ logo, name, note }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-40 grid place-items-center bg-black p-4 text-center">
      <div className="flex flex-col items-center gap-2.5">
        {logo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={logo} alt="" className="h-12 w-24 object-contain opacity-90 sm:h-14 sm:w-28" />
        ) : (
          <span className="text-3xl" aria-hidden="true">📺</span>
        )}
        <p className="max-w-[16rem] truncate text-sm font-black text-white">{name}</p>
        <div className="h-9 w-9 animate-spin rounded-full border-[3px] border-white/20 border-t-[#a893ff]" />
        <p className="max-w-[18rem] text-[11px] font-semibold text-zinc-400">{note}</p>
      </div>
    </div>
  );
}

export default function LivePlayer({
  logical,
  variantIdx = 0,
  onErrorFallback,
  onPrev,
  onNext,
  liveBrowser = null,
  fill = false,
  streams = null,
  onPickStream = null,
  onPickAlternative = null,
  onBackToSource = null,
}) {
  const hasZap = typeof onPrev === 'function' && typeof onNext === 'function';
  const variants = logical?.variants || [];
  const variant = variants[variantIdx] || variants[0];
  const [resolved, setResolved] = useState(null);
  const [err, setErr] = useState(null);
  const [ready, setReady] = useState(false);
  // null = still looking, [] = no other source has this channel.
  const [alternatives, setAlternatives] = useState(null);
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
    setErr(null);
    setResolved(null);
    setReady(false);
    setAlternatives(null);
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
      setErr({ reason: e.message || 'This stream could not be prepared.' });
    }
  }, [channelId, variantCount, variantIdx, onErrorFallback]);

  useEffect(() => { resolve(); return () => { gen.current += 1; }; }, [resolve]);

  // The starting card covers the player until its first frame (or its own
  // error screen) is up — but never for longer than 15 s, so a stream that
  // keeps retrying still shows what the player is doing.
  useEffect(() => {
    if (!resolved || ready) return undefined;
    const timer = setTimeout(() => setReady(true), 15_000);
    return () => clearTimeout(timer);
  }, [resolved, ready]);

  const onFatal = useCallback((mapped) => {
    if (fatalHandled.current) return;
    fatalHandled.current = true;
    const { logical, variantIdx } = latest.current;
    if (onErrorFallback?.(logical, variantIdx)) return;
    setErr({ reason: mapped?.message || 'The stream stopped.' });
  }, [onErrorFallback]);

  // The error screen offers the other sources that carry this channel. It is
  // only a list of buttons: the viewer decides.
  useEffect(() => {
    if (!err || !channelId || !onPickAlternative) { setAlternatives(null); return undefined; }
    let alive = true;
    setAlternatives(null);
    fetch(`/api/live/alternatives?channelId=${encodeURIComponent(channelId)}`, { cache: 'no-store' })
      .then((res) => res.json())
      .then((data) => { if (alive) setAlternatives(Array.isArray(data?.alternatives) ? data.alternatives : []); })
      .catch(() => { if (alive) setAlternatives([]); });
    return () => { alive = false; };
  }, [err, channelId, onPickAlternative]);

  const name = logical?.name || 'This channel';
  const logo = logical?.logo || '';
  const sourceLabel = variant?.sourceLabel || 'Live';

  if (!variant) {
    return (
      <div className="rounded-xl border border-white/10 bg-zinc-950 p-6 text-zinc-400">
        No playable stream for {name} yet. Re-sync its source in Admin → TV → Sources.
      </div>
    );
  }

  if (err) {
    const hasNext = variantIdx + 1 < variantCount;
    return (
      <Frame fill={fill}>
        <div className="absolute inset-0 grid place-items-center overflow-y-auto bg-zinc-950 p-3 sm:p-5">
          <div className="w-full max-w-md text-center">
            <p className="text-2xl" aria-hidden="true">📡</p>
            <h3 className="mt-1 text-sm font-black text-white">{name} isn’t playing</h3>
            <p className="mt-1 text-[12px] leading-snug text-zinc-300">{err.reason}</p>
            <p className="mt-1 text-[11px] text-zinc-500">
              {variantCount > 1 ? `Tried all ${variantCount} streams from ${sourceLabel}.` : `Stream from ${sourceLabel}.`}
            </p>
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              <button type="button" onClick={resolve} className="rounded-full bg-white px-4 py-1.5 text-xs font-black text-black">
                Try again
              </button>
              {hasNext ? (
                <button type="button" onClick={() => onErrorFallback?.(logical, variantIdx)} className="rounded-full bg-white/10 px-3 py-1.5 text-xs font-bold text-white hover:bg-white/20">
                  Try next stream →
                </button>
              ) : null}
              {onBackToSource ? (
                <button type="button" onClick={onBackToSource} className="rounded-full bg-white/10 px-3 py-1.5 text-xs font-bold text-white hover:bg-white/20">
                  Back to the page’s source
                </button>
              ) : null}
            </div>
            {onPickAlternative ? (
              <div className="mt-3.5">
                <p className="text-[9.5px] font-extrabold uppercase tracking-[0.16em] text-zinc-500">Or play it from another source</p>
                {alternatives === null ? (
                  <p className="mt-1.5 text-[11px] text-zinc-500">Looking for another source…</p>
                ) : alternatives.length ? (
                  <div className="mt-1.5 flex flex-wrap justify-center gap-1.5">
                    {alternatives.map((alternative) => (
                      <button
                        key={alternative.channelId}
                        type="button"
                        onClick={() => onPickAlternative(alternative)}
                        className="rounded-full border border-white/15 bg-white/[0.04] px-3 py-1.5 text-[11.5px] font-bold text-zinc-200 transition hover:border-red-500/60 hover:text-white"
                      >
                        📡 {alternative.label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="mt-1.5 text-[11px] text-zinc-500">No other source has this channel.</p>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </Frame>
    );
  }

  if (!resolved) {
    return (
      <Frame fill={fill}>
        <Starting logo={logo} name={name} note={`Starting ${sourceLabel}…`} />
      </Frame>
    );
  }

  // `source.url` identifies the stream (source key, chrome, stats); the policy
  // resolves the actual playback URL. A per-channel key remounts the engine
  // cleanly on every zap / variant switch.
  return (
    <Frame fill={fill}>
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
        on={{ onFatal, onStatus: (next) => { if (next === 'ready' || next === 'error') setReady(true); } }}
        liveBrowser={liveBrowser}
        liveStreams={streams}
        onPickLiveStream={onPickStream}
      />
      {ready ? null : <Starting logo={logo} name={name} note={`Starting ${sourceLabel}…`} />}
    </Frame>
  );
}
