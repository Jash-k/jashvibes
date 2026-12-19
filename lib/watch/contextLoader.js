import { groupEpisodes } from '@/lib/vaultEpisodes';

function matchParams(context, season) {
  return new URLSearchParams({ type: context.type, title: context.title, year: String(context.year || ''), tmdbId: String(context.tmdbId || ''), imdbId: context.imdbId || '', season: season || '', include: 'movie' });
}

function episodesFor(context, seriesMeta) {
  const eps = groupEpisodes(context.vault?.embeds || []).map((e) => ({ season: e.season || 1, episode: e.episode, name: '' }));
  (context.videos || []).forEach((e) => eps.push({ season: Number(e.season) || 1, episode: Number(e.episode) || 1, name: e.title || '' }));
  (seriesMeta?.seasons || []).forEach((s) => (s.episodes || []).forEach((e) => eps.push({ season: s.seasonNumber, episode: e.episodeNumber, name: e.name || '' })));
  return [...new Map(eps.map((e) => [`${e.season}:${e.episode}`, e])).values()].sort((a, b) => a.season - b.season || a.episode - b.episode);
}

/** Load playback-critical identity; optional season details continue in parallel. */
export async function loadWatchContext(routeType, routeId, queryString, requestJson, signal) {
  const p = new URLSearchParams(queryString);
  const origin = p.get('origin') || (routeType === 'retro' ? 'retro' : routeType === 'vault' ? 'vault' : routeType.startsWith('stremio') ? 'stremio' : 'home');
  const series = routeType.includes('series') || routeType === 'tv' || p.get('mediaType') === 'series';
  const knownId = /^(movie|series|tv)$/.test(routeType) && /^\d+$/.test(routeId) ? Number(routeId) : 0;
  const context = { origin, entryId: routeId, type: series ? 'series' : 'movie', title: p.get('title') || 'Selected title', year: p.get('year') || '', posterUrl: p.get('poster') || '', tmdbId: Number(p.get('tmdbId')) || knownId || null, imdbId: p.get('imdbId') || '', reference: origin === 'stremio' ? routeId : '', vault: null, retroStreams: [], episodes: [] };
  const optional = (promise) => promise.catch((e) => { if (signal.aborted) throw e; return null; });

  if (origin === 'vault' || routeType === 'vault') {
    const data = await requestJson(`/api/vault?id=${encodeURIComponent(routeId)}`, signal);
    if (!data.movie) throw new Error('Vault title not found.');
    context.vault = data.movie;
    Object.assign(context, { title: data.movie.title, year: data.movie.year, posterUrl: data.movie.poster, tmdbId: data.movie.tmdbId || context.tmdbId, imdbId: data.movie.imdbId || context.imdbId, type: data.movie.isSeries ? 'series' : 'movie' });
  } else if (origin === 'retro') {
    const data = await requestJson(`/api/vod/${encodeURIComponent(routeId)}`, signal);
    Object.assign(context, data.item, { origin, entryId: routeId, retroStreams: data.item.streams || [] });
  } else if (origin === 'stremio') {
    const data = await optional(requestJson(`/api/stremio/meta?type=${context.type}&id=${encodeURIComponent(routeId)}&source=catalog`, signal));
    if (data) {
      const m = data.item || {};
      Object.assign(context, { title: m.title || m.name || context.title, year: m.year || context.year, posterUrl: m.posterUrl || m.poster || context.posterUrl, synopsis: m.synopsis || '', videos: m.videos || [] });
      if (/^tt\d+$/i.test(routeId)) context.imdbId = routeId;
      if (/^tmdb:\d+$/i.test(routeId)) context.tmdbId = Number(routeId.split(':')[1]);
    }
  }

  const initialMatch = !context.vault ? matchParams(context, p.get('season')).toString() : '';
  // Start both while the other is in flight; if TMDB corrects identity or title,
  // repeat the match with the corrected values rather than trusting a stale match.
  const matchPromise = initialMatch ? optional(requestJson(`/api/vault/match?${initialMatch}`, signal, 12000)) : Promise.resolve(null);
  const metaPromise = context.tmdbId ? optional(requestJson(`/api/tmdb/meta?type=${context.type}&tmdbId=${context.tmdbId}`, signal, 12000)) : Promise.resolve(null);
  const seriesId = context.type === 'series' && context.tmdbId;
  // Attach a rejection handler immediately; metadata is optional and can finish after navigation.
  const seriesPromise = seriesId ? requestJson(`/api/tmdb/series/${seriesId}`, signal, 20000).catch(() => null) : Promise.resolve(null);
  const [initial, meta] = await Promise.all([matchPromise, metaPromise]);
  if (meta?.ok) Object.assign(context, meta, { origin, entryId: routeId });
  if (!context.vault) {
    const finalMatch = matchParams(context, p.get('season')).toString();
    const before = new URLSearchParams(initialMatch), after = new URLSearchParams(finalMatch);
    // An exact TMDB identity match does not depend on the display title.
    const sameIdentity = initial?.hit?.matchedBy === 'tmdb' && ['type', 'year', 'tmdbId', 'imdbId', 'season'].every((key) => before.get(key) === after.get(key));
    const result = finalMatch === initialMatch || sameIdentity ? initial : await optional(requestJson(`/api/vault/match?${finalMatch}`, signal, 12000));
    if (result?.movie) context.vault = result.movie;
    // Compatibility with older API deployments and mocks that only return hit.
    else if (result?.hit?.id) {
      const detail = await optional(requestJson(`/api/vault?id=${encodeURIComponent(result.hit.id)}`, signal));
      context.vault = detail?.movie || null;
    }
  }
  context.episodes = episodesFor(context, null);
  return { context, seriesEpisodes: seriesPromise.then((data) => data ? episodesFor(context, data) : null) };
}
