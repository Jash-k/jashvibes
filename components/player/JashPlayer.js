'use client';
import { getContinueWatching, saveContinueWatching, removeContinueWatching } from '@/lib/continueWatching';
// Universal Live Player — v11.1: HLS/DASH/DRM/MPEGTS unified

// Shaka's own stylesheet travels with the player instead of the root layout: it is 24 KB of
// render-blocking CSS for UI that only exists once a video mounts. Imported here, it lands in the
// player's lazy chunk and is fetched on /watch, /live and the service panel only.
import 'shaka-player/dist/controls.css';

/**
 * JashPlayer — the one player chrome for every surface in JaSH ViBeS.
 *
 *   /watch            <JashPlayer source={{url}} library={{watchKey}} lineup={{…}} />
 *   /classics/[id]    <JashPlayer playbackPolicy={createStreamPolicy(stream)} />
 *   /live             <JashPlayer playbackPolicy={createLiveTvPolicy(ch)} compact />
 *   /stremio-watch    <JashPlayer source={{url}} library={{watchKey, entry}} />
 *
 * It owns UI only. Media behaviour lives in usePlaybackEngine, and
 * source-specific rules (Jio tokens, ClearKeys, Pocket proxying) live in
 * lib/player/policy/*. If a page can attach a stream itself, this file is wrong.
 *
 * The page may own the <video> element (pass `children` + `videoEl`) or leave
 * it to the player (pass neither) — /live keeps its element because the
 * service panel and the resolver both reach for it.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePlaybackEngine } from './usePlaybackEngine';
import { useTheatreSound } from '@/hooks/useTheatreSound';
import { commandForKey, digitSeekPercent } from '@/lib/player/commands';
import { INCIDENT_QUEUE_KEY } from '@/lib/player/prefs';
import { buildHeaderFilter, createDirectPolicy } from '@/lib/player/policy/stream';
import { fmtTime, playbackTimeLabel, warnForSource } from '@/lib/player/labels';
import { Icon, PATHS } from './PlayerIcons';
import { ChannelDrawer } from './PlayerBrowser';
import {
  AspectMenu,
  ContextMenu,
  QualityMenu,
  TimeBubble,
} from './PlayerMenus';
import {
  CenterPulse,
  ErrorCard,
  HoldBadge,
  LockedOverlay,
  NextEpisodePill,
  NoticeBar,
  ScrubPreview,
  SkipButton,
  Spinner,
  StatsPanel,
  TopBar,
} from './PlayerOverlays';
import {
  useCoarsePointer,
  useFullscreen,
  useLandscapePhone,
  useOnlineStatus,
  usePip,
  useVibrate,
  useWakeLock,
} from './usePlayerEnvironment';
import { usePlayerGestures } from './usePlayerGestures';
import { aspectLabel, isAspectMode, pictureStyle } from '@/lib/player/aspect';

const HIDE_DELAY_MS = 4000;
const AUTO_ADVANCE_LEAD_SECONDS = 10;

function aspectClass(aspect) {
  if (aspect === 'fill') return 'h-full w-full';
  if (aspect === 'square') return 'aspect-square w-full';
  if (aspect === 'story') return 'max-h-full aspect-[9/16] w-full';
  return 'aspect-video w-full';
}

export function JashPlayer(props) {
  const {
    children,
    videoEl: videoElProp = null,
    source = {},
    playbackPolicy = null,
    policy = {},
    drm = null,
    http = null,
    library = {},
    lineup = {},
    liveBrowser = null,
    liveStreams = null,
    onPickLiveStream = null,
    display = {},
    marks = null,
    on = {},
    compact = false,
    autoPlay = true,
    className = '',
    allowNativeHls = true,
    gesturesEnabled = true,
    pipOnHide = false,
    audioOnly = Boolean(display.audioOnly),
    live: liveProp,
    fallbackUrls,
    activeSource,
    onPickSource: onPickSourceProp,
    nextEpisode: nextEpisodeProp,
    onPrev,
    onNext,
    title,
    poster,
  } = props;

  const onPickSource = lineup.onPickSource || onPickSourceProp;
  const nextEpisode = lineup.nextEpisode || nextEpisodeProp;
  const coarse = useCoarsePointer();
  const landscapePhone = useLandscapePhone();
  const online = useOnlineStatus();

  const [audioCorsUrl, setAudioCorsUrl] = useState('');
  // --------------------------------------------------------------- policy build
  const url = String(source.url || playbackPolicy?.url || '');
  const wantsLive = Boolean(policy.live ?? liveProp ?? playbackPolicy?.live);

  const headerFilter = useMemo(
    () => (http ? buildHeaderFilter({ referer: http.referer, userAgent: http.userAgent, headers: http.headers }) : null),
    [http],
  );

  const builtPolicy = useMemo(() => {
    if (playbackPolicy?.resolve) {
      if (!audioCorsUrl) return playbackPolicy;
      return { ...playbackPolicy, async resolve(args) {
        const resolved = await playbackPolicy.resolve(args);
        let match = false;
        try { match = new URL(resolved.url, window.location.href).href === audioCorsUrl; } catch {}
        return match ? { ...resolved, crossOrigin: 'anonymous' } : resolved;
      } };
    }
    const base = createDirectPolicy(url, {
      kind: source.kind && source.kind !== 'auto' ? source.kind : undefined,
      streamType: source.streamType,
      mimeType: source.mimeType,
      live: wantsLive,
      label: display.title || source.label,
      playerConfig: policy.playerConfig,
      loadTimeoutMs: policy.loadTimeoutMs,
    });
    const composedFilter = headerFilter && http?.requestFilter
      ? (type, request, ctx) => {
          headerFilter(type, request, ctx);
          http.requestFilter(type, request, ctx);
        }
      : http?.requestFilter || headerFilter;

    return {
      ...base,
      live: wantsLive,
      maxLadderMs: policy.maxLadderMs,
      needsMuxjs: policy.needsMuxjs ?? base.needsMuxjs,
      loadTimeoutMs: policy.loadTimeoutMs ?? base.loadTimeoutMs,
      playerConfig: policy.playerConfig ?? base.playerConfig,
      async resolve(arg) {
        const resolved = await base.resolve(arg);
        const nextDrm = drm?.clearKeys
          ? { clearKeys: drm.clearKeys, ...(drm.licenseServer ? { servers: { 'com.widevine.alpha': drm.licenseServer } } : {}) }
          : drm?.licenseServer
            ? { servers: { 'com.widevine.alpha': drm.licenseServer } }
            : resolved.drm;
        return {
          ...resolved,
          crossOrigin: audioCorsUrl === resolved.url ? 'anonymous' : (source.crossOrigin ?? resolved.crossOrigin),
          allowNativeHls: policy.allowNativeHls ?? allowNativeHls,
          drm: nextDrm,
          hasDrm: Boolean(drm?.clearKeys && Object.keys(drm.clearKeys).length) || Boolean(drm?.licenseServer) || resolved.hasDrm,
          http: composedFilter || http?.responseFilter ? { requestFilter: composedFilter, responseFilter: http?.responseFilter } : resolved.http,
        };
      },
    };
  }, [allowNativeHls, audioCorsUrl, display.title, drm, headerFilter, http, policy, playbackPolicy, source, url, wantsLive]);

  // --------------------------------------------------------------------- engine
  const sources = useMemo(
    () => lineup.sources || fallbackUrls || [],
    [fallbackUrls, lineup.sources],
  );
  const sourceUrls = useMemo(() => sources.map((item) => (typeof item === 'string' ? item : item?.url)).filter(Boolean), [sources]);
  const activeIndex = Number(lineup.activeIndex ?? activeSource ?? 0);
  // Labeled streams: rows with a name and (when known) a resolution and size —
  // what the quality list prints. Plain URL strings are "plain files" and fall
  // back to the manifest's Auto + height rows instead.
  const labeledSources = useMemo(
    () => sources.filter((item) => typeof item !== 'string' && (item?.label || item?.quality)),
    [sources],
  );
  const [rotateIndex, setRotateIndex] = useState(activeIndex);
  useEffect(() => setRotateIndex(activeIndex), [activeIndex]);

  const [audioElementVersion, setAudioElementVersion] = useState(0);
  const theatreRestore = useRef(null);
  const sourceKey = `${url}::${source.kind || ''}::${playbackPolicy?.name || ''}::${source.label || ''}::${library.watchKey || ''}::audio-${audioElementVersion}`;

  const engine = usePlaybackEngine({
    policy: builtPolicy,
    sourceKey,
    watchKey: library.watchKey || '',
    fallbackUrls: sourceUrls,
    activeFallbackIndex: rotateIndex,
    autoPlay,
    allowNativeHls,
    mediaSession: display.mediaSession || null,
    handlers: {
      onStatus: on.onStatus,
      onError: on.onError,
      onEnded: on.onEnded,
      onFatal: on.onFatal,
      onRotateFallback: (index) => {
        setRotateIndex(index);
        onPickSource?.(index);
      },
    },
  });

  const setVideoRef = engine.setVideoRef;
  const videoEl = videoElProp || engine.videoEl;
  const restoreNativeAudio = useCallback((state) => {
    setAudioCorsUrl('');
    theatreRestore.current = state;
    setAudioElementVersion((v) => v + 1);
  }, []);
  const prepareVideoAudio = useCallback((state) => {
    setAudioCorsUrl(state.url); theatreRestore.current = state;
    setAudioElementVersion((v) => v + 1);
  }, []);
  const theatre = useTheatreSound(videoEl, restoreNativeAudio, prepareVideoAudio);
  useEffect(() => {
    if (!audioCorsUrl || !videoEl) return undefined;
    const fallback = () => restoreNativeAudio({time: Number(videoEl.currentTime) || 0, playing: !videoEl.paused});
    videoEl.addEventListener('error', fallback, {once: true});
    return () => videoEl.removeEventListener('error', fallback);
  }, [audioCorsUrl, videoEl, restoreNativeAudio]);
  useEffect(() => {
    if (!videoEl || !theatreRestore.current) return undefined;
    const restore = () => {
      const saved = theatreRestore.current; if (!saved) return;
      theatreRestore.current = null;
      if (saved.time > 0 && Number.isFinite(videoEl.duration)) { try { videoEl.currentTime = Math.min(saved.time, videoEl.duration); } catch {} }
      if (!saved.playing) videoEl.pause();
    };
    videoEl.addEventListener('loadedmetadata', restore, { once: true });
    return () => videoEl.removeEventListener('loadedmetadata', restore);
  }, [videoEl]);

  // Only the on-demand watch page opts in. The browser cannot inspect iframe players.
  const resumeEntry = useRef(library.entry); resumeEntry.current = library.entry;
  const resumeIdentity = `${library.watchKey || ''}:${library.entry?.season || 0}:${library.entry?.episode || 0}`;
  useEffect(() => {
    if (!videoEl || !library.persist || !library.watchKey || !resumeEntry.current) return undefined;
    const entry = resumeEntry.current;
    let restored = false, lastWrite = 0, ended = false;
    const restore = () => {
      if (restored || !Number.isFinite(videoEl.duration) || videoEl.duration <= 0) return;
      restored = true;
      const row = getContinueWatching().find((item) => item.key === entry.key && item.season === entry.season && item.episode === entry.episode);
      if (row && row.position > 0 && row.position < videoEl.duration - 30) {
        try { videoEl.currentTime = row.position; } catch { /* stream is not seekable */ }
      }
    };
    const save = (force = false) => {
      if (ended || !restored || videoEl.currentTime <= 0 || (!force && Date.now() - lastWrite < 5000)) return;
      lastWrite = Date.now();
      saveContinueWatching(entry, videoEl.currentTime, videoEl.duration);
    };
    const onTime = () => save();
    const onPause = () => save(true);
    const onEnded = () => { ended = true; removeContinueWatching(entry.key); };
    videoEl.addEventListener('loadedmetadata', restore);
    videoEl.addEventListener('timeupdate', onTime);
    videoEl.addEventListener('pause', onPause);
    videoEl.addEventListener('ended', onEnded);
    window.addEventListener('pagehide', onPause);
    if (videoEl.readyState >= 1) restore();
    return () => {
      save(true);
      videoEl.removeEventListener('loadedmetadata', restore); videoEl.removeEventListener('timeupdate', onTime);
      videoEl.removeEventListener('pause', onPause); videoEl.removeEventListener('ended', onEnded);
      window.removeEventListener('pagehide', onPause);
    };
  }, [videoEl, library.persist, library.watchKey, resumeIdentity]);


  // A page-owned element is handed to the engine once; children are then
  // rendered untouched so React keeps reconciling it where it already is.
  useEffect(() => {
    if (videoElProp) setVideoRef(videoElProp);
  }, [setVideoRef, videoElProp]);

  // A page may pass its <video> as children without a ref: adopt the first one
  // inside the wrapper so the engine still owns attachment.
  useEffect(() => {
    if (videoElProp || children) {
      if (videoElProp) return undefined;
      const found = wrapRef.current?.querySelector?.('video');
      if (found) setVideoRef(found);
      return () => setVideoRef(null);
    }
    return undefined;
  }, [children, setVideoRef, videoElProp]);

  useEffect(() => () => setVideoRef(null), [setVideoRef]);

  // ---------------------------------------------------------------- chrome state
  const wrapRef = useRef(null);
  const trackRef = useRef(null);
  const hideTimerRef = useRef(0);
  const pointerPositionRef = useRef(null);
  const pulseTimerRef = useRef(0);
  const busyRef = useRef(false);
  const [visible, setVisible] = useState(true);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [menu, setMenu] = useState(null);
  const soundMenuRef = useRef(null);
  useEffect(() => { if (menu === 'sound') soundMenuRef.current?.querySelector('button')?.focus(); }, [menu]);
  const [shortcutHelp, setShortcutHelp] = useState(false);
  const [contextMenu, setContextMenu] = useState(null);
  const [locked, setLocked] = useState(false);
  const [pulse, setPulse] = useState(null);
  const [abLoop, setAbLoop] = useState({ a: null, b: null });
  const [dropTarget, setDropTarget] = useState(false);
  const [notice, setNotice] = useState(null);
  const [skipCountdown, setSkipCountdown] = useState(null);
  const [scrubValue, setScrubValue] = useState(null);
  const [preview, setPreview] = useState(null);
  const [frozenFrame, setFrozenFrame] = useState('');

  const { status, statusMessage, attemptNote, errorInfo, playing, time, duration, model, prefs, tracks, stats } = engine;
  useEffect(() => {
    on.onQualityApi?.({ heights: [...new Set((tracks.video || []).map((v) => Number(v.height)).filter(Boolean))].sort((a, b) => b - a), auto: prefs.qualityAuto, height: prefs.qualityHeight, select: engine.selectQualityHeight, setAuto: engine.setAutoQuality });
  }, [tracks.video, prefs.qualityHeight, prefs.qualityAuto, on.onQualityApi, engine.selectQualityHeight, engine.setAutoQuality]);
  const canSeek = Boolean(model.canSeek) && status === 'ready';
  const live = Boolean(model.live);
  const win = model.window;
  const winLength = win ? win.end - win.start : 0;
  const shownTime = scrubValue !== null ? scrubValue : time;
  const playedRatio = canSeek && winLength > 0 ? Math.min(1, Math.max(0, (shownTime - win.start) / winLength)) : 0;
  // Elapsed / total runtime for the transport row. `duration` is the element's
  // own runtime, never the seek window's length: a host that only exposes part
  // of the file as seekable has a window shorter than the film. A live stream
  // (Infinity), an unknown length and a nonsense placeholder all normalise to
  // null, so the row simply carries no readout for those sources.
  const timeLabel = canSeek ? playbackTimeLabel({ time: shownTime, start: win?.start, duration }) : null;
  const bufferedRatio = useMemo(() => {
    if (!canSeek || !winLength || !videoEl) return 0;
    try {
      if (!videoEl.buffered?.length) return 0;
      const end = Number(videoEl.buffered.end(videoEl.buffered.length - 1));
      return Math.min(1, Math.max(0, (end - win.start) / winLength));
    } catch {
      return 0;
    }
  }, [canSeek, videoEl, win, winLength]);

  const flash = useCallback((next) => {
    const payload = typeof next === 'string' ? { id: Date.now(), kind: next } : { id: Date.now(), ...next };
    setPulse((current) => {
      const same = current && current.kind === payload.kind && Date.now() - current.id < 1200;
      const merged = same && payload.kind !== 'badge' ? { ...payload, id: current.id, amount: (current.amount || 0) + (payload.amount || 0) } : payload;
      return merged;
    });
    window.clearTimeout(pulseTimerRef.current);
    pulseTimerRef.current = window.setTimeout(() => setPulse(null), 700);
  }, []);

  const vibrate = useVibrate(prefs);

  const wake = useCallback(() => {
    setVisible(true);
    window.clearTimeout(hideTimerRef.current);
    // Re-arm instead of only cancelling: the old version cleared the pending hide and nothing ever
    // rescheduled it, so a single click/keypress pinned the UI on screen for the rest of playback.
    // The busy check at fire time keeps menus, scrubs and prompts visible.
    hideTimerRef.current = window.setTimeout(() => {
      if (!busyRef.current) setVisible(false);
    }, HIDE_DELAY_MS);
  }, []);

  useEffect(() => () => window.clearTimeout(hideTimerRef.current), []);
  useEffect(() => () => window.clearTimeout(pulseTimerRef.current), []);

  // --------------------------------------------------------------- window/PiP/lock
  const { isFullscreen, canFullscreen, toggleFullscreen } = useFullscreen();
  // Watch fullscreen targets the surrounding shell, not the player itself.
  // Apply idle cursor state to that exact fullscreen ancestor too, including its
  // overlays; restore it on wake, fullscreen exit, target change and unmount.
  useEffect(() => {
    const target = document.fullscreenElement || document.webkitFullscreenElement;
    if (!target || !wrapRef.current || !target.contains(wrapRef.current)) return undefined;
    target.classList.toggle('jv-fullscreen-idle-cursor', Boolean(isFullscreen && !visible && playing));
    return () => target.classList.remove('jv-fullscreen-idle-cursor');
  }, [isFullscreen, visible, playing]);
  const { pipActive, canPip, togglePip } = usePip(videoEl);
  useWakeLock(playing);

  // Pages that own the surrounding chrome pass their policy as playbackPolicy
  // (the bare `policy` prop is only a shallow overlay), so honor ambient:false
  // from either one — /live must never trigger the full-viewport dim portal.
  const ambientActive = policy.ambient !== false && playbackPolicy?.ambient !== false && Boolean(prefs.ambient) && playing && !isFullscreen && !compact;
  useEffect(() => {
    if (!ambientActive) return undefined;
    document.documentElement.classList.add('jv-theater');
    return () => document.documentElement.classList.remove('jv-theater');
  }, [ambientActive]);

  // PiP when the tab goes away, so a radio-ish stream keeps playing. When the
  // viewer comes back, close the floating window so inline playback resumes.
  const pipOnHideRef = useRef(pipOnHide);
  pipOnHideRef.current = pipOnHide;

  // A manual requestPictureInPicture() inside visibilitychange is rejected
  // with NotAllowedError because no user gesture is active — the browser then
  // suspends the hidden tab and the stream dies. The autoPictureInPicture
  // content attribute is the gesture-free path: the UA itself opens PiP when
  // the document is hidden and closes it again when it returns. Set the
  // reflected IDL property imperatively so it is attached as soon as the
  // video element exists, independent of render timing.
  useEffect(() => {
    if (!videoEl || !pipOnHide) return undefined;
    try {
      videoEl.autoPictureInPicture = true;
      return () => { try { videoEl.autoPictureInPicture = false; } catch {} };
    } catch {}
    return undefined;
  }, [pipOnHide, videoEl]);

  // Hardware-surface resync. On Android Chrome the <video> paints on a separate
  // compositing surface whose rectangle can stay stale after a PiP handoff,
  // fullscreen exit, rotation, or hide/show cycle — it then renders as an offset
  // gray box while the previous frame stays painted behind it. A two-frame
  // translateZ nudge forces the compositor to re-attach the surface to the
  // element's current layout box. React never writes inline `transform` on this
  // node (picture styles use object-fit/aspect-ratio only), so clearing it on the
  // next frame cannot fight a render-driven style, and playback is untouched.
  useEffect(() => {
    if (!videoEl) return undefined;
    let raf1 = 0;
    let raf2 = 0;
    const resyncSurface = () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      raf1 = requestAnimationFrame(() => {
        try { videoEl.style.transform = 'translateZ(0)'; } catch {}
        raf2 = requestAnimationFrame(() => { try { videoEl.style.transform = ''; } catch {} });
      });
    };
    const onVisible = () => { if (document.visibilityState === 'visible') resyncSurface(); };
    const onLeavePip = () => resyncSurface();
    document.addEventListener?.('visibilitychange', onVisible);
    window.addEventListener?.('orientationchange', resyncSurface);
    videoEl.addEventListener?.('leavepictureinpicture', onLeavePip);
    videoEl.addEventListener?.('webkitleavepictureinpicture', onLeavePip);
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      document.removeEventListener?.('visibilitychange', onVisible);
      window.removeEventListener?.('orientationchange', resyncSurface);
      videoEl.removeEventListener?.('leavepictureinpicture', onLeavePip);
      videoEl.removeEventListener?.('webkitleavepictureinpicture', onLeavePip);
    };
  }, [videoEl]);

  useEffect(() => {
    const onVisibility = () => {
      if (!pipOnHideRef.current) return;
      if (document.visibilityState === 'hidden') {
        if (!videoEl || videoEl.paused || !canPip) return;
        // The autoPictureInPicture attribute handles Chrome/Android; this is
        // the fallback for engines that still honor a programmatic request,
        // plus iPad Safari's presentation-mode PiP.
        if (!document.pictureInPictureElement) {
          try {
            videoEl.requestPictureInPicture?.().catch?.(() => {});
          } catch {}
        }
        try {
          if (typeof videoEl.webkitSetPresentationMode === 'function' && videoEl.webkitSupportsPresentationMode?.('picture-in-picture')) {
            videoEl.webkitSetPresentationMode('picture-in-picture');
          }
        } catch {}
        return;
      }
      if (typeof document !== 'undefined' && document.pictureInPictureElement === videoEl) {
        try {
          document.exitPictureInPicture?.().catch?.(() => {});
        } catch {}
      }
      try {
        if (typeof videoEl?.webkitSetPresentationMode === 'function' && videoEl.webkitPresentationMode === 'picture-in-picture') {
          videoEl.webkitSetPresentationMode('inline');
        }
      } catch {}
    };
    document.addEventListener?.('visibilitychange', onVisibility);
    return () => document.removeEventListener?.('visibilitychange', onVisibility);
  }, [canPip, videoEl]);

  // ------------------------------------------------------------------- gestures
  const { layerProps, bubble, hold2x, jog } = usePlayerGestures({
    engine,
    videoEl,
    status,
    enabled: gesturesEnabled && !audioOnly,
    coarse,
    locked,
    canSeek,
    onWake: wake,
    onToggleControls: () => setVisible((current) => !current),
    onTogglePlay: () => runCommand('togglePlay'),
    onToggleFullscreen: () => runCommand('toggleFullscreen'),
    onPulse: flash,
    onHaptic: vibrate,
  });

  // --------------------------------------------------------- controls visibility
  // Never auto-hide while paused, scrubbing, holding 2×, in a menu, while a
  // toast needs an answer, or right after a recovery rung (docs/PLAYER.md §5).
  const controlsAreBusy =
    !playing ||
    Boolean(menu) ||
    browserOpen ||
    Boolean(contextMenu) ||
    scrubValue !== null ||
    jog !== null ||
    hold2x ||
    locked ||
    status === 'recovering' ||
    status === 'loading';
  const toastIsActionable = Boolean(errorInfo) || skipCountdown !== null || Boolean(notice);
  busyRef.current = controlsAreBusy || toastIsActionable;
  const debugPlayer = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('jvdebug');
  useEffect(() => {
    if (controlsAreBusy || toastIsActionable) {
      setVisible(true);
      window.clearTimeout(hideTimerRef.current);
      return undefined;
    }
    hideTimerRef.current = window.setTimeout(() => setVisible(false), HIDE_DELAY_MS);
    return () => window.clearTimeout(hideTimerRef.current);
  }, [controlsAreBusy, toastIsActionable]);

  // ------------------------------------------------------------------- commands
  const markSkipTarget = useMemo(() => {
    if (!marks) return null;
    const current = Number(time) || 0;
    for (const key of ['intro', 'recap', 'credits']) {
      const range = marks[key];
      if (!range) continue;
      const start = Number(range.start) || 0;
      const end = Number(range.end) || 0;
      if (end > start && current >= start - 5 && current <= end) {
        return { key, end, label: range.label || (key === 'credits' ? 'Skip credits' : key === 'recap' ? 'Skip recap' : 'Skip intro') };
      }
    }
    return null;
  }, [marks, time]);

  const heights = useMemo(
    () => [...new Set((tracks.video || []).map((track) => Number(track.height)).filter((value) => value > 0))].sort((a, b) => b - a),
    [tracks.video],
  );

  const applyAbLoop = useCallback(
    (patch) => {
      setAbLoop((current) => {
        const next = { ...current, ...patch };
        const el = videoEl;
        if (el && next.a != null && next.b != null && next.b > next.a) {
          const current2 = Number(el.currentTime) || 0;
          if (current2 < next.a || current2 > next.b) {
            try {
              el.currentTime = next.a;
            } catch {}
          }
        }
        return next;
      });
    },
    [videoEl],
  );

  const rotateSource = useCallback(() => {
    if (sourceUrls.length > 1) engine.rotateFallback((rotateIndex + 1) % sourceUrls.length);
    else engine.retry();
  }, [engine, rotateIndex, sourceUrls.length]);

  const openExternal = useCallback((target) => {
    try {
      window.open(String(target), '_blank', 'noopener,noreferrer');
    } catch {}
  }, []);

  const copyText = useCallback(
    async (value, label) => {
      try {
        await navigator.clipboard?.writeText(String(value || ''));
        flash({ kind: 'badge', label });
      } catch {
        setNotice({ tone: 'warn', text: 'The clipboard is blocked here — copy from the address bar instead.' });
      }
    },
    [flash],
  );

  const reportDead = useCallback(() => {
    const incident = {
      at: new Date().toISOString(),
      url: String(url || '').slice(0, 300),
      title: display.title || title || '',
      status,
      error: errorInfo ? { kind: errorInfo.kind, code: errorInfo.code, message: errorInfo.message } : null,
      engine: stats?.engine || 'native',
      ua: String(navigator.userAgent || '').slice(0, 160),
    };
    try {
      const queue = JSON.parse(localStorage.getItem(INCIDENT_QUEUE_KEY) || '[]');
      queue.unshift(incident);
      localStorage.setItem(INCIDENT_QUEUE_KEY, JSON.stringify(queue.slice(0, 50)));
    } catch {}
    try {
      on.onReport?.(incident);
    } catch {}
    flash({ kind: 'badge', label: 'Logged on this device' });
  }, [display.title, errorInfo, flash, on, stats?.engine, status, title, url]);

  // One capture path for both "Save this frame" and freeze: same canvas, same
  // CORS failure mode (a cross-origin stream without CORS headers taints it).
  const captureFrame = useCallback(() => {
    const el = videoEl;
    if (!el || !el.videoWidth) return null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = el.videoWidth;
      canvas.height = el.videoHeight;
      canvas.getContext('2d')?.drawImage(el, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/png');
    } catch {
      return undefined; // undefined = blocked, null = nothing to capture
    }
  }, [videoEl]);

  const snapshot = useCallback(() => {
    const data = captureFrame();
    if (data === null) {
      setNotice({ tone: 'info', text: 'Nothing to capture yet.' });
      return;
    }
    if (data === undefined) {
      setNotice({ tone: 'warn', text: 'This stream is cross-origin, so the browser blocks canvas capture.' });
      return;
    }
    const base = String(display.title || 'jashvibes-frame').replace(/[^\w.-]+/g, '-').slice(0, 60);
    const link = document.createElement('a');
    link.download = `${base}-${fmtTime(Number(videoEl?.currentTime) || 0).replace(':', 'm')}s.png`;
    link.href = data;
    link.click();
    flash({ kind: 'badge', label: 'Frame saved' });
  }, [captureFrame, display.title, flash, videoEl]);

  // Freeze frame: hold the picture while the stream keeps buffering. Useful on
  // live TV when the audio is the point, and as a pause-that-does-not-jitter.
  const toggleFreeze = useCallback(() => {
    if (frozenFrame) {
      setFrozenFrame('');
      return;
    }
    const data = captureFrame();
    if (!data) {
      setNotice({
        tone: 'warn',
        text: data === null ? 'Nothing to freeze yet — the first frame has not painted.' : 'This stream is cross-origin, so the browser blocks canvas capture.',
      });
      return;
    }
    engine.pause();
    setFrozenFrame(data);
    flash({ kind: 'badge', label: 'Frozen' });
  }, [captureFrame, engine, flash, frozenFrame]);

  // A new source or an error must never leave a stale picture on screen.
  useEffect(() => {
    setFrozenFrame('');
  }, [sourceKey, status]);

  const runCommand = useCallback(
    (name, context = {}) => {
      const el = videoEl;
      switch (name) {
        case 'togglePlay':
          engine.togglePlay();
          flash({ kind: el && el.paused ? 'play' : 'pause' });
          vibrate(8);
          break;
        case 'seekBack':
          engine.seekBy(-10);
          flash({ kind: 'back', amount: 10 });
          vibrate(10);
          break;
        case 'seekForward':
          engine.seekBy(10);
          flash({ kind: 'fwd', amount: 10 });
          vibrate(10);
          break;
        case 'seekBack30':
          engine.seekBy(-30);
          flash({ kind: 'back', amount: 30 });
          break;
        case 'seekForward30':
          engine.seekBy(30);
          flash({ kind: 'fwd', amount: 30 });
          break;
        case 'frameBack':
          engine.stepFrame(-1);
          break;
        case 'frameForward':
          engine.stepFrame(1);
          break;
        case 'jumpToPercent': {
          const percent = digitSeekPercent(context.event);
          if (percent !== null && canSeek) {
            engine.jumpToPercent(percent);
            flash({ kind: 'badge', label: `${percent}%` });
          }
          break;
        }
        case 'nudgeVolumeUp':
        case 'nudgeVolumeDown': {
          const delta = name === 'nudgeVolumeUp' ? 0.1 : -0.1;
          engine.setVolume((Number(el?.volume) || 0) + delta);
          flash({ kind: 'badge', label: 'Volume', value: `${Math.round(Math.min(1, Math.max(0, (Number(el?.volume) || 0) + delta)) * 100)}%` });
          break;
        }
        case 'mute':
          engine.toggleMute();
          break;
        case 'brightnessUp':
        case 'brightnessDown': {
          const delta = name === 'brightnessUp' ? 0.1 : -0.1;
          engine.nudgeBrightness(delta);
          const next = Math.min(1, Math.max(0.15, (Number(prefs.brightness) || 1) + delta));
          flash({ kind: 'badge', label: 'Brightness', value: `${Math.round(next * 100)}%` });
          break;
        }
        case 'speedUp':
          engine.nudgeRate(0.25);
          flash({ kind: 'badge', label: 'Speed', value: `${(Number(el?.playbackRate) || 1).toFixed(2)}×` });
          break;
        case 'speedDown':
          engine.nudgeRate(-0.25);
          flash({ kind: 'badge', label: 'Speed', value: `${(Number(el?.playbackRate) || 1).toFixed(2)}×` });
          break;
        case 'speedReset':
          engine.setRate(1);
          flash({ kind: 'badge', label: 'Speed', value: '1×' });
          break;
        case 'toggleFullscreen':
          toggleFullscreen(props.fullscreenTargetRef?.current || wrapRef.current);
          break;
        case 'togglePip':
          togglePip();
          break;
        case 'cycleCaptions':
          // The subtitle sheet is gone from the UI; a stream with no tracks
          // gets a sentence instead of a dead menu.
          if (!engine.cycleCaptions()) setNotice({ tone: 'info', text: 'This stream carries no subtitles.' });
          break;
        case 'openSubtitles':
          // Was "open the subtitle options sheet". The sheet no longer exists,
          // so the key now does the useful thing the sheet's Off/On row did:
          // toggle captions. Same engine call as C.
          if (!engine.cycleCaptions()) setNotice({ tone: 'info', text: 'This stream carries no subtitles.' });
          break;
        case 'subtitleDelayUp':
          engine.shiftSubtitleDelay(250);
          break;
        case 'subtitleDelayDown':
          engine.shiftSubtitleDelay(-250);
          break;
        case 'cycleAudioTrack':
          if (!engine.cycleAudioTrack()) setNotice({ tone: 'info', text: 'This source carries one audio track.' });
          break;
        case 'cycleQuality':
          if (!engine.cycleQuality()) setNotice({ tone: 'info', text: 'This source exposes a single rendition.' });
          break;
        case 'qualityAuto':
          engine.setAutoQuality();
          break;
        case 'toggleAmbient':
          engine.setPref('ambient', !prefs.ambient);
          break;
        case 'toggleStats':
          engine.toggleStats();
          break;
        case 'toggleControls':
          setVisible((current) => !current);
          break;
        case 'lockControls':
          setLocked((current) => !current);
          break;
        case 'freezeFrame':
          toggleFreeze();
          break;
        case 'skipMarks':
          if (markSkipTarget) engine.seekTo(markSkipTarget.end + 0.5);
          break;
        case 'replaySegment':
          engine.seekBy(-10);
          break;
        case 'loopSegment':
          if (abLoop.a != null && abLoop.b != null) applyAbLoop({ a: null, b: null });
          else if (abLoop.a == null) applyAbLoop({ a: Math.floor(Number(time) || 0) });
          else applyAbLoop({ b: Math.ceil(Number(time) || 0) });
          break;
        case 'restart':
          engine.startOver();
          break;
        case 'closeMenus':
          if (browserOpen) setBrowserOpen(false);
          else if (contextMenu) setContextMenu(null);
          else if (menu) setMenu(null);
          else if (locked) setLocked(false);
          else if (isFullscreen) toggleFullscreen(props.fullscreenTargetRef?.current || wrapRef.current);
          break;
        case 'toggleBrowser':
          if (liveBrowser) setBrowserOpen((value) => !value);
          break;
        case 'prevItem':
          onPrev?.();
          break;
        case 'nextItem':
          onNext?.();
          break;
        default:
          return false;
      }
      return true;
    },
    [
      abLoop.a,
      abLoop.b,
      applyAbLoop,
      browserOpen,
      canSeek,
      liveBrowser,
      contextMenu,
      engine,
      flash,
      locked,
      isFullscreen,
      markSkipTarget,
      menu,
      onPrev,
      onNext,
      prefs,
      time,
      toggleFullscreen,
      togglePip,
      toggleFreeze,
      vibrate,
      videoEl,
    ],
  );

  /* No wheel handling on purpose (see usePlayerGestures): the wheel scrolls the page.
     Volume stays on the slider, the buttons and ↑/↓; speed stays in the settings sheet. */

  // ------------------------------------------------------------------ TV remotes
  // On a channel change the element (and sometimes the focused node) is gone,
  // which drops focus to <body> and silences the whole key map. Take it back —
  // but only when nothing else legitimately holds focus.
  useEffect(() => {
    if (typeof document === 'undefined' || !sourceKey) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    wrapRef.current?.focus?.({ preventScroll: true });
  }, [sourceKey]);

  // ------------------------------------------------------------------- keyboard
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && shortcutHelp) { event.preventDefault(); setShortcutHelp(false); return; }
      if (event.key === 'Escape' && (menu || contextMenu || locked)) {
        if (menu) setMenu(null);
        if (contextMenu) setContextMenu(null);
        if (locked) setLocked(false);
        event.preventDefault();
        return;
      }
      if (menu === 'sound' && event.target?.closest?.('[aria-label="Sound mode"]')) {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          const buttons = [...soundMenuRef.current.querySelectorAll('button')];
          const at = buttons.indexOf(document.activeElement);
          buttons[(at + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
          event.preventDefault(); event.stopPropagation();
        }
        return;
      }
      if (event.key === '?' && wrapRef.current?.contains?.(document.activeElement) && !['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target?.tagName) && !event.target?.isContentEditable) { event.preventDefault(); setShortcutHelp((value) => !value); return; }
      const name = commandForKey(event, { enabled: true });
      if (!name) return;
      // Only swallow keys while the player (or fullscreen) has focus, so the
      // page keeps working normally.
      const focused = wrapRef.current?.contains?.(document.activeElement) || document.fullscreenElement === wrapRef.current;
      if (!focused) return;
      if (locked && !(event.key === 'L' || event.key === 'l' || event.shiftKey)) return;
      event.preventDefault();
      event.stopPropagation();
      wake();
      runCommand(name, { event });
    };
    const node = wrapRef.current;
    node?.addEventListener?.('keydown', onKeyDown);
    if (isFullscreen) document.addEventListener?.('keydown', onKeyDown, true);
    return () => {
      node?.removeEventListener?.('keydown', onKeyDown);
      if (isFullscreen) document.removeEventListener?.('keydown', onKeyDown, true);
    };
  }, [contextMenu, isFullscreen, locked, menu, shortcutHelp, runCommand, wake]);

  // ---------------------------------------------------------------- hover preview
  const ratioFromClientX = useCallback((clientX) => {
    const rect = trackRef.current?.getBoundingClientRect?.();
    if (!rect) return 0;
    return Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
  }, []);

  const onTrackHover = useCallback(
    (event) => {
      if (!canSeek || !win) return;
      // Touch drags get the scrub bubble instead — a hover tooltip that can
      // never receive mouseleave would stick on screen after release.
      if (event.pointerType === 'touch') return;
      const rect = trackRef.current?.getBoundingClientRect?.();
      if (!rect) return;
      const ratio = ratioFromClientX(event.clientX);
      setPreview({ x: Math.min(rect.width, Math.max(0, event.clientX - rect.left)), time: win.start + ratio * (win.end - win.start) });
    },
    [canSeek, ratioFromClientX, win],
  );

  // ------------------------------------------------------------------- scrub bar
  const onTrackDown = useCallback(
    (event) => {
      if (!canSeek || !win) return;
      const target = win.start + ratioFromClientX(event.clientX) * (win.end - win.start);
      setScrubValue(target);
      engine.setScrubbing(true, target);
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    [canSeek, engine, ratioFromClientX, win],
  );

  const onTrackMove = useCallback(
    (event) => {
      onTrackHover(event);
      if (scrubValue === null || !win) return;
      const target = win.start + ratioFromClientX(event.clientX) * (win.end - win.start);
      setScrubValue(target);
      engine.setScrubbing(true, target);
    },
    [engine, onTrackHover, ratioFromClientX, scrubValue, win],
  );

  const onTrackUp = useCallback(() => {
    if (scrubValue === null) return;
    engine.seekTo(scrubValue);
    engine.setScrubbing(false);
    setScrubValue(null);
    setPreview(null);
  }, [engine, scrubValue]);

  // A-B loop enforcement (the element, not React state, so it stays frame-exact).
  useEffect(() => {
    const el = videoEl;
    if (!el || abLoop.a == null || abLoop.b == null || abLoop.b <= abLoop.a) return undefined;
    const onTime = () => {
      if (Number(el.currentTime) >= abLoop.b - 0.05) {
        try {
          el.currentTime = abLoop.a;
        } catch {}
      }
    };
    el.addEventListener?.('timeupdate', onTime);
    return () => el.removeEventListener?.('timeupdate', onTime);
  }, [abLoop.a, abLoop.b, videoEl]);


  // A first real gesture restores sound if autoplay forced us muted.
  const unmuteAfterGesture = engine.unmuteAfterGesture;
  useEffect(() => {
    const el = videoEl;
    if (!el) return undefined;
    const unmute = () => {
      if (unmuteAfterGesture()) flash({ kind: 'badge', label: 'Sound on' });
    };
    el.addEventListener?.('touchend', unmute, { once: true });
    el.addEventListener?.('click', unmute, { once: true });
    return () => {
      el.removeEventListener?.('touchend', unmute);
      el.removeEventListener?.('click', unmute);
    };
  }, [flash, unmuteAfterGesture, videoEl]);

  // ------------------------------------------------------------- auto-advance
  useEffect(() => {
    if (compact || live || !nextEpisode?.onPlay || !win) {
      if (skipCountdown !== null) setSkipCountdown(null);
      return undefined;
    }
    const remaining = win.end - (Number(time) || 0);
    if (remaining > AUTO_ADVANCE_LEAD_SECONDS || remaining <= 0) {
      if (skipCountdown !== null) setSkipCountdown(null);
      return undefined;
    }
    setSkipCountdown(Math.max(0, Math.round(remaining)));
    return undefined;
  }, [compact, live, nextEpisode, skipCountdown, time, win]);

  useEffect(() => {
    if (skipCountdown !== 0 || !playing) return undefined;
    const timer = window.setTimeout(() => {
      setSkipCountdown(null);
      try {
        nextEpisode?.onPlay?.();
      } catch {}
    }, 300);
    return () => window.clearTimeout(timer);
  }, [nextEpisode, playing, skipCountdown]);

  // ------------------------------------------------------------- codec warning
  const codecWarning = useMemo(
    () => warnForSource({ url, label: source.label || '', title: display.title || title || '' }),
    [display.title, source.label, title, url],
  );

  // --------------------------------------------------------------- subtitle drop
  const importSubtitleFile = useCallback(
    async (file) => {
      if (!file) return;
      try {
        const text = await (file.text ? file.text() : Promise.reject(new Error('unreadable')));
        const result = engine.addExternalSubtitle(file, String(text || ''));
        if (result?.ok) flash({ kind: 'badge', label: 'Subtitles loaded', value: result.label });
        else setNotice({ tone: 'warn', text: result?.reason || 'That subtitle file could not be read.' });
      } catch {
        setNotice({ tone: 'error', text: 'The subtitle file could not be read.' });
      }
    },
    [engine, flash],
  );

  useEffect(() => {
    const node = wrapRef.current;
    if (!node) return undefined;
    let depth = 0;
    const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');
    const onDragEnter = (event) => {
      if (!hasFiles(event)) return;
      depth += 1;
      setDropTarget(true);
    };
    const onDragLeave = () => {
      depth = Math.max(0, depth - 1);
      if (!depth) setDropTarget(false);
    };
    const onDragOver = (event) => {
      if (hasFiles(event)) event.preventDefault();
    };
    const onDrop = (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDropTarget(false);
      importSubtitleFile(event.dataTransfer?.files?.[0]);
    };
    node.addEventListener?.('dragenter', onDragEnter);
    node.addEventListener?.('dragleave', onDragLeave);
    node.addEventListener?.('dragover', onDragOver);
    node.addEventListener?.('drop', onDrop);
    return () => {
      node.removeEventListener?.('dragenter', onDragEnter);
      node.removeEventListener?.('dragleave', onDragLeave);
      node.removeEventListener?.('dragover', onDragOver);
      node.removeEventListener?.('drop', onDrop);
    };
  }, [importSubtitleFile]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), 7000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // ----------------------------------------------------------------- derived UI

  // A sheet is modal, so Escape must close it whether or not the player still holds focus — losing
  // that focus is easy (clicking a rail row, tabbing out) and with the old page-wide backdrop it left
  // the whole site unclickable with nothing on screen to click: the reported "opened and freezed".
  useEffect(() => {
    if (!menu && !contextMenu) return undefined;
    const onDocKey = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setMenu(null);
      setContextMenu(null);
    };
    document.addEventListener?.('keydown', onDocKey, true);
    return () => document.removeEventListener?.('keydown', onDocKey, true);
  }, [contextMenu, menu]);

  // Say it once, at the moment the scrubber starts lying, rather than every frame afterwards.
  const seekRefusedNotedRef = useRef(false);
  useEffect(() => {
    if (!engine.seekRefused) {
      seekRefusedNotedRef.current = false;
      return;
    }
    if (seekRefusedNotedRef.current) return;
    seekRefusedNotedRef.current = true;
    setNotice({
      tone: 'warn',
      text: 'This file has no seek index the browser can use, so a long jump would mean re-reading it from the start. Scrubbing stays inside what has downloaded, and playback will not restart at 0.',
    });
  }, [engine.seekRefused]);
  // The pill names what you are watching: a labeled stream's resolution
  // ("1080p") when the page discovered streams, else the engine's rendition
  // state ("Auto" / the locked height). Same words the quality list prints.
  const activeStreamEntry = sources[rotateIndex];
  const activeStreamQuality =
    typeof activeStreamEntry === 'string' ? '' : String(activeStreamEntry?.quality || '').match(/^(?:\d{3,4}p|4K)$/i)?.[0] || '';
  const renditionLabel = prefs.qualityAuto || !prefs.qualityHeight ? 'Auto' : Number(prefs.qualityHeight) >= 2160 ? '4K' : `${prefs.qualityHeight}p`;
  const qualityLabel = activeStreamQuality || renditionLabel;

  /*
   * The line under the deck's title. Every part of it is something the player
   * already knows — the chosen rendition, how many sources it can fall back
   * through, and whether this is a live edge or a file. It replaces the old
   * habit of printing the same facts as three separate pills in the bar.
   */
  const deckMeta = useMemo(() => {
    const parts = [qualityLabel];
    const count = sources.length;
    if (count > 1) parts.push(`${count} sources`);
    parts.push(wantsLive ? 'Live' : 'On demand');
    // The codec warning is a chip in the top bar, with the detail in its tooltip.
    // Printing it twice made the frame look like it did not trust either one.
    return parts.filter(Boolean).join('  ·  ');
  }, [qualityLabel, sources.length, wantsLive]);

  const subtitleOn = (tracks.text || []).some((track) => track.active) || Boolean(engine.externalSubtitle);
  // No control that controls nothing: the CC toggle exists only when there is
  // a track to toggle — embedded, or a file the viewer dropped on the player.
  const hasSubtitles = (tracks.text || []).length > 0 || Boolean(engine.externalSubtitle);

  const contextItems = useMemo(() => {
    const items = [];
    if (url) items.push({ id: 'copy', label: 'Copy stream URL', icon: PATHS.copy, onSelect: () => copyText(url, 'Stream URL copied') });
    if (display.title || title) items.push({ id: 'copy-title', label: 'Copy title', icon: PATHS.copy, onSelect: () => copyText(display.title || title, 'Title copied') });
    items.push('---');
    items.push({ id: 'stats', label: engine.showStats ? 'Hide stats' : 'Show stats', icon: PATHS.stats, hint: 'I', onSelect: () => engine.toggleStats() });
    items.push({ id: 'snapshot', label: 'Save this frame', icon: PATHS.camera, onSelect: snapshot });
    items.push({ id: 'freeze', label: frozenFrame ? 'Unfreeze frame' : 'Freeze frame', icon: PATHS.camera, hint: '⇧F', onSelect: toggleFreeze });
    items.push({ id: 'retry', label: 'Force retry', icon: PATHS.refresh, onSelect: () => engine.retry() });
    if (sourceUrls.length > 1) items.push({ id: 'rotate', label: 'Next source', icon: PATHS.next, onSelect: rotateSource });
    items.push('---');
    items.push({ id: 'report', label: 'Report dead', icon: PATHS.warning, hint: 'on device', onSelect: reportDead });
    return items;
  }, [copyText, display.title, engine, frozenFrame, reportDead, rotateSource, snapshot, sourceUrls.length, title, toggleFreeze, url]);

  // ---------------------------------------------------------------------- render
  // The viewer's picture choice (Fill / 4:3 / scope / stretch…) is inline style, so it beats the
  // class-level `object-contain` without re-laying out the frame. `auto` returns {} and the class wins.
  const aspectMode = isAspectMode(prefs.aspect) ? prefs.aspect : 'auto';
  const videoNode = children || (
    <video
      key={audioElementVersion}
      ref={setVideoRef}
      playsInline
      autoPlay={autoPlay}
      preload="auto"
      className="absolute inset-0 h-full w-full bg-black object-contain"
      style={pictureStyle(aspectMode)}
      onClick={coarse ? undefined : () => runCommand('togglePlay')}
    />
  );

  if (compact) {
    return (
      <div
        ref={wrapRef}
        data-dvp="root"
        data-dvp-compact="1"
        tabIndex={-1}
        // Every child of this variant is absolutely positioned (video, spinner, overlays, bar), so the
        // root needs the caller's box: h-full/w-full is the contract. Without it a compact player inside
        // an aspect-ratio wrapper collapsed to 0px and showed nothing at all.
        className={`group/player relative isolate h-full w-full overflow-hidden rounded-xl bg-black text-white outline-none ${className}`}
      >
        {videoNode}
        {status !== 'ready' && status !== 'error' ? <Spinner label={statusMessage || attemptNote || 'Loading…'} /> : null}
        {status === 'error' ? (
          <div className="absolute inset-0 z-30 grid place-items-center bg-black/80 p-2 text-center">
            <p className="line-clamp-3 px-1 text-[11px] font-bold leading-snug text-red-200">{errorInfo?.message || 'Preview failed.'}</p>
            <button type="button" onClick={() => engine.retry()} className="mt-2 rounded-full border border-white/20 px-3 py-1 text-[10px] font-black uppercase tracking-wider text-white/80">
              Retry
            </button>
          </div>
        ) : null}
        <div
          data-dvp="controls"
          className={`pointer-events-none absolute inset-x-0 bottom-0 z-30 flex items-center gap-1.5 bg-gradient-to-t from-black/90 to-transparent px-2 pb-1.5 pt-6 transition-opacity ${
            visible || status !== 'ready' ? 'opacity-100' : 'pointer-events-none opacity-0 invisible'
          }`}
        >
          <button
            type="button"
            data-jash-command="togglePlay"
            onClick={() => runCommand('togglePlay')}
            aria-label={playing ? 'Pause preview' : 'Play preview'}
            className="pointer-events-auto grid h-8 w-8 place-items-center rounded-full text-white transition hover:bg-white/10"
          >
            <Icon d={playing ? PATHS.pause : PATHS.play} className="h-4 w-4" />
          </button>
          <span className="min-w-0 flex-1 truncate text-[10px] font-black uppercase tracking-[0.18em] text-white/70">
            {live && !canSeek
              ? null
              : `${fmtTime(shownTime - (win?.start || 0))}${timeLabel ? ` / ${fmtTime(timeLabel.total)}` : ''}`}
          </span>
          <button
            type="button"
            data-jash-command="restart"
            onClick={() => engine.retry()}
            aria-label="Reload preview"
            className="pointer-events-auto grid h-8 w-8 place-items-center rounded-full text-white/70 transition hover:text-white"
          >
            <Icon d={PATHS.refresh} className="h-4 w-4" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={wrapRef}
      data-dvp="root"
      tabIndex={0}
      role="region"
      aria-label={`${display.title || title || 'Video'} player`}
      onPointerMove={(event) => {
        if (event.pointerType && event.pointerType !== 'mouse') return;
        const previous = pointerPositionRef.current;
        if (!previous || previous.x !== event.clientX || previous.y !== event.clientY) {
          pointerPositionRef.current = { x: event.clientX, y: event.clientY }; wake();
        }
      }}
      onMouseMove={(event) => {
        // Some Samsung TV browsers only emit legacy mouse events. Ignore repeated
        // stationary events, which otherwise keep resetting the idle timer.
        const previous = pointerPositionRef.current;
        if (!previous || previous.x !== event.clientX || previous.y !== event.clientY) {
          pointerPositionRef.current = { x: event.clientX, y: event.clientY }; wake();
        }
      }}
      onContextMenu={(event) => {
        if (event.target?.closest?.('[data-dvp="controls"]')) return;
        event.preventDefault();
        setContextMenu({ x: event.clientX, y: event.clientY });
      }}
      className={`group/player jv-native-cursor relative isolate overflow-hidden bg-black text-white outline-none focus-visible:ring-2 focus-visible:ring-[#a893ff]/60${visible ? '' : ' jv-idle'} ${isFullscreen ? ' jvp-fullscreen' : ''} ${aspectClass(
        display.aspect,
      )} ${landscapePhone ? 'jv-landscape-phone' : ''} ${className}`}
    >
      {videoNode}
      {shortcutHelp ? <div className="absolute inset-0 z-[110] grid place-items-center bg-black/80 p-4" role="dialog" aria-label="Player keyboard shortcuts"><div className="rounded-xl border border-white/20 bg-zinc-950 p-5 text-sm"><h2 className="font-bold">Keyboard shortcuts</h2><p className="mt-2">Space: play or pause · ← / →: seek · ↑ / ↓: volume</p><p className="mt-2">F: fullscreen · M: mute · S: subtitles · ?: this help</p><button type="button" className="mt-4 rounded border border-white/30 px-3 py-1" onClick={() => { setShortcutHelp(false); wrapRef.current?.focus(); }}>Close</button></div></div> : null}

      {debugPlayer ? (
        <div className="pointer-events-none absolute left-2 top-2 z-[100] max-w-[75%] whitespace-pre-wrap rounded-lg bg-black/85 p-2 font-mono text-[10px] leading-relaxed text-lime-200">
          {JSON.stringify({ visible, playing, status, menu: Boolean(menu), ctx: Boolean(contextMenu), scrub: scrubValue, jog: jog?.seconds ?? null, hold2x, locked, notice: Boolean(notice), skip: skipCountdown, err: Boolean(errorInfo), t: Math.round(Number(time) || 0) }, null, 1)}
        </div>
      ) : null}

      {!audioOnly && !locked ? (
        <div data-dvp="gestures" className="absolute inset-0 z-10 touch-none select-none" {...layerProps} />
      ) : null}

      {dropTarget ? (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center bg-black/60">
          <p className="rounded-full border border-[#a893ff]/45 bg-[#0a0714]/90 px-4 py-2 text-[12.5px] font-bold tracking-wide text-[#f4f1ff] shadow-[0_14px_44px_rgba(0,0,0,0.55)]">Release to load subtitles</p>
        </div>
      ) : null}

      {status === 'loading' || status === 'buffering' || (status === 'recovering' && !errorInfo) ? (
        <Spinner label={status === 'recovering' ? attemptNote || 'Recovering…' : statusMessage || 'Buffering stream…'} />
      ) : null}

      <CenterPulse pulse={pulse} />
      {hold2x ? <HoldBadge rate={2} /> : null}
      {bubble ? (
        <div
          className="pointer-events-none absolute z-30 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/10 bg-black/75 px-3 py-1.5 text-center backdrop-blur"
          style={{ left: bubble.x, top: bubble.y }}
        >
          <p className="text-[9px] font-black uppercase tracking-[0.18em] text-white/55">{bubble.label}</p>
          <p className="text-[13px] font-black tabular-nums text-white">{bubble.value}</p>
        </div>
      ) : null}
      {jog ? <TimeBubble label="Scrub" seconds={jog.seconds} delta={jog.delta} /> : null}

      {status === 'error' && errorInfo ? (
        <ErrorCard
          info={errorInfo}
          url={url}
          online={online}
          onRetry={() => engine.retry()}
          onRotate={rotateSource}
          onRefreshToken={() => {
            engine.switchSource({ keepPosition: true });
            setNotice({ tone: 'info', text: 'Refreshing access… use Live Service → Tools if this keeps happening.' });
          }}
          onDropDrm={() => engine.retry()}
          onExternal={openExternal}
          onReport={reportDead}
        />
      ) : null}

      {frozenFrame ? (
        <div data-dvp="controls" className="absolute inset-0 z-[25] flex items-center justify-center bg-black">
          <img src={frozenFrame} alt="Frozen frame" className="h-full w-full object-contain" />
          <button
            type="button"
            data-jash-command="freezeFrame"
            onClick={toggleFreeze}
            className="absolute bottom-24 left-1/2 -translate-x-1/2 rounded-full border border-white/20 bg-black/75 px-4 py-2 text-[11px] font-black uppercase tracking-wider text-white backdrop-blur transition hover:border-[#a893ff]/60"
          >
            Unfreeze
          </button>
        </div>
      ) : null}

      {locked ? <LockedOverlay onUnlock={() => setLocked(false)} /> : null}

      {/* The deck carries the title now. This bar keeps navigation and real state —
          the two of them used to print the same words at opposite ends of the frame. */}
      <TopBar
        title={null}
        subtitle={null}
        visible={visible || status !== 'ready'}
        onPrev={onPrev}
        onNext={onNext}
        badges={[
          display.badges,
          codecWarning.risky ? (
            <span key="codec" className="rounded-full border border-amber-300/40 bg-amber-950/60 px-2 py-0.5 text-[9px] font-black uppercase tracking-wider text-amber-200" title={codecWarning.notes.join(' · ')}>
              {codecWarning.tags.join(' / ')}
            </span>
          ) : null,
          !online ? <span key="offline" className="rounded-full border border-red-400/40 bg-red-950/60 px-2 py-0.5 text-[9px] font-black uppercase tracking-wider text-red-200">Offline</span> : null,
        ]}
      />


      {markSkipTarget ? <SkipButton label={markSkipTarget.label} side="right" onClick={() => engine.seekTo(markSkipTarget.end + 0.5)} /> : null}

      {skipCountdown !== null && nextEpisode ? (
        <NextEpisodePill
          label={nextEpisode.label || 'Next episode'}
          secondsLeft={skipCountdown}
          onPlay={() => {
            setSkipCountdown(null);
            try {
              nextEpisode.onPlay?.();
            } catch {}
          }}
          onCancel={() => setSkipCountdown(null)}
        />
      ) : null}

      {/*
        Fullscreen keeps the picture, and nothing else. A 3px progress hairline used to
        be pinned to the bottom of the frame here — the one thing that stayed on screen
        after the deck left. It came out on request: nothing is allowed to sit at the
        bottom edge while a film is playing. The deck still knows where you are, and the
        arrow keys still seek without waking it.
      */}

      {notice ? (
        <NoticeBar
          tone={notice.tone}
          action={notice.action ? { ...notice.action, onClick: () => { const fn = notice.action.onClick; setNotice(null); fn?.(); } } : null}
        >
          {notice.text}
        </NoticeBar>
      ) : null}

      <StatsPanel stats={engine.showStats ? stats : null} model={model} source={url} status={status} />

      <div
        data-dvp="controls"
        onPointerDown={wake}
        className={`jvp-chrome absolute inset-x-0 bottom-0 z-30 pb-[max(env(safe-area-inset-bottom),0.25rem)] ${
          visible ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0 invisible'
        }`}
      >
        {/* The film's deck. It carries the title in the display serif, so the frame
            itself says what is playing — the page's own heading is off-screen in
            fullscreen, and a bare row of icons never did. */}
        <div className="jvp-deck">
          {/* One head line: what is playing, and how far in. The runtime left the
              control row so that row has room for real touch targets. */}
          <div className="jvp-deck-head">
            <p className="jvp-film">{display.title || title || 'Untitled'}</p>
            {timeLabel ? (
              <p
                data-dvp="runtime"
                title={`${timeLabel.short} of ${fmtTime(timeLabel.total)}`}
                className="jvp-runtime"
              >
                <span className="sr-only">Playback time </span>
                {timeLabel.short}
                <span className="jvp-runtime-total"> / {fmtTime(timeLabel.total)}</span>
                <span className="sr-only"> of {fmtTime(timeLabel.total)}</span>
              </p>
            ) : null}
          </div>
        {canSeek ? (
          <div
            ref={trackRef}
            className={`jvp-track group/track relative cursor-pointer touch-none select-none${scrubValue !== null ? ' is-scrubbing' : ''}`}
            title={engine.seekRefused ? 'The browser cannot jump ahead in this file: you can scrub within what has downloaded' : undefined}
            onPointerDown={onTrackDown}
            onPointerMove={onTrackMove}
            onPointerUp={onTrackUp}
            onPointerCancel={onTrackUp}
            onLostPointerCapture={onTrackUp}
            onMouseMove={onTrackHover}
            onMouseLeave={() => setPreview(null)}
          >
            {/* The rail is a hairline; the target is 20 px. A 16:9 frame on a
                390 px phone is ~200 px tall, so a permanent fat bar is not an
                option — the height appears under the thumb instead. */}
            <div className="jvp-track-hit">
              <div className="jvp-track-rail">
                <div className="jvp-track-buffer" style={{ width: `${bufferedRatio * 100}%` }} />
                {abLoop.a != null && win && winLength > 0 ? (
                  <div
                    className="jvp-track-loop"
                    style={{
                      left: `${((abLoop.a - win.start) / winLength) * 100}%`,
                      width: `${(((abLoop.b ?? Number(time)) - abLoop.a) / winLength) * 100}%`,
                    }}
                  />
                ) : null}
                <div className="jvp-track-fill" style={{ width: `${playedRatio * 100}%` }} />
              </div>
              <div className="jvp-thumb" style={{ left: `${playedRatio * 100}%` }} />
            </div>
            <ScrubPreview preview={preview} poster={display.poster || poster} seconds={preview ? { time: preview.time } : null} />
            {engine.seekRefused ? (
              <p className="pointer-events-none absolute -top-3 right-0 rounded-full bg-black/70 px-2 py-0.5 text-[9px] font-black uppercase tracking-wider text-amber-200/85">
                scrub limited to downloaded
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="jvp-transport">
          <button
            type="button"
            data-jash-command="togglePlay"
            onClick={() => runCommand('togglePlay')}
            aria-label={playing ? 'Pause' : 'Play'}
            className="jvp-orb jvp-orb-sm mr-0.5 shrink-0 active:scale-95"
          >
            <Icon d={playing ? PATHS.pause : PATHS.play} className="h-[17px] w-[17px]" />
          </button>

          {canSeek ? (
            <>
              <button
                type="button"
                data-jash-command="seekBack"
                onClick={() => runCommand('seekBack')}
                aria-label="Back 10 seconds"
                title="Back 10s (arrowleft)"
                className="jvp-icon-btn"
              >
                <Icon d={PATHS.back10} className="h-[17px] w-[17px]" />
              </button>
              <button
                type="button"
                data-jash-command="seekForward"
                onClick={() => runCommand('seekForward')}
                aria-label="Forward 10 seconds"
                title="Forward 10s (arrowright)"
                className="jvp-icon-btn"
              >
                <Icon d={PATHS.fwd10} className="h-[17px] w-[17px]" />
              </button>
              {/* Elapsed / total runtime, back in the transport row. Kept to the
                  width of a clock: phones read elapsed only, and the scrub
                  tooltip still carries the precise hover time. */}
            </>
          ) : null}

          <div className="group/vol hidden items-center sm:flex">
            <button
              type="button"
              data-jash-command="mute"
              onClick={() => runCommand('mute')}
              aria-label={videoEl?.muted ? 'Unmute' : 'Mute'}
              className="jvp-icon-btn"
            >
              <Icon d={videoEl?.muted || (Number(videoEl?.volume) || 0) === 0 ? PATHS.mute : PATHS.vol} className="h-[17px] w-[17px]" />
            </button>
            <input
              data-jash-command="nudgeVolumeUp"
              type="range"
              min="0"
              max="1"
              step="0.05"
              aria-label="Volume"
              value={Number(videoEl?.volume ?? prefs.volume)}
              onChange={(event) => engine.setVolume(Number(event.target.value))}
              className="jvp-vol group-hover/vol:w-20 group-hover/vol:opacity-100"
            />
          </div>

          <div className="flex-1" />
          {source.fileAudio ? <span className="mx-2 max-w-[35%] truncate text-[10px] font-semibold text-white/75 sm:text-xs" title={`File audio: ${source.fileAudio}`} aria-label={`File audio: ${source.fileAudio}`}>File: {source.fileAudio}</span> : null}

          <div className="flex items-center gap-0.5 sm:gap-0.5">
            {!children && !videoElProp ? <button type="button" className="jvp-pill-btn" aria-label={`Sound mode: ${theatre.mode}`} aria-haspopup="dialog" aria-expanded={menu === 'sound'} onClick={() => setMenu(menu === 'sound' ? null : 'sound')}>Sound</button> : null}
            {/* Four controls, one tap each. The old bar hid most of its pills
                behind breakpoints and stuffed the rest into a settings sheet;
                every one of these is reachable on every device, and each is
                rendered only when it can actually do something. */}
            {/* Fullscreen is the film and the transport. The quality/source panel
                belongs to the page, so its door is not rendered while the frame
                owns the screen. */}
            {!isFullscreen ? <button
              type="button"
              onClick={() => setMenu(menu === 'quality' ? null : 'quality')}
              aria-haspopup="dialog"
              aria-expanded={menu === 'quality'}
              aria-label={`Playback settings: quality ${qualityLabel}`}
              className="jvp-pill-btn"
            >
              {/* One control, one panel. Quality and source used to be two
                  dropdowns wearing two labels; the panel below holds both. */}
              <span className="flex items-center gap-1.5">
                <Icon d={PATHS.gear} className="h-[15px] w-[15px]" />
                <span className="hidden sm:inline">{qualityLabel}</span>
              </span>
            </button> : null}

            <button
              type="button"
              onClick={() => setMenu(menu === 'aspect' ? null : 'aspect')}
              aria-haspopup="dialog"
              aria-expanded={menu === 'aspect'}
              aria-label={`Aspect ratio: ${aspectLabel(aspectMode)}`}
              className="jvp-pill-btn jvp-pill-btn-wide"
            >
              {aspectLabel(aspectMode)}
            </button>

            {hasSubtitles ? (
              <button
                type="button"
                data-jash-command="cycleCaptions"
                onClick={() => runCommand('cycleCaptions')}
                aria-label={subtitleOn ? 'Subtitles on' : 'Subtitles off'}
                aria-pressed={subtitleOn}
                title="Subtitles (C)"
                className={`jvp-icon-btn${subtitleOn ? ' is-on' : ''}`}
              >
                <span className="text-[10px] font-black tracking-wide">CC</span>
              </button>
            ) : null}

            {canPip ? (
              <button
                type="button"
                data-jash-command="togglePip"
                onClick={() => togglePip()}
                aria-label={pipActive ? 'Exit picture in picture' : 'Picture in picture'}
                aria-pressed={pipActive}
                title="Picture in picture (P)"
                className={`jvp-icon-btn${pipActive ? ' is-on' : ''}`}
              >
                <Icon d={PATHS.pip} className="h-[17px] w-[17px]" />
              </button>
            ) : null}

            {canFullscreen ? (
              <button
                type="button"
                data-jash-command="toggleFullscreen"
                onClick={() => toggleFullscreen(props.fullscreenTargetRef?.current || wrapRef.current)}
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                className="jvp-icon-btn"
              >
                <Icon d={isFullscreen ? PATHS.fsExit : PATHS.fs} className="h-[17px] w-[17px]" />
              </button>
            ) : null}
            {liveBrowser ? (
              <button
                type="button"
                data-jash-command="toggleBrowser"
                onClick={() => runCommand('toggleBrowser')}
                aria-label="Channels"
                aria-pressed={browserOpen}
                title="Channels (G)"
                className={`jvp-icon-btn${browserOpen ? ' is-on' : ''}`}
              >
                <Icon d={PATHS.grid} className="h-5 w-5" />
              </button>
            ) : null}
          </div>
        </div>
        </div>
      </div>

      {menu === 'quality' ? (
        <QualityMenu
          streams={labeledSources}
          activeIndex={rotateIndex}
          onPickStream={(index) => {
            // Same path the old sources sheet used: the engine switches with
            // the position kept, and the page is told so its own dropdown
            // re-syncs to the stream that is actually playing.
            engine.rotateFallback(index);
            try {
              onPickSource?.(index);
            } catch {}
            setMenu(null);
          }}
          heights={heights}
          auto={Boolean(prefs.qualityAuto)}
          activeHeight={Number(prefs.qualityHeight) || 0}
          onPickHeight={(height) => engine.selectQualityHeight(height)}
          onAuto={() => engine.setAutoQuality()}
          coarse={coarse}
          onClose={() => setMenu(null)}
          note={codecWarning.risky ? `Codec flags: ${codecWarning.tags.join(', ')} — this file may not decode on some phones.` : undefined}
          liveStreams={Array.isArray(liveStreams) ? liveStreams : []}
          onPickLiveStream={(id) => { onPickLiveStream?.(id); setMenu(null); }}
        />
      ) : null}
      {menu === 'sound' ? (
        <div ref={soundMenuRef} data-dvp="controls" role="dialog" aria-label="Sound mode" className="jvp-sheet absolute bottom-24 right-2 z-50 w-72 max-w-[90%] rounded-2xl p-4 text-white">
          <p className="mb-2 text-sm font-bold">Sound mode</p>
          <p className="mb-3 text-xs text-white/70">Theatre is simulated surround for stereo sources, not Dolby. Select Original for untouched audio.</p>
          {[['original', 'Original'], ['stereo', 'Theatre Stereo'], ['surround', 'Theatre 5.1']].map(([value, label]) => <button key={value} type="button" className="jvp-panel-row" aria-pressed={theatre.mode === value} onClick={() => theatre.activate(value)}>{label}{theatre.mode === value ? ' ✓' : ''}</button>)}
          {theatre.message ? <p role="status" className="mt-2 text-xs text-white/75">{theatre.message}</p> : null}
          <button type="button" className="jvp-panel-row mt-2" onClick={() => { setMenu(null); wrapRef.current?.focus(); }}>Close</button>
        </div>
      ) : null}
      {menu === 'aspect' ? (
        <AspectMenu
          aspect={aspectMode}
          onPick={(value) => {
            if (!isAspectMode(value)) return;
            engine.setPref('aspect', value);
            setNotice({ tone: 'info', text: `Aspect ratio: ${aspectLabel(value)}` });
          }}
          coarse={coarse}
          onClose={() => setMenu(null)}
        />
      ) : null}

      {contextMenu ? <ContextMenu x={contextMenu.x} y={contextMenu.y} items={contextItems} onClose={() => setContextMenu(null)} /> : null}

      {liveBrowser ? (
        <ChannelDrawer
          open={browserOpen}
          items={liveBrowser.items || []}
          catalogs={liveBrowser.catalogs || []}
          category={liveBrowser.category || 'all'}
          onCategory={liveBrowser.onCategory}
          activeId={liveBrowser.activeId || ''}
          onPick={(item, info) => {
            liveBrowser.onPick?.(item);
            wake();
            if (info?.via === 'keyboard') setBrowserOpen(false);
          }}
          onClose={() => setBrowserOpen(false)}
        />
      ) : null}

      {engine.subtitleCss ? <style>{`/* jashvibes subtitle style */${engine.subtitleCss}`}</style> : null}

      {ambientActive && typeof document !== 'undefined'
        ? createPortal(<div data-dvp="ambient" className="pointer-events-none fixed inset-0 z-[45] bg-black/75 backdrop-blur-[1.5px] transition-opacity duration-700" />, document.body)
        : null}
    </div>
  );
}

export default JashPlayer;
