import { NextResponse } from 'next/server';
import { requireServiceAuth } from '@/lib/serverAuth';
import dbConnect from '@/lib/db';
import LiveChannel from '@/models/LiveChannel';
import LiveSource from '@/models/LiveSource';
import { safeFetch, readLimitedText } from '@/lib/server/safeFetch';
import { parseFeed } from '@/lib/live/parse';
import { isJioCdnUrl, jioRenditionKey } from '@/lib/live/jioToken';
import { normalizeJioCookie, getJioCookieExpiry, isJioCookieValid } from '@/lib/jioPlayback';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (body, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const PAIR = /^[0-9a-f]{32}:[0-9a-f]{32}$/i;

// Return identifiers and labels only, never the stored credentials or stream URLs.
export async function GET(request) {
  try {
    await requireServiceAuth(request);
    const sourceId = new URL(request.url).searchParams.get('sourceId') || '';
    await dbConnect();
    const source = await LiveSource.findOne({ sourceId, jio: true }).lean();
    if (!source) return json({ ok: false, error: 'Jio source not found.' }, 404);
    const rows = await LiveChannel.find({ sourceId }).select('channelId name url').sort({ name: 1 }).lean();
    return json({ ok: true, channels: rows.filter((row) => isJioCdnUrl(row.url)).map(({ channelId, name }) => ({ channelId, name })) });
  } catch (error) { return json({ ok: false, error: error.status ? 'Not authorized.' : 'Could not load channels.' }, error.status || 500); }
}

export async function POST(request) {
  try {
    await requireServiceAuth(request);
    const body = await request.json();
    const sourceId = String(body.sourceId || '').trim();
    await dbConnect();
    const source = await LiveSource.findOne({ sourceId, jio: true }).lean();
    if (!source) return json({ ok: false, error: 'Jio source not found.' }, 404);
    if (body.action === 'manual') {
      const channelId = String(body.channelId || '').trim();
      const row = await LiveChannel.findOne({ sourceId, channelId }).select('url').lean();
      if (!row || !isJioCdnUrl(row.url)) return json({ ok: false, error: 'Select a Jio channel from this source.' }, 400);
      const input = String(body.cookie || '').trim();
      const cookie = input ? normalizeJioCookie(input) : '';
      const rawKeys = String(body.keys || '').trim();
      const keys = rawKeys ? rawKeys.split(/[\s,]+/).filter(Boolean) : [];
      if (!input && !rawKeys) return json({ ok: false, error: 'Enter a token, keys, or both.' }, 400);
      if (input && (!cookie || !isJioCookieValid(cookie, 0))) return json({ ok: false, error: 'Token is invalid or expired.' }, 400);
      if (keys.some((key) => !PAIR.test(key))) return json({ ok: false, error: 'Each ClearKey must be 32 hex characters, colon, 32 hex characters.' }, 400);
      const fields = {};
      if (input) fields.cookie = cookie;
      if (rawKeys) fields.keys = [...new Set(keys.map((key) => key.toLowerCase()))];
      await LiveChannel.updateOne({ sourceId, channelId }, { $set: fields });
      return json({ ok: true, updated: 1, expiresAt: cookie ? getJioCookieExpiry(cookie) : null });
    }
    if (body.action !== 'refresh') return json({ ok: false, error: 'Unknown action.' }, 400);
    if (!source.enabled) return json({ ok: false, error: 'Enable the source before refreshing.' }, 400);
    let rows;
    try {
      const response = await safeFetch(source.url, { headers: { 'user-agent': 'Mozilla/5.0', accept: '*/*', ...(source.headers || {}) }, timeoutMs: 30000, cache: 'no-store' });
      if (!response.ok) throw new Error('bad response');
      rows = parseFeed(await readLimitedText(response, 24 * 1024 * 1024), source.type);
      if (!rows.length) throw new Error('empty feed');
    } catch { return json({ ok: false, error: 'Could not read a valid source playlist. Existing credentials were kept.' }, 502); }
    const map = new Map();
    for (const row of rows) {
      if (!isJioCdnUrl(row.url)) continue;
      const cookie = normalizeJioCookie(row.cookie);
      if (!cookie || !isJioCookieValid(cookie, 0)) continue;
      const key = jioRenditionKey(row.url);
      const previous = map.get(key);
      if (!previous || (getJioCookieExpiry(cookie) || 0) > (getJioCookieExpiry(previous.cookie) || 0)) map.set(key, { cookie, keys: (row.keys || []).filter((value) => PAIR.test(value)) });
    }
    const channels = await LiveChannel.find({ sourceId }).select('channelId url cookie').lean();
    const updates = [];
    const expiries = [];
    for (const channel of channels) {
      if (!isJioCdnUrl(channel.url)) continue;
      const hit = map.get(jioRenditionKey(channel.url));
      if (!hit) continue;
      const oldExpiry = getJioCookieExpiry(channel.cookie);
      const newExpiry = getJioCookieExpiry(hit.cookie);
      // Never replace a known newer, still-valid token with an older or undated one.
      if (oldExpiry && isJioCookieValid(channel.cookie, 0) && (!newExpiry || oldExpiry > newExpiry)) continue;
      const fields = { cookie: hit.cookie };
      if (hit.keys.length) fields.keys = hit.keys;
      const expiry = getJioCookieExpiry(hit.cookie);
      if (expiry) expiries.push(expiry);
      updates.push({ updateOne: { filter: { sourceId, channelId: channel.channelId }, update: { $set: fields } } });
    }
    if (!updates.length) return json({ ok: false, error: 'No current matching Jio tokens found; existing credentials were kept.' }, 422);
    await LiveChannel.bulkWrite(updates, { ordered: false });
    return json({ ok: true, updated: updates.length, expiresAt: expiries.length ? Math.min(...expiries) : null });
  } catch (error) { return json({ ok: false, error: error.status ? 'Not authorized.' : 'Credential update failed.' }, error.status || 500); }
}
