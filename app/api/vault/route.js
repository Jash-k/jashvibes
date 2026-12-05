import { createHash } from 'node:crypto';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { NextResponse } from 'next/server';
import { summarizeVault } from '@/lib/vaultSummary';
import { loadVault } from '@/lib/vault';

const gzipAsync = promisify(gzip);
const GZIP_MIN_BYTES = 1024;
/**
 * ETag -> gzipped body. The summary is megabytes of JSON and the same catalogue is asked for
 * on every Vault visit, so the compressed bytes are kept for as long as the content they
 * belong to is current (one catalogue, one entry).
 */
const compressed = globalThis.__jashVaultGzip || new Map();
globalThis.__jashVaultGzip = compressed;

/**
 * GET /api/vault — the Movie Vault catalogue.
 *
 * Serves the mv_vault GitHub catalogue through the app so the browser talks to
 * same-origin (session-gated by middleware like every other catalogue API) and
 * the GitHub raw fetch happens server-side at most once per ~30 min
 * (see lib/vault.js).
 *
 * The summary is several megabytes, so it is sent gzipped when the client accepts it and
 * carries a weak ETag: a client that already has the catalogue revalidates with
 * `If-None-Match` and gets a bodyless 304 instead of downloading the same list again.
 * Nothing is stored by the browser (`no-store`) — the page keeps its own session copy and
 * uses the ETag only to avoid the transfer.
 */
export const dynamic = 'force-dynamic';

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
    const body = Buffer.from(JSON.stringify(summarizeVault(payload)));
    const etag = `W/"${createHash('sha1').update(body).digest('hex').slice(0, 20)}"`;
    const headers = { 'Cache-Control': 'private, no-store', ETag: etag, Vary: 'Accept-Encoding' };
    if (request.headers.get('if-none-match') === etag) {
      return new NextResponse(null, { status: 304, headers });
    }
    if (body.length >= GZIP_MIN_BYTES && /\bgzip\b/i.test(request.headers.get('accept-encoding') || '')) {
      let gz = compressed.get(etag);
      if (!gz) {
        gz = await gzipAsync(body);
        compressed.clear();
        compressed.set(etag, gz);
      }
      return new NextResponse(gz, { status: 200, headers: { ...headers, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' } });
    }
    return new NextResponse(body, { status: 200, headers: { ...headers, 'Content-Type': 'application/json' } });
  } catch (error) {
    return NextResponse.json(
      { error: 'The vault is unavailable. Check upstream and database connectivity.' },
      { status: 502 },
    );
  }
}
