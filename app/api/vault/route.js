import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { summarizeVault } from '@/lib/vaultSummary';
import { loadVault } from '@/lib/vault';

/**
 * GET /api/vault — the Movie Vault catalogue.
 *
 * Serves the mv_vault GitHub catalogue through the app so the browser talks to
 * same-origin (session-gated by middleware like every other catalogue API) and
 * the GitHub raw fetch happens server-side at most once per ~30 min
 * (see lib/vault.js).
 *
 * The summary is several megabytes, so it carries a weak ETag: a client that already has
 * the catalogue revalidates with `If-None-Match` and gets a bodyless 304 instead of
 * downloading the same list again. Nothing is stored by the browser (`no-store`) — the page
 * keeps its own session copy and uses the ETag only to avoid the transfer.
 *
 * Compression is left to the server. This route used to gzip the body itself and declare
 * `Content-Encoding: gzip`, and Next's own compression middleware — which decides purely on
 * Content-Type and never looks at an existing Content-Encoding — gzipped it again. The browser
 * then decompressed exactly once, as the header promised, and handed JavaScript a body that
 * was still gzip: `Unexpected token '\u001f'`. Both this route and /api/live/channels served
 * corrupt payloads on every request that asked for gzip, which is every browser.
 */
export const dynamic = 'force-dynamic';

/**
 * The summary body and its ETag, kept between requests.
 *
 * `loadVault` already caches the upstream rows, but the summary was rebuilt and
 * re-serialized on *every* request: a 4.8 MB `JSON.stringify` plus a SHA-1, both on the
 * server's main thread. That is ~50 ms of blocked event loop per call, and the Vault page
 * makes more than one (the section warm, then the page's own revalidation), so every other
 * API on the screen queued behind it — measured as a 513-byte `/api/providers` taking
 * 531 ms. Caching the finished string makes a repeat request a byte comparison.
 *
 * Keyed on the upstream `fetchedAt` and override fingerprint, so edits and hides invalidate it.
 * `fetchedAt` is set by `loadVault` from the upstream read time and is what the
 * page already treats as the catalogue's identity: a new scrape moves it, a new scrape
 * rebuilds this. `force` deliberately bypasses the cache, because that is what the Vault's
 * "Sync now" means.
 */
let summaryCache = null; // { key, body, etag }

async function buildSummary(payload, force) {
  const key = `${payload.fetchedAt}|${payload.count}|${payload.overrideVersion}`;
  if (!force && summaryCache?.key === key) return summaryCache;
  const body = Buffer.from(JSON.stringify(summarizeVault(payload)));
  const etag = `W/"${createHash('sha1').update(body).digest('hex').slice(0, 20)}"`;
  summaryCache = { key, body, etag };
  return summaryCache;
}

export async function GET(request) {
  try {
    // `?force=1` bypasses the server memory cache — the vault page's
    // "Sync now" uses it after a scrape letter finishes and you want it now.
    const force = new URL(request.url).searchParams.has('force');
    const payload = await loadVault({ force });
    const id = new URL(request.url).searchParams.get('id');
    if (id) {
      const movie = payload.movies.find((item) => item.id === id);
      return NextResponse.json({ movie: movie || null }, { status: movie ? 200 : 404, headers: { 'Cache-Control': 'private, no-store' } });
    }
    if (new URL(request.url).searchParams.get('view') !== 'summary') {
      return NextResponse.json(payload, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    const { body, etag } = await buildSummary(payload, force);
    const headers = { 'Cache-Control': 'private, no-store', ETag: etag, Vary: 'Accept-Encoding' };
    if (request.headers.get('if-none-match') === etag) {
      return new NextResponse(null, { status: 304, headers });
    }
    // `body` (not the Buffer) so the bytes handed to the client are exactly the JSON that
    // the ETag was taken over — no encoding step of our own for the server to encode again.
    return new NextResponse(body, { status: 200, headers: { ...headers, 'Content-Type': 'application/json' } });
  } catch (error) {
    return NextResponse.json(
      { error: 'The vault is unavailable. Check upstream and database connectivity.' },
      { status: 502 },
    );
  }
}
