import { buildVidukiEmbed } from '@/lib/providers/viduki';
import { isStremioEnabled } from '@/lib/stremioAccess';
import { NextResponse } from 'next/server';
import { browserScore } from '@/lib/providers/stremioProvider';
import { getStremioStreams } from '@/lib/stremioAddon';
import { warmStremioRegistry } from '@/lib/stremioRegistry';
import { matchMoviesda } from '@/lib/moviesdaSource';
import { resolveMoviesdaMovie, sortByQuality, probeLink } from '@/lib/moviesda/resolve';
import { annotateMp4AudioFast } from '@/lib/moviesda/audioMetadata';
import { resolveMoviesdaSeries } from '@/lib/moviesda/series';
import { searchDubbed, resolveDubbed } from '@/lib/moviesda/dubbed';
import { resolveEmbedProvider } from '@/lib/providers/embedProviders';
import { normalizeCandidates } from '@/lib/watch/policy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function GET(request) {
  const p = new URL(request.url).searchParams;
  const provider = p.get('provider');
  const tmdbId = Number(p.get('tmdbId')) || 0;
  const imdbId = /^tt\d+$/i.test(p.get('imdbId') || '') ? p.get('imdbId') : '';
  const type = ['series','tv'].includes(p.get('type')) ? 'series' : 'movie';
  const season = Math.max(1, Number(p.get('season')) || 1), episode = Math.max(1, Number(p.get('episode')) || 1);
  try {
    let candidates = [];
    let note = '';
    if (provider === 'stremio') {
      if (!await isStremioEnabled()) return NextResponse.json({ candidates: [], disabled: true }, { status: 503 });
      await warmStremioRegistry();
      const reference = p.get('reference') || imdbId || (tmdbId ? `tmdb:${tmdbId}` : '');
      if (!reference) return NextResponse.json({ candidates: [], needsIdentity: true }, { status: 422 });
      const payload = await getStremioStreams({ type, id: reference, source: 'watch', season, episode });
      candidates = normalizeCandidates(payload.streams || [], provider).sort((a, b) => browserScore(b) - browserScore(a) || parseInt(b.quality || 0, 10) - parseInt(a.quality || 0, 10));
    } else if (provider === 'mp4') {
      // Movies walk the folder chain; a web series walks its season → episode →
      // file chain. One source, two shapes — the type decides which, not a refusal.
      /* A series is located by searching the site, so "the site did not answer" is a
       * real outcome of matching and must not be flattened into "no links". It reaches
       * the viewer as a reason to press Retry, which is what it is. */
      /* A retry means the viewer is asking again, so anything remembered about this
       * title that says "not there" is dropped first. Only negatives can be stale in a
       * way Retry should be able to fix; a cached match is still worth having. */
      const isRetry = Number(p.get('retry')) > 0;
      const matchArgs = {
        tmdbId, type, title: p.get('title') || '', year: Number(p.get('year')) || 0,
        allowSearch: true, allowSeries: type === 'series', fresh: isRetry,
      };
      // Search independently of the Vault while the original Moviesda lookup runs.
      // Its result is used only when the preferred Moviesda walk has no usable file.
      const dubbedMatch = searchDubbed(matchArgs.title, matchArgs.year, type, { fresh: isRetry, tmdbId, imdbId, season }).catch(() => null);
      let match = null;
      try {
        match = await matchMoviesda(matchArgs);
      } catch (error) {
        if (!error?.unreachable) throw error;
        note = 'moviesda did not answer just now — the source could not be checked. Press Retry in a moment.';
      }
      if (match?.pageUrl && type === 'series') {
        /* Series: only the episode being watched is resolved (a season is hundreds
         * of episodes deep and paginated), and the walker says whether the number it
         * found is the number that was asked for. */
        const result = await resolveMoviesdaSeries(match.pageUrl, {
          season, episode, probe: probeLink, fresh: isRetry,
          budgetMs: Number(process.env.MOVIESDA_SERIES_BUDGET_MS || 24000),
        });
        /* Keep the dead links rather than dropping them. `sortByQuality` puts the living
         * first, and the watch page filters `health !== 'dead'` for the list it shows —
         * so passing them through costs the viewer nothing, and it means "we found the
         * episode but the host refused it" can be told apart from "we found nothing".
         * Dropping them here made the panel fall through to a generic empty-state note
         * and lose the one sentence that explained what happened. */
        candidates = normalizeCandidates(sortByQuality(result.mp4s || []), provider);
        const alive = (result.mp4s || []).filter((item) => item.health !== 'dead');
        if (result.note) note = result.note;
        else if (result.reason && !alive.length) note = result.reason;
        if ((result.mp4s || []).length && !alive.length) {
          note = 'This episode was found, but the file host refused it just now — Retry in a moment, or try another source.';
        }
      } else if (match?.pageUrl) {
        /*
         * Budget: 28s, not the old 12s.
         *
         * Measured on the live chain: a complete walk of one moviesda item page is
         * ~25s, and at 12s it returned 1 candidate where 25s returns 7 — a truncated
         * prefix that, on the title tested, was entirely dead hosts. The client allows additional time for matching, walking and probing,
         * so its timeout does not cut off a valid resolver response. Normal clicks never pay this: the watch page
         * warms the resolver on load, so this is usually a cache hit.
         */
        const result = await resolveMoviesdaMovie(match.pageUrl, { budgetMs: 28000, fresh: isRetry });
        candidates = normalizeCandidates(sortByQuality(result.mp4s || []), provider);
        if (!candidates.length && result.reason) note = result.reason;
        if (candidates.length && !candidates.some((c) => c.health !== 'dead')) {
          // Every host refused this time. Reported as a note, not as an error: the
          // UI still lists them (retry can revive a per-request token) but must not
          // present a dead list as a working source.
          note = 'The hosts for this title all refused right now — retry in a moment, or try another source.';
        }
      }
      // Try isaiDub for dubbed movies/series if Moviesda has no usable stream.
      if (!candidates.some((candidate) => candidate.health !== 'dead' && (type !== 'series' || candidate.exact !== false))) {
        const dubbedUrl = await dubbedMatch;
        if (dubbedUrl) {
          const result = await resolveDubbed(dubbedUrl, { type, season, episode, probe: probeLink });
          const found = normalizeCandidates(sortByQuality(result.mp4s || []), provider);
          if (found.some((candidate) => candidate.health !== 'dead')) { candidates = found; note = ''; }
          else if (!candidates.length) { candidates = found; note = result.reason || note; }
        }
      }
    } else if (provider === 'viduki') {
      const item=buildVidukiEmbed({tmdbId,imdbId,type,season,episode,mode:Number(process.env.VIDUKI_MODE)||1});
      if(!item)return NextResponse.json({candidates:[],needsIdentity:true},{status:422});
      candidates=normalizeCandidates([{url:item.streamUrl,kind:'embed',label:'Viduki · third-party player · language/availability not guaranteed'}],provider);
      note='Third-party embed; opening the iframe does not verify playback or Tamil audio.';
    } else if (provider === 'mirchi') {
      if (!tmdbId) return NextResponse.json({ candidates: [], needsIdentity: true }, { status: 422 });
      const result = resolveEmbedProvider({ provider: 'mirchi', tmdbId, type, season, episode, language: 'tam' });
      const item = result?.providers?.find((v) => v.id === 'mirchi') || result?.selected;
      if (item?.streamUrl) candidates = normalizeCandidates([{ url: item.streamUrl, kind: 'embed', label: 'Mirchi · source-controlled quality' }], provider);
    } else return NextResponse.json({ error: 'Unknown provider' }, { status: 400 });
    if (provider === 'mp4') candidates = annotateMp4AudioFast(candidates);
    return NextResponse.json({ provider, candidates, ...(note ? { note } : {}) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ provider, candidates: [], error: error.message || 'Source unavailable' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
