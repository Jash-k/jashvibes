import { NextResponse } from 'next/server';
import { promisify } from 'node:util';
import { gunzip as gunzipCallback } from 'node:zlib';
import { safeFetch } from '@/lib/server/safeFetch';
import { normalizeGuide } from '@/lib/live/guide';
import { parseXmltv } from '@/lib/live/xmltv';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const DEFAULT_GUIDE = 'https://raw.githubusercontent.com/jasonramg/iptv-epg/main/epg/jiotv.xml.gz';
const gunzip = promisify(gunzipCallback);
const TTL = 10 * 60 * 1000, RETRY_COOLDOWN = 60 * 1000;
const COMPRESSED_LIMIT = 8 * 1024 * 1024, DOCUMENT_LIMIT = 64 * 1024 * 1024;
let cache = null, inflight = null, retryAfter = 0;
async function readBytes(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Guide has no response body');
  const chunks = []; let size = 0, limit = DOCUMENT_LIMIT, firstByte = null, identified = false;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      if (!identified && value.byteLength) {
        if (firstByte == null) {
          firstByte = value[0];
          if (value.byteLength >= 2) { identified = true; if (firstByte === 0x1f && value[1] === 0x8b) limit = COMPRESSED_LIMIT; }
        } else { identified = true; if (firstByte === 0x1f && value[0] === 0x8b) limit = COMPRESSED_LIMIT; }
      }
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); throw new Error('Guide exceeds size limit'); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, size);
}
async function refresh(url) {
  const response = await safeFetch(url, { timeoutMs: 15000, signal: AbortSignal.timeout(45000), headers: { accept: 'application/xml, application/json, application/gzip, */*' } });
  if (!response.ok) throw new Error('Guide source unavailable');
  const bytes = await readBytes(response);
  const gzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  const decoded = gzip ? await gunzip(bytes, { maxOutputLength: DOCUMENT_LIMIT }) : bytes;
  if (decoded.length > DOCUMENT_LIMIT) throw new Error('Guide exceeds size limit');
  const text = decoded.toString('utf8').replace(/^\uFEFF/, '').trimStart();
  const data = text.startsWith('<') ? await parseXmltv(text) : { programmes: normalizeGuide(JSON.parse(text)), channels: [] };
  cache = { ...data, at: Date.now(), url };
  retryAfter = 0;
}
export async function GET(request) {
  const configured = String(process.env.LIVE_EPG_URL ?? '').trim();
  const url = configured || DEFAULT_GUIDE;
  // Explicit opt-out remains possible without changing the deployment.
  if (configured.toLowerCase() === 'off') return NextResponse.json({ configured: false, programmes: [], channels: [] }, { headers: { 'Cache-Control': 'no-store' } });
  if ((!cache || cache.url !== url || Date.now() - cache.at > TTL) && Date.now() >= retryAfter && !inflight) {
    // Stale-while-revalidate: never block a viewer on a remote XMLTV download.
    inflight = refresh(url).catch(() => { retryAfter = Date.now() + RETRY_COOLDOWN; }).finally(() => { inflight = null; });
  }
  if (!cache || cache.url !== url) return NextResponse.json({ configured: true, loading: true, retryInMs: Math.max(0, retryAfter - Date.now()), programmes: [], channels: [] }, { headers: { 'Cache-Control': 'no-store' } });
  const etag = `"guide-${cache.at}"`;
  if (request.headers.get('if-none-match') === etag) return new NextResponse(null, { status: 304, headers: { ETag: etag, 'Cache-Control': 'private, no-cache' } });
  const now = Date.now();
  // Keep the current programme and a small upcoming schedule per channel.
  const counts = new Map();
  const programmes = cache.programmes.filter(row => row.end > now && row.start < now + 24 * 60 * 60 * 1000)
    .sort((a, b) => a.start - b.start)
    .filter(row => { const key = row.channelId.toLowerCase(); const count = counts.get(key) || 0; counts.set(key, count + 1); return count < 4; });
  return NextResponse.json({ configured: true, programmes, channels: cache.channels, updatedAt: cache.at, stale: now - cache.at > TTL }, { headers: { ETag: etag, 'Cache-Control': 'private, no-cache' } });
}
