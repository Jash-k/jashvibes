'use client';
import { lyricRequestMetadata, LYRICS_MATCH_VERSION } from '@/lib/lyricsMatch';
import { createLyricsController } from '@/lib/lyricsController';
import { chooseUpcoming } from '@/lib/musicQueueNext';
import { MusicContext } from './MusicContext';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { useAudioPlayback } from '@/hooks/useAudioPlayback';
import { useTheatreSound } from '@/hooks/useTheatreSound';
import { MEDIA_FOCUS_EVENT, claimMediaFocus, hasMediaFocus } from '@/lib/player/mediaFocus';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { readSessionCache, restoreScroll, saveScroll, writeSessionCache } from '@/lib/clientCache';
import { takeWarm } from '@/lib/sectionWarm';
import {
  artistChipsFromTrack,
  chooseBestQuality,
  dedupeQueue,
  emptySearchResults,
  formatTime,
  isHlsUrl,
  MU_MINI_DRAG_CLOSE_PX,
  muCurtainPosition,
  muCurtainVars,
  muLyricRows,
  muQualityChips,
  normalizeSearchResults,
  parseSyncedLyrics,
  plainFromSyncedLyrics,
  searchResultCount,
  trackKey,
} from '@/lib/musicCore';

const MUSIC_CACHE_KEY = 'jash:music:v11';
const SONG_DETAIL_CACHE_KEY = 'jash:music:songs:v1';
const FAVORITES_KEY = 'jash_music_favorites';
const RECENTS_KEY = 'jash_music_recents';
const AUTH_STORAGE_KEY = 'jash_theatre_access_token';
const VOLUME_KEY = 'jash_music_volume';
const MUTED_KEY = 'jash_music_muted';
const LYRIC_WINDOW = 7;

// The library is restored before the first paint, so a switch into Music shows the library
// rather than a loading state. On the server there is nothing to restore.
const useRestoreEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;



function useMusicController(enabled) {

  const videoRef = useRef(null);
  const [audioElement, setAudioElement] = useState(null);
  const [audioVersion, setAudioVersion] = useState(0);
  const [audioCorsUrl, setAudioCorsUrl] = useState('');
  const setAudioRef = useCallback((el) => { videoRef.current = el; setAudioElement(el); }, []);
  const restoreAudio = useCallback((state) => { setAudioCorsUrl(''); setShouldAutoplay(Boolean(state.playing)); setAudioVersion((v) => v + 1); }, []);
  const prepareAudio = useCallback((state) => { setAudioCorsUrl(state.url); setShouldAutoplay(Boolean(state.playing)); setAudioVersion((v) => v + 1); }, []);
  const theatre = useTheatreSound(audioElement, restoreAudio, prepareAudio);
  const homeReady = useRef(false), homeRequest = useRef(null), lastHomeRead = useRef(0);
  const facetsRef = useRef({});
  const [facet, setFacet] = useState({ id: '', status: 'idle', items: [], error: '' });
  const [facets, setFacets] = useState({});
  const facetGeneration = useRef({});
  const facetRequests = useRef({});
  useEffect(() => () => Object.values(facetRequests.current).forEach((request) => request.abort()), []);
  const [trending, setTrending] = useState({ status: 'idle', items: [], error: '' });
  const [fresh, setFresh] = useState({ status: 'idle', tracks: [], albums: [], error: '' });
  // What is on screen right now, so a reload knows whether it is a refresh or the first load.
  const trendingRef = useRef(trending), freshRef = useRef(fresh);
  useEffect(() => { trendingRef.current = trending; }, [trending]);
  useEffect(() => { freshRef.current = fresh; }, [fresh]);
  const [lyricAutoScroll, setLyricAutoScroll] = useState(true);
  // Wired in the Lyric Lounge's Focus toggle: dims every line but the one being sung.
  const [lyricBlur, setLyricBlur] = useState(false);
  const [lyricOffset, setLyricOffset] = useState(0);
  const [crudQuery, setCrudQuery] = useState('');

  const playerRef = useRef(null);
  const songCacheRef = useRef(new Map());
  const prefetchingRef = useRef(new Set());
  const autoAdvanceRef = useRef(false);
  const activeLyricRef = useRef(null);
  const [query, setQuery] = useState('');
  const [home, setHome] = useState({ sections: [], artists: [], playlists: [], releases: { tracks: [], albums: [] } });
  const [searchResults, setSearchResults] = useState(() => emptySearchResults());
  const [selectedCollection, setSelectedCollection] = useState(null);
  const [queue, setQueue] = useState([]);
  const [active, setActive] = useState(null);
  const [activeDetail, setActiveDetail] = useState(null);
  const [showMiniPlayer, setShowMiniPlayer] = useState(false);
  const dragStartRef = useRef(null);
  const [dragDy, setDragDy] = useState(0);
  const [showSongCrud, setShowSongCrud] = useState(false);
  const [quality, setQuality] = useState('');
  const [status, setStatus] = useState('loading');
  const [searchStatus, setSearchStatus] = useState('idle');
  const [collectionStatus, setCollectionStatus] = useState('idle');
  const [playerStatus, setPlayerStatus] = useState('idle');
  const [isPlaying, setIsPlaying] = useState(false);
  const [shouldAutoplay, setShouldAutoplay] = useState(false);
  const [shuffleEnabled, setShuffleEnabled] = useState(false);
  const [repeatMode, setRepeatMode] = useState('off');
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [showLyrics, setShowLyrics] = useState(true);
  const [centerTab, setCenterTab] = useState('lyrics');
  const [cardHidden, setCardHidden] = useState(false);
  const [mSearch, setMSearch] = useState(false);
  const searchRef = useRef(null);
  const [lyricState, setLyricState] = useState({ status: 'idle', lyrics: '', data: {} });
  const [lyricRejection, setLyricRejection] = useState(0);
  const lyricController = useRef(null);
  if (!lyricController.current) lyricController.current = createLyricsController({ onChange: setLyricState });
  const lyricsKey = trackKey(active);
  const lyricDetail = activeDetail && trackKey(activeDetail) === lyricsKey ? activeDetail : null;
  const lyricMetadata = lyricRequestMetadata(lyricDetail || active || {}, active || {});
  let rejectedLyrics = [];
  try { rejectedLyrics = JSON.parse(window.localStorage.getItem('jash_rejected_lyrics_v1') || '{}')[lyricsKey] || []; } catch {}
  const lyricParams = { ...lyricMetadata, duration: String(lyricMetadata.duration || ''),
    id: String(lyricDetail?.trackId || active?.trackId || ''), seokey: active?.seokey || '',
    exclude: rejectedLyrics.filter(value => /^\d+$/.test(value)).join(','), skipSaavn: rejectedLyrics.includes('saavn') ? '1' : '0' };
  const lyricSignature = JSON.stringify([LYRICS_MATCH_VERSION, lyricsKey, lyricParams, lyricRejection]);
  // Lyrics no longer wait for the song-detail request. The track already carries
  // enough identity to look up safely, and gating on detail meant a failed detail
  // call (a deployment with no working audio mirror) silenced the lyric stage even
  // though lyrics come from an unrelated provider. When detail lands, lyricParams
  // gains album/id, the signature changes, and the controller refreshes with the
  // richer metadata — so the first answer is early, and the second is exact.
  // What the lyric picker needs to ask for alternatives: the song's own identity, without this
  // device's rejections — a record you rejected once must still be offered in the list.
  const lyricSong = { title: lyricMetadata.title || '', artist: lyricMetadata.artist || '',
    album: lyricMetadata.album || '', duration: Number(lyricMetadata.duration) || 0,
    id: String(lyricDetail?.trackId || active?.trackId || '') };
  const lyricReady = Boolean(lyricsKey);
  // Scope output during render, before effects run: never flash the previous song's state.
  const lyricsData = lyricState.signature === lyricSignature ? lyricState.data : { loadedFor: lyricsKey };
  const lyrics = lyricState.signature === lyricSignature ? lyricState.lyrics : '';
  const lyricsStatus = !lyricsKey ? 'idle' : lyricState.signature === lyricSignature ? lyricState.status : 'loading';
  const [error, setError] = useState('');
  const collectionGeneration = useRef(0), collectionRequest = useRef(null), currentTrackRef = useRef(''), attemptedAudio = useRef(new Set()), refreshAudio = useRef(false), playbackGeneration = useRef(0), initialized = useRef(false);
  const [homeWarning, setHomeWarning] = useState('');
  const [favorites, setFavorites] = useState([]);
  const [recents, setRecents] = useState([]);

  useEffect(() => {
    try {
      setFavorites(JSON.parse(window.localStorage.getItem(FAVORITES_KEY) || '[]'));
      setRecents(JSON.parse(window.localStorage.getItem(RECENTS_KEY) || '[]'));
      // Always start audible. Mobile has no volume UI, so never restore a saved mute/0 volume there.
      const savedVolume = Number(window.localStorage.getItem(VOLUME_KEY));
      const nextVolume = Number.isFinite(savedVolume) && savedVolume > 0.05 ? Math.min(1, Math.max(0, savedVolume)) : 1;
      setVolume(nextVolume);
      setMuted(false);
      window.localStorage.setItem(VOLUME_KEY, String(nextVolume));
      window.localStorage.setItem(MUTED_KEY, '0');
      const cachedSongs = JSON.parse(window.sessionStorage.getItem(SONG_DETAIL_CACHE_KEY) || '{}');
      Object.entries(cachedSongs).forEach(([key, value]) => songCacheRef.current.set(key, value));
    } catch {}
  }, []);

  const loadHome = useCallback(async () => {
    homeRequest.current?.abort();
    const controller = new AbortController(); homeRequest.current = controller;
    // With a library already on screen this is a refresh, not the section arriving.
    const background = homeReady.current;
    try {
      if (!background) setStatus('loading');
      setError('');
      setHomeWarning('');
      const response = await (takeWarm('/api/music/home') || fetch('/api/music/home', { cache: 'no-store', signal: controller.signal, background }));
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) throw new Error('Music API returned a non-JSON response. The host may still be waking up.');
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || data?.warning || 'Music home failed');
      if (controller.signal.aborted) return;
      homeReady.current = true; lastHomeRead.current = Date.now();
      setHome(data);
      setHomeWarning(data.warning || data.warnings?.[0] || '');
      setStatus('ready');
    } catch (err) {
      if (controller.signal.aborted) return;
      if (homeReady.current) setHomeWarning('Could not refresh music. Showing the last loaded library.');
      else { setError(err.message || 'Unable to load music'); setStatus('error'); }
    }
  }, []);

  useRestoreEffect(() => {
    if (!enabled) return;
    if (initialized.current) { if (Date.now() - lastHomeRead.current > 60000) loadHome(); return; }
    initialized.current = true;
    const cached = readSessionCache(MUSIC_CACHE_KEY);
    const cachedHasCards = Boolean(
      cached?.home?.sections?.some((section) => (section.items || []).length) ||
        cached?.home?.releases?.tracks?.length ||
        cached?.home?.releases?.albums?.length ||
        cached?.home?.artists?.length,
    );
    if (cachedHasCards) {
      homeReady.current = true;
      setFacets(cached.facets || {}); facetsRef.current = cached.facets || {};
      setHome(cached.home);
      setQuery(cached.query || '');
      setSearchResults(normalizeSearchResults(cached.searchResults));
      setSelectedCollection(cached.selectedCollection || null);
      setQueue(cached.queue || []);
      setActive(cached.active || null);
      setActiveDetail(cached.activeDetail || null);
      setQuality(cached.quality || '');
      setShuffleEnabled(Boolean(cached.shuffleEnabled));
      setRepeatMode(cached.repeatMode || 'off');
      setShowLyrics(Boolean(cached.showLyrics));
      setTrending(cached.trending || { status: 'idle', items: [], error: '' });
      setFresh(cached.fresh || { status: 'idle', tracks: [], albums: [], error: '' });
      // The Library mounts in this same commit and asks for its tab before the effects that
      // sync these refs have run: set them here so that ask is recognised as a refresh.
      trendingRef.current = cached.trending || { status: 'idle', items: [], error: '' };
      freshRef.current = cached.fresh || { status: 'idle', tracks: [], albums: [], error: '' };
      setHomeWarning(cached.homeWarning || cached.home?.warning || cached.home?.warnings?.[0] || '');
      setStatus('ready');
      restoreScroll(MUSIC_CACHE_KEY);
      loadHome();
      return;
    }

    loadHome();
  }, [loadHome, enabled]);

  useEffect(() => {
    if (!initialized.current || !homeReady.current || status !== 'ready') return;
    writeSessionCache(MUSIC_CACHE_KEY, { facets, home, homeWarning, query, searchResults, selectedCollection, queue, active, activeDetail, quality, shuffleEnabled, repeatMode, showLyrics, lyrics, lyricsData, status, trending, fresh });
  }, [facets, home, homeWarning, query, searchResults, selectedCollection, queue, active, activeDetail, quality, shuffleEnabled, repeatMode, showLyrics, lyrics, lyricsData, status, trending, fresh]);

  useEffect(() => {
    const onScroll = () => saveScroll(MUSIC_CACHE_KEY);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { saveScroll(MUSIC_CACHE_KEY); window.removeEventListener('scroll', onScroll); };
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    const safeVolume = Math.min(1, Math.max(0, Number(volume) || 0));
    if (video) {
      video.volume = safeVolume;
      video.muted = muted || safeVolume === 0;
    }
    try {
      window.localStorage.setItem(VOLUME_KEY, String(safeVolume));
      window.localStorage.setItem(MUTED_KEY, muted ? '1' : '0');
    } catch {}
  }, [volume, muted]);

  useEffect(() => {
    if (!active && showMiniPlayer) setShowMiniPlayer(false);
  }, [active, showMiniPlayer]);

  useEffect(() => {
    return () => {
    };
  }, []);

  useEffect(() => {
    const detail = activeDetail || active;
    const url = activeDetail?.streamUrls?.[quality] || '';
    window.getPlayerStatus = () => ({
      currentTime: Math.round((videoRef.current?.currentTime || 0) * 1000),
      isPaused: videoRef.current ? videoRef.current.paused : !isPlaying,
      album: detail?.album || 'JaSH ViBeS',
      artist: detail?.artists || 'Tamil Music',
      title: detail?.title || 'JaSH ViBeS',
      artwork: detail?.image || '',
      url,
    });
    window.updatePlayerStatus = (mediaPlayerStatus = {}) => {
      const video = videoRef.current;
      if (!video) return;
      if (Number(mediaPlayerStatus.currentTime) > 0) video.currentTime = Number(mediaPlayerStatus.currentTime) / 1000;
      if (mediaPlayerStatus.isPaused && !video.paused) video.pause();
      else if (mediaPlayerStatus.isPaused === false && video.paused) video.play().catch(() => {});
    };
    return () => {
      if (window.getPlayerStatus) delete window.getPlayerStatus;
      if (window.updatePlayerStatus) delete window.updatePlayerStatus;
    };
  }, [activeDetail, active, quality, isPlaying]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) { setSearchResults(emptySearchResults()); setSearchStatus('idle'); return; }
    const controller = new AbortController();
    const timeout = setTimeout(async () => {
      try {
        setSearchStatus('loading');
        const response = await fetch(`/api/music/search?q=${encodeURIComponent(trimmed)}&limit=40`, { signal: controller.signal, cache: 'no-store' });
        const data = await response.json();
        if (!response.ok) throw new Error(data?.error || 'Search failed');
        setSearchResults(normalizeSearchResults(data));
        setSearchStatus('ready');
      } catch (err) {
        if (err.name === 'AbortError') return;
        setError(err.message || 'Search failed');
        setSearchStatus('error');
      }
    }, 260);
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [query]);

  async function getTrackDetail(track) {
    const key = trackKey(track);
    if (!key) throw new Error('Invalid song');
    if (track?.streamUrls && Object.values(track.streamUrls).some(Boolean)) {
      songCacheRef.current.set(key, track);
      return track;
    }
    if (songCacheRef.current.has(key)) return { ...songCacheRef.current.get(key), spotify: track.spotify || null };
    if (!track?.seokey) throw new Error('Song stream id missing');
    const response = await fetch(`/api/music/song?seokey=${encodeURIComponent(track.seokey)}`, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error || 'Unable to load song stream');
    songCacheRef.current.set(key, data.item);
    try {
      const obj = Object.fromEntries(songCacheRef.current.entries());
      window.sessionStorage.setItem(SONG_DETAIL_CACHE_KEY, JSON.stringify(obj));
    } catch {}
    return { ...data.item, spotify: track.spotify || null };
  }

  const playTrack = useCallback((track, nextQueue = null, autoplay = true) => {
    if (!track) return;
    if (Array.isArray(nextQueue) && nextQueue.length) setQueue(dedupeQueue(nextQueue));
    playbackGeneration.current += 1;
    setShouldAutoplay(autoplay);
    const key = trackKey(track);
    const prepared = track.streamUrls && Object.values(track.streamUrls).some(Boolean) ? track : songCacheRef.current.get(key);
    if (key !== currentTrackRef.current) { setActiveDetail(prepared || null); setCurrentTime(0); }
    setActive(track);
    if (prepared?.streamUrls && Object.values(prepared.streamUrls).some(Boolean)) {
      setActiveDetail(prepared);
      setQuality(chooseBestQuality(prepared.streamUrls));
    }
  }, []);

  useEffect(() => {
    if (!active?.seokey) return;
    let cancelled = false;
    async function loadSong() {
      try {
        setPlayerStatus('loading');
        setError('');
        attemptedAudio.current = new Set();
        refreshAudio.current = false;
        const detail = await getTrackDetail(active);
        if (cancelled) return;
        setActiveDetail(detail);
        setQuality(chooseBestQuality(detail.streamUrls || {}));
        const nextRecents = [detail, ...recents.filter((item) => item && item.seokey !== detail.seokey)].slice(0, 12);
        setRecents(nextRecents);
        window.localStorage.setItem(RECENTS_KEY, JSON.stringify(nextRecents));
      } catch (err) {
        if (!cancelled) { setPlayerStatus('error'); setError(err.message || 'Unable to load song stream'); }
      }
    }
    loadSong();
    return () => { cancelled = true; };
  }, [active?.seokey]);

  const currentAudioUrl = activeDetail?.streamUrls?.[quality] || '';
  const audioCrossOrigin = currentAudioUrl && audioCorsUrl === currentAudioUrl ? 'anonymous' : undefined;
  const audioElementKey = `${activeDetail?.seokey || ''}:${currentAudioUrl}:${audioVersion}`;
  useAudioPlayback({ elementRef: videoRef, elementKey: audioElementKey, trackKey: activeDetail?.seokey || '', url: activeDetail?.streamUrls?.[quality] || '', autoplay: shouldAutoplay,
    onReady: () => { setError(''); setPlayerStatus('ready'); },
    onError: (message, kind) => {
      const key = trackKey(activeDetail);
      if (!key || key !== currentTrackRef.current) return;
      if (audioCrossOrigin) {
        // CORS may change between the check and playback. Retry once unmodified.
        setAudioCorsUrl(''); setAudioVersion((v) => v + 1); return;
      }
      if (kind === 'permission') { setPlayerStatus('error'); setError(message); return; }
      const failed = activeDetail?.streamUrls?.[quality];
      if (failed) attemptedAudio.current.add(failed);
      const alternative = Object.entries(activeDetail?.streamUrls || {}).find(([, url]) => url && !attemptedAudio.current.has(url));
      if (alternative && attemptedAudio.current.size < 3) {
        setError(''); setPlayerStatus('loading'); setQuality(alternative[0]); return;
      }
      if (!refreshAudio.current && active?.seokey) {
        refreshAudio.current = true;
        const generation = playbackGeneration.current;
        songCacheRef.current.delete(key);
        setError(''); setPlayerStatus('loading');
        // Clear the element first so the same refreshed URL is attached again if necessary.
        setActiveDetail(null);
        getTrackDetail({ ...active, streamUrls: {} }).then(detail => {
          if (playbackGeneration.current !== generation || currentTrackRef.current !== key) return;
          attemptedAudio.current = new Set(); setActiveDetail(detail);
          setQuality(chooseBestQuality(detail.streamUrls || {}));
        }).catch(() => {
          if (playbackGeneration.current === generation && currentTrackRef.current === key) { setError(message); setPlayerStatus('error'); }
        });
        return;
      }
      setError(message); setPlayerStatus('error');
    },
  });
  useEffect(() => {
    const focus = (event) => { if (event.detail?.owner !== 'music') { videoRef.current?.pause(); setShouldAutoplay(false); } };
    window.addEventListener(MEDIA_FOCUS_EVENT, focus); return () => window.removeEventListener(MEDIA_FOCUS_EVENT, focus);
  }, []);

  const queueTracks = useMemo(() => queue.filter((t) => t?.seokey || t?.trackId), [queue]);

  const activeKey = trackKey(active);
  const upcomingTrack = useMemo(() => chooseUpcoming(queueTracks, activeKey, trackKey, { shuffle: shuffleEnabled, repeat: repeatMode }),
    [queueTracks, activeKey, shuffleEnabled, repeatMode]);

  async function prefetchTrack(track) {
    const key = trackKey(track);
    if (!key || songCacheRef.current.has(key) || prefetchingRef.current.has(key)) return;
    prefetchingRef.current.add(key);
    try { await getTrackDetail(track); } catch {} finally { prefetchingRef.current.delete(key); }
  }

  useEffect(() => {
    if (!activeDetail) return;
    const currentKey = trackKey(activeDetail);
    const index = queueTracks.findIndex((track) => trackKey(track) === currentKey);
    const upcoming = [upcomingTrack, queueTracks[index + 1], queueTracks[index + 2]];
    if (repeatMode === 'all' && index === queueTracks.length - 1) upcoming.push(queueTracks[0]);
    upcoming.filter(Boolean).forEach(prefetchTrack);
  }, [activeDetail?.seokey, queueTracks, repeatMode, upcomingTrack]);
  currentTrackRef.current = activeKey;
  useEffect(() => { autoAdvanceRef.current = false; }, [activeKey]);
  const favoriteSet = useMemo(() => new Set(favorites), [favorites]);
  const favoriteTracks = useMemo(() => dedupeQueue([...queueTracks, ...recents]).filter((track) => favoriteSet.has(trackKey(track))), [queueTracks, recents, favoriteSet]);

  function playNext(fromEnded = false) {
    const video = videoRef.current;
    if (fromEnded && repeatMode === 'one' && video) { video.currentTime = 0; setShouldAutoplay(true); video.play().catch(() => { setPlayerStatus('error'); setError('Tap Play to resume audio.'); }); autoAdvanceRef.current = false; return; }
    if (!queueTracks.length) return;
    const nextTrack = upcomingTrack;
    // Repeat-all on a one-song queue is a replay, not a new React selection.
    if (fromEnded && nextTrack && trackKey(nextTrack) === trackKey(activeDetail || active) && video) {
      video.currentTime = 0; setShouldAutoplay(true);
      video.play().catch(() => { setPlayerStatus('error'); setError('Tap Play to resume audio.'); });
      return;
    }
    if (nextTrack) playTrack(nextTrack, queueTracks, true);
    else setIsPlaying(false);
  }

  function playPrevious() {
    if (!queueTracks.length) return;
    const currentKey = trackKey(activeDetail || active);
    const currentIndex = queueTracks.findIndex((track) => trackKey(track) === currentKey);
    const previous = currentIndex > 0 ? queueTracks[currentIndex - 1] : queueTracks[queueTracks.length - 1];
    if (previous) playTrack(previous, queueTracks, true);
  }

  const enabledRef = useRef(enabled), lastTimePaint = useRef(0); enabledRef.current = enabled;
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onTime = () => {
      const now = video.currentTime || 0;
      const total = Number.isFinite(video.duration) ? video.duration : 0;
      if (enabledRef.current || Date.now() - lastTimePaint.current > 1000) { lastTimePaint.current = Date.now(); setCurrentTime(now); }


    };
    const onDuration = () => setDuration(Number.isFinite(video.duration) ? video.duration : 0);
    const onPlay = () => { autoAdvanceRef.current = false; claimMediaFocus('music'); setIsPlaying(true); };
    const onPause = () => setIsPlaying(false);
    const onEnded = () => { if (!autoAdvanceRef.current) { autoAdvanceRef.current = true; playNext(true); } };
    video.addEventListener('timeupdate', onTime);
    video.addEventListener('durationchange', onDuration);
    video.addEventListener('loadedmetadata', onDuration);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('ended', onEnded);
    return () => { video.removeEventListener('timeupdate', onTime); video.removeEventListener('durationchange', onDuration); video.removeEventListener('loadedmetadata', onDuration); video.removeEventListener('play', onPlay); video.removeEventListener('pause', onPause); video.removeEventListener('ended', onEnded); };
  }, [activeKey, repeatMode, shuffleEnabled, queueTracks, audioElementKey]);

  useEffect(() => {
    if (!hasMediaFocus('music') || typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const detail = activeDetail || active;
    if (!detail) return;

    try {
      const artwork = detail.image
        ? [
            { src: detail.image, sizes: '96x96' },
            { src: detail.image, sizes: '192x192' },
            { src: detail.image, sizes: '512x512' },
          ]
        : [];
      navigator.mediaSession.metadata = new MediaMetadata({
        title: detail.title || 'JaSH ViBeS',
        artist: detail.artists || 'Tamil Music',
        album: detail.album || 'JaSH ViBeS',
        artwork,
      });
    } catch {}

    const video = videoRef.current;
    const handlers = {
      play: () => { setShouldAutoplay(true); videoRef.current?.play?.().catch(() => { setPlayerStatus('error'); setError('Tap Play to resume audio.'); }); },
      pause: () => { setShouldAutoplay(false); videoRef.current?.pause?.(); },
      previoustrack: () => playPrevious(),
      nexttrack: () => playNext(false),
      seekbackward: (event) => {
        const node = videoRef.current;
        if (!node) return;
        seekTo(Math.max(0, (node.currentTime || 0) - (event.seekOffset || 10)));
      },
      seekforward: (event) => {
        const node = videoRef.current;
        if (!node) return;
        seekTo(Math.min(duration || Number.MAX_SAFE_INTEGER, (node.currentTime || 0) + (event.seekOffset || 10)));
      },
      seekto: (event) => {
        if (event.seekTime === undefined) return;
        const node = videoRef.current;
        if (event.fastSeek && node?.fastSeek) node.fastSeek(event.seekTime);
        else seekTo(event.seekTime);
      },
    };

    Object.entries(handlers).forEach(([action, handler]) => {
      try { navigator.mediaSession.setActionHandler(action, handler); } catch {}
    });
    try { navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused'; } catch {}

    return () => {
      Object.keys(handlers).forEach((action) => {
        if (hasMediaFocus('music')) { try { navigator.mediaSession.setActionHandler(action, null); } catch {} }
      });
    };
  }, [activeDetail?.seokey, active?.seokey, isPlaying, duration, repeatMode, shuffleEnabled, queueTracks]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.mediaSession?.setPositionState) return;
    if (!duration || !Number.isFinite(duration)) return;
    try {
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate: videoRef.current?.playbackRate || 1,
        position: Math.min(currentTime || 0, duration),
      });
    } catch {}
  }, [currentTime, duration]);

  function toggleFavorite(track) {
    const key = trackKey(track);
    const next = favoriteSet.has(key) ? favorites.filter((item) => item !== key) : [...favorites, key];
    setFavorites(next);
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
  }

  function togglePlay() {
    const video = videoRef.current;
    if (!active && queueTracks[0]) { playTrack(queueTracks[0], queueTracks, true); return; }
    if (!video) return;
    if (video.paused) { setShouldAutoplay(true); video.play().catch(() => { setPlayerStatus('error'); setError('Unable to start audio. Please try again.'); }); } else { setShouldAutoplay(false); video.pause(); }
  }

  function cycleRepeat() { setRepeatMode((mode) => mode === 'off' ? 'all' : mode === 'all' ? 'one' : 'off'); }
  function seekTo(value) { const video = videoRef.current; if (!video) return; video.currentTime = Number(value) || 0; setCurrentTime(video.currentTime); }
  function changeVolume(value) {
    const next = Math.min(1, Math.max(0, Number(value) || 0));
    setVolume(next);
    setMuted(next === 0);
  }
  function toggleMute() {
    if (muted || volume === 0) {
      if (volume === 0) setVolume(0.7);
      setMuted(false);
    } else setMuted(true);
  }

  function closeMiniPlayer() {
    // Stop attachment and invalidate pending current-track requests; retain personal data and queue.
    playbackGeneration.current += 1;
    currentTrackRef.current = '';
    setShouldAutoplay(false);
    videoRef.current?.pause();
    setIsPlaying(false);
    setActive(null);
    setActiveDetail(null);
    setQuality('');
    setCurrentTime(0);
    setDuration(0);
    setPlayerStatus('idle');
    setError('');
    lyricController.current.select(null);
    setShowMiniPlayer(false);
    setShowLyrics(false);
  }

  function openLyrics(force = false) {
    setShowLyrics(true);
    return lyricController.current.refresh({ force });
  }

  /**
   * Re-read the lyrics after the picker changed them. Not `force`: forcing would skip the saved
   * lyrics and re-pick the same automatic match the owner just replaced.
   */
  function reloadLyrics() {
    return lyricController.current.refresh({ reload: true });
  }

  function rejectLyrics() {
    const key = currentTrackRef.current;
    const rejectedId = lyricsData?.source === 'lrclib' ? String(lyricsData?.matched?.id || '') : lyricsData?.source;
    if (key && rejectedId) {
      try {
        const saved = JSON.parse(window.localStorage.getItem('jash_rejected_lyrics_v1') || '{}');
        saved[key] = [...new Set([...(saved[key] || []), rejectedId])].slice(-20);
        const entries = Object.entries(saved).slice(-200);
        window.localStorage.setItem('jash_rejected_lyrics_v1', JSON.stringify(Object.fromEntries(entries)));
      } catch { /* still refresh without persistence */ }
    }
    // Changing exclusions invalidates only this selection, including its positive cache.
    setLyricRejection(value => value + 1);
  }

  async function openCollection(type, value) {
    const id = String(value?.id || value?.name || '').trim(); if (!id) return;
    collectionRequest.current?.abort(); const controller = new AbortController(); collectionRequest.current = controller;
    const token = ++collectionGeneration.current;
    setCenterTab(type === 'album' ? 'albums' : type === 'artist' ? 'artists' : 'playlists');
    setCollectionStatus('loading'); setSelectedCollection({ ...value, id, type, tracks: [], albums: [], error: '' });
    try {
      const q = new URLSearchParams({ id, title: value.title || '', name: value.name || '' });
      const response = await fetch('/api/music/' + type + '?' + q, { signal: controller.signal, cache: 'no-store' });
      const data = await response.json(); if (!response.ok || !data.item) throw new Error(data.error || 'Collection unavailable');
      if (token !== collectionGeneration.current) return;
      const item = data.item;
      const tracks = dedupeQueue(type === 'artist' ? [...(item.topSongs || []), ...(item.singles || [])] : item.songs || []);
      setSelectedCollection({ ...item, id: item.id || id, title: item.title || item.name || value.title || value.name, type, tracks, albums: item.topAlbums || [], fallback: Boolean(item.fallback), warning: item.warning || '', error: '' });
      setCollectionStatus('ready');
    } catch (e) {
      if (e.name === 'AbortError' || token !== collectionGeneration.current) return;
      setSelectedCollection((c) => ({ ...c, error: e.message })); setCollectionStatus('error');
    }
  }
  function openAlbum(item) { return openCollection('album', item); }
  function openArtist(item) { return openCollection('artist', item); }
  function openPlaylist(item) { return openCollection('playlist', item); }
  function loadAllArtistAlbums() { return loadFacet('albums', selectedCollection?.title || ''); }

  function authHeaders() {
    const token = typeof window !== 'undefined' ? window.localStorage.getItem(AUTH_STORAGE_KEY) : '';
    return token ? { 'x-jash-token': token } : {};
  }

  async function refreshImportedPlaylists() {
    const response = await fetch('/api/music/playlists', { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error || 'Unable to load playlists');
    setHome((current) => ({ ...current, playlists: data.items || [], importedPlaylists: data.items || [] }));
    return data.items || [];
  }





  const [importStatus, setImportStatus] = useState('idle');
  const [importMessage, setImportMessage] = useState('');

  async function mutateImportedPlaylistTrack(action, track = null, query = '') {
    if (!selectedCollection?.id) return;
    try {
      setImportStatus('saving');
      const response = await fetch('/api/music/playlist/tracks', {
        method: 'PATCH',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          playlistId: selectedCollection.id,
          action,
          trackKey: track ? trackKey(track) : '',
          query,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || 'Track update failed');
      const item = data.item;
      const tracks = item.songs || item.tracks || [];
      setSelectedCollection((current) => ({
        ...(current || {}),
        title: item.title || current?.title,
        subtitle: `${item.songCount || tracks.length || 0} songs`,
        image: item.image || current?.image,
        tracks,
      }));
      // Browsing/editing a playlist is not permission to replace the playing queue.

      await refreshImportedPlaylists().catch(() => []);
      setImportStatus('done');
      setImportMessage(action === 'remove' ? 'Track removed.' : action === 'replace' ? 'Track replaced.' : 'Track added.');
    } catch (err) {
      setImportStatus('error');
      setImportMessage(err.message || 'Track update failed');
    }
  }

  function removeImportedTrack(track) {
    if (!window.confirm(`Remove “${track?.title || 'this song'}” from this playlist?`)) return;
    mutateImportedPlaylistTrack('remove', track);
  }

  function replaceImportedTrack(track) {
    const query = window.prompt('Search JioSaavn replacement', `${track?.spotify?.title || track?.title || ''} ${track?.spotify?.album || track?.album || ''}`.trim());
    if (!query) return;
    mutateImportedPlaylistTrack('replace', track, query);
  }

  function addImportedTrack() {
    const query = window.prompt('Search and add JioSaavn song');
    if (!query) return;
    mutateImportedPlaylistTrack('add', null, query);
  }

  const rawSections = home.sections || [];
  const mainSections = rawSections.filter((section) => (section.items || []).length);
  const importedPlaylists = home.playlists || [];
  const activeKeyValue = activeKey;
  const searchSongsList = searchResults.songs || [];
  const searchAlbumsList = searchResults.albums || [];
  const searchArtistsList = searchResults.artists || [];
  const searchPlaylistsList = searchResults.playlists || [];
  const searchTotal = searchResultCount(searchResults);
  const playingTrack = activeDetail && trackKey(activeDetail) === trackKey(active) ? activeDetail : active;
  const currentArtistChips = artistChipsFromTrack(playingTrack);
  const playingImage = playingTrack?.image || '';
  const syncedLyricLines = useMemo(() => parseSyncedLyrics(lyricsData?.syncedLyrics || ''), [lyricsData?.syncedLyrics]);
  const activeLyricLineIndex = useMemo(() => {
    if (!syncedLyricLines.length) return -1;
    let index = -1;
    for (let i = 0; i < syncedLyricLines.length; i += 1) {
      if (currentTime + lyricOffset >= syncedLyricLines[i].time) index = i;
      else break;
    }
    return index;
  }, [syncedLyricLines, currentTime, lyricOffset]);
  const effectiveVolume = muted ? 0 : Math.min(1, Math.max(0, Number(volume) || 0));
  const volumeIcon = effectiveVolume === 0 ? '🔇' : effectiveVolume < 0.45 ? '🔉' : '🔊';
  useEffect(() => {
    if (!showLyrics || !lyricAutoScroll || !activeLyricRef.current) return;
    // Smooth scrolling is motion, and a listener who asked for less of it should not
    // get a 30-line glide every time the song moves on. `lyricAutoScroll` is in the
    // deps because "Resume follow" has to actually resume the following.
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    activeLyricRef.current.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
  }, [showLyrics, lyricAutoScroll, activeLyricLineIndex, centerTab]);

  /* ───────────────────────────── new design surface ───────────────────────────── */

  // A tab asks the facet endpoint for itself. `home` is a summary, and passing its summary off as the whole
  // facet is how a library advertises "Albums 0" while the albums endpoint has results.
  useEffect(() => { facetsRef.current = facets; }, [facets]);
  useEffect(() => () => homeRequest.current?.abort(), []);
  const loadFacet = useCallback(async (id, searchTerm = '') => {
    if (!['albums', 'artists', 'playlists'].includes(id)) return;
    facetRequests.current[id]?.abort();
    const controller = new AbortController();
    facetRequests.current[id] = controller;
    const generation = (facetGeneration.current[id] || 0) + 1;
    facetGeneration.current[id] = generation;
    const publish = (value) => {
      if (controller.signal.aborted || generation !== facetGeneration.current[id]) return;
      setFacet(value);
      setFacets((previous) => ({ ...previous, [id]: value }));
    };
    const shown = facetsRef.current[id]?.items || [];
    publish({ id, status: 'loading', items: shown, error: '' });
    const url = id === 'playlists'
      ? '/api/music/playlists'
      : `/api/music/${id}?q=${encodeURIComponent(String(searchTerm || '').trim() || 'Tamil')}&limit=48`;
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      // Behind a list that is already on screen this is a refresh, not the tab arriving.
      const response = await (takeWarm(url) || fetch(url, { signal: controller.signal, cache: 'no-store', background: Boolean(shown.length) }));
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || `${id} lookup failed`);
      const items = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
      publish({ id, status: 'ready', items, error: '' });
    } catch (err) {
      if (generation !== facetGeneration.current[id]) return;
      // A newer request owns aborts; a current timeout must remain retryable.
      const value = { id, status: 'error', items: facetsRef.current[id]?.items || [], error: err.name === 'AbortError' ? 'Library request timed out. Try again.' : err.message };
      setFacets((previous) => ({ ...previous, [id]: value }));
      setFacet(value);
    } finally { clearTimeout(timeout); }
  }, []);

  const loadTrending = useCallback(async () => {
    const background = Boolean(trendingRef.current.items?.length);
    setTrending((current) => ({ ...current, status: 'loading', error: '' }));
    try {
      const url = '/api/music/trending?limit=48';
      const response = await (takeWarm(url) || fetch(url, { cache: 'no-store', background }));
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error || 'trending lookup failed');
      setTrending({ status: 'ready', items: Array.isArray(data?.items) ? data.items : [], error: '' });
    } catch (err) {
      // A failed refresh keeps the list it was refreshing.
      setTrending({ status: 'error', items: trendingRef.current.items || [], error: err.message || 'trending lookup failed' });
    }
  }, []);

  const loadFresh = useCallback(async () => {
    const shown = freshRef.current;
    const background = Boolean(shown.tracks?.length || shown.albums?.length);
    setFresh((current) => ({ ...current, status: 'loading', error: '' }));
    try {
      const url = '/api/music/new?limit=48';
      const response = await (takeWarm(url) || fetch(url, { cache: 'no-store', background }));
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error || 'new releases lookup failed');
      setFresh({
        status: 'ready',
        tracks: Array.isArray(data?.tracks) ? data.tracks : [],
        albums: Array.isArray(data?.albums) ? data.albums : [],
        source: String(data?.source || ''),
        fetchedAt: String(data?.fetchedAt || ''),
        error: '',
      });
    } catch (err) {
      setFresh({ status: 'error', tracks: shown.tracks || [], albums: shown.albums || [], error: err.message || 'new releases lookup failed' });
    }
  }, []);

  const curtainVars = useMemo(() => muCurtainVars(trackKey(playingTrack) || 'idle'), [playingTrack]);
  const curtainPosition = muCurtainPosition(currentTime, duration);
  const lyricRows = useMemo(
    () => muLyricRows(syncedLyricLines, activeLyricLineIndex, { radius: LYRIC_WINDOW }),
    [syncedLyricLines, activeLyricLineIndex],
  );
  const plainLyricLines = useMemo(() => {
    const text = String(lyrics || plainFromSyncedLyrics(lyricsData?.syncedLyrics || '')).trim();
    if (!text) return [];
    return text.split('\n').filter(Boolean).map((line, index) => ({ index, text: line, time: null, state: 'plain', tappable: false, visible: true }));
  }, [lyrics, lyricsData?.syncedLyrics]);
  const qualityChips = muQualityChips(activeDetail?.streamUrls || {}, quality);
  const upNext = useMemo(() => {
    const key = trackKey(playingTrack);
    const index = queueTracks.findIndex((track) => trackKey(track) === key);
    return index >= 0 ? (queueTracks[index + 1] || queueTracks[0]) : queueTracks[0];
  }, [queueTracks, playingTrack]);
  const fromFacet = (id, fallback) => (facet.id === id && facet.items.length ? facet.items.length : fallback);
  const facetCounts = {
    albums: fromFacet('albums', home?.releases?.albums?.length || searchResults?.albums?.length || 0),
    artists: fromFacet('artists', home?.artists?.length || searchResults?.artists?.length || 0),
    playlists: fromFacet('playlists', importedPlaylists.length || searchResults?.playlists?.length || 0),
  };
  const facetHome = { albums: home?.releases?.albums || [], artists: home?.artists || [], playlists: importedPlaylists };
  const facetLists = Object.fromEntries(['albums', 'artists', 'playlists'].map((id) => [
    id, facets[id]?.status === 'ready' || facets[id]?.items?.length ? facets[id].items : facetHome[id],
  ]));

  const rowsFor = (list) => (list || []).filter(Boolean);
  const allShelfSongs = useMemo(() => dedupeQueue([
    ...mainSections.flatMap((section) => rowsFor(section.items).filter((item) => !(item?.type === 'album' || item?.type === 'playlist'))),
    ...rowsFor(home?.releases?.tracks),
  ]), [home]);
  const shelfCollections = useMemo(() => mainSections.flatMap((section) => rowsFor(section.items).filter((item) => item?.type === 'album' || item?.type === 'playlist')), [home]);
  const trendingShelf = useMemo(() => mainSections.find((section) => section.title === 'Trending Now'), [home]);

  useEffect(() => {
    lyricController.current.select(activeKey ? { key: activeKey, signature: lyricSignature, params: lyricParams, ready: lyricReady } : null);
    // Signature includes all lookup metadata/exclusions, not just the song id.
  }, [lyricSignature, lyricReady]);
  useEffect(() => () => lyricController.current.dispose(), []);
  function retryTrack() {
    playbackGeneration.current += 1; refreshAudio.current = false; attemptedAudio.current = new Set(); songCacheRef.current.delete(trackKey(active)); setError('');
    const generation = playbackGeneration.current;
    if (active) { setActiveDetail(null); getTrackDetail({ ...active, streamUrls: {} }).then((d) => { if (generation === playbackGeneration.current && trackKey(d) === currentTrackRef.current) { setActiveDetail(d); setQuality(chooseBestQuality(d.streamUrls || {})); setPlayerStatus('loading'); setShouldAutoplay(true); } }).catch((e) => { if (generation === playbackGeneration.current && trackKey(active) === currentTrackRef.current) { setError(e.message); setPlayerStatus('error'); } }); }
  }
  function addToQueue(track) { setQueue((q) => dedupeQueue([...q, track])); }
  function backToAlbums() { ++collectionGeneration.current; collectionRequest.current?.abort(); setSelectedCollection(null); setCollectionStatus('idle'); setCenterTab('albums'); }
  return { videoRef, setAudioRef, audioElementKey, audioCrossOrigin, theatre, home, status, error, setError, homeWarning, loadHome, query, setQuery, searchResults, searchStatus, selectedCollection, collectionStatus, openAlbum, openArtist, openPlaylist, backToAlbums, queueTracks, playTrack, playNext, playPrevious, addToQueue, retryTrack, closeMiniPlayer, playingTrack, activeKey, currentTime, duration, quality, setQuality, qualityChips, playerStatus, isPlaying, togglePlay, seekTo, volume, changeVolume, toggleMute, muted, shuffleEnabled, setShuffleEnabled, repeatMode, cycleRepeat, favorites, favoriteSet, favoriteTracks, recents, toggleFavorite, centerTab, setCenterTab, lyrics, lyricsData, lyricsStatus, openLyrics, rejectLyrics, reloadLyrics, lyricSong, syncedLyricLines, activeLyricLineIndex, lyricRows, plainLyricLines, lyricAutoScroll, setLyricAutoScroll, lyricOffset, setLyricOffset, activeLyricRef, lyricBlur, setLyricBlur, facetLists, facet, facets, loadFacet, allShelfSongs, shelfCollections, trending, loadTrending, fresh, loadFresh, refreshImportedPlaylists, showSongCrud, setShowSongCrud, crudQuery, setCrudQuery, addImportedTrack, replaceImportedTrack, removeImportedTrack };

}
export default function MusicProvider({ children }) {
  const pathname = usePathname(); const music = useMusicController(pathname === '/music');
  const mini = pathname !== '/music' && music.playingTrack;
  const [focusOwner, setFocusOwner] = useState('');
  useEffect(() => {
    setFocusOwner(window.__jashMediaFocusOwner || '');
    const update = event => setFocusOwner(event.detail?.owner || '');
    window.addEventListener(MEDIA_FOCUS_EVENT, update);
    return () => window.removeEventListener(MEDIA_FOCUS_EVENT, update);
  }, []);
  // An iframe cannot be paused by this app. Ask the viewer to return to Music first.
  const embedOwnsAudio = pathname.startsWith('/watch') && focusOwner === 'watch';
  const image = music.playingTrack?.image || music.playingTrack?.album_image || '';
  const [tint, setTint] = useState('21,26,36');
  useEffect(() => {
    setTint('21,26,36');
    if (!image) return;
    let cancelled = false;
    const art = new Image(); art.crossOrigin = 'anonymous';
    art.onload = () => {
      try {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 16;
        const context = canvas.getContext('2d'); context.drawImage(art, 0, 0, 16, 16);
        const pixels = context.getImageData(0, 0, 16, 16).data;
        // Quantised histogram: use the dominant colour, not the average of unlike hues.
        const bins = new Map();
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i + 3] < 128) continue;
          const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
          const key = `${r >> 5}:${g >> 5}:${b >> 5}`;
          const bin = bins.get(key) || { r: 0, g: 0, b: 0, n: 0 };
          bin.r += r; bin.g += g; bin.b += b; bin.n++; bins.set(key, bin);
        }
        const dominant = [...bins.values()].sort((a, b) => b.n - a.n)[0];
        if (!cancelled && dominant) setTint(`${Math.round(dominant.r / dominant.n * .38)},${Math.round(dominant.g / dominant.n * .38)},${Math.round(dominant.b / dominant.n * .38)}`);
      } catch { /* Cross-origin art without CORS: keep the neutral tint. */ }
    }; art.src = image;
    return () => { cancelled = true; art.onload = null; };
  }, [image]);
  return <MusicContext.Provider value={music}>{children}<audio key={music.audioElementKey} ref={music.setAudioRef} crossOrigin={music.audioCrossOrigin} preload="auto" playsInline />{mini ? <div className="mu-global-mini" role="region" aria-label="Music mini player" style={{ backgroundColor: `rgb(${tint})` }}>
    <Link href="/music" className="mu-mini-track" aria-label={`Open music player: ${music.playingTrack.title || 'current track'}`}>
      {image ? <img src={image} alt="" /> : <span className="mu-mini-art" aria-hidden="true">♫</span>}
      <span className="mu-mini-copy"><strong>{music.playingTrack.title || 'Untitled'}</strong><small>{music.playingTrack.artists || 'Music'}</small></span>
    </Link>
    <button onClick={music.togglePlay} type="button" disabled={embedOwnsAudio} title={embedOwnsAudio ? 'Open Music to leave the embedded player first' : undefined} aria-label={embedOwnsAudio ? 'Open Music to leave the embedded player first' : music.isPlaying ? 'Pause music' : 'Play music'}>{music.isPlaying ? 'Ⅱ' : '▶'}</button>
    <button onClick={() => music.playNext()} type="button" disabled={embedOwnsAudio} aria-label="Next track">⏭</button>
    <button className="mu-mini-close" onClick={music.closeMiniPlayer} type="button" aria-label="Stop music and close player" title="Stop music and close player">×</button>
    <div className="mu-mini-progress" role="progressbar" aria-label="Track progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={music.duration > 0 ? Math.round(Math.min(100, music.currentTime / music.duration * 100)) : 0}><span style={{ width: `${music.duration > 0 ? Math.min(100, Math.max(0, music.currentTime / music.duration * 100)) : 0}%` }} /></div>
  </div> : null}</MusicContext.Provider>;
}
