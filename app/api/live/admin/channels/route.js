import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { requireServiceAuth } from '@/lib/serverAuth';
import { recordAction } from '@/lib/adminAudit';
import dbConnect from '@/lib/db';
import LiveChannel from '@/models/LiveChannel';
import LiveSource from '@/models/LiveSource';
import { isLiveCategoryId, normalizeChannelName } from '@/lib/live/categories';
import { detectFormat, normalizeCookie, stripStreamToken } from '@/lib/live/parse';
import { deriveChannelFields } from '@/lib/live/sync';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(data, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

function escapeRegex(value = '') {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PAIR_RX = /^[0-9a-f]{16,}:[0-9a-f]{16,}$/i;

/** "kid:key, kid:key" or an array → a clean, de-duplicated list. */
function cleanKeys(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(',');
  return [...new Set(list.map((item) => String(item || '').trim().toLowerCase()).filter((item) => PAIR_RX.test(item)))];
}

function cleanUrl(value = '') {
  const url = String(value || '').trim();
  return /^https?:\/\//i.test(url) ? url : '';
}

function toClientChannel(doc = {}) {
  return {
    channelId: doc.channelId,
    sourceId: doc.sourceId,
    name: doc.name,
    altName: doc.altName || '',
    logo: doc.logo || '',
    category: doc.category || 'other',
    tamil: Boolean(doc.tamil),
    group: doc.group || '',
    language: doc.language || '',
    url: doc.url || '',
    format: doc.format || 'other',
    keys: Array.isArray(doc.keys) ? doc.keys : [],
    licenseUrl: doc.licenseUrl || '',
    cookie: doc.cookie || '',
    userAgent: doc.userAgent || '',
    referer: doc.referer || '',
    forceProxy: Boolean(doc.forceProxy),
    hidden: Boolean(doc.hidden),
    hero: Boolean(doc.hero),
    edited: { name: Boolean(doc.edited?.name), logo: Boolean(doc.edited?.logo), category: Boolean(doc.edited?.category), tamil: Boolean(doc.edited?.tamil) },
    lastSeenAt: doc.lastSeenAt || null,
  };
}

function snapshot(doc = {}) {
  const row = toClientChannel(doc);
  delete row.lastSeenAt;
  return row;
}

/**
 * GET /api/live/admin/channels?q=&source=&category=&scope=tamil|all|hidden&page=1&pageSize=50
 */
export async function GET(request) {
  try {
    await requireServiceAuth(request);
    await dbConnect();
    const { searchParams } = new URL(request.url);
    const query = String(searchParams.get('q') || '').trim();
    const source = String(searchParams.get('source') || '').trim();
    const category = String(searchParams.get('category') || '').trim().toLowerCase();
    const scope = String(searchParams.get('scope') || 'all').toLowerCase();
    const page = Math.max(1, Number(searchParams.get('page')) || 1);
    const pageSize = Math.min(200, Math.max(1, Number(searchParams.get('pageSize')) || 50));

    const filter = {};
    if (source) filter.sourceId = source;
    if (isLiveCategoryId(category)) filter.category = category;
    if (scope === 'tamil') filter.tamil = true;
    if (scope === 'hidden') filter.hidden = true;
    else filter.hidden = { $ne: true };
    if (query) {
      const rx = new RegExp(escapeRegex(query), 'i');
      filter.$or = [{ name: rx }, { altName: rx }, { url: rx }];
    }

    const [total, rows, sources] = await Promise.all([
      LiveChannel.countDocuments(filter),
      LiveChannel.find(filter).sort({ name: 1, sourceId: 1 }).skip((page - 1) * pageSize).limit(pageSize).lean(),
      LiveSource.find({}).sort({ order: 1, label: 1 }).select('sourceId label order enabled isDefault').lean(),
    ]);
    // `defaultSource` lets the panel open on what /live opens with; the list
    // itself is not filtered, so rows of every source stay reachable through
    // the source filter.
    return json({
      ok: true,
      total,
      page,
      pageSize,
      channels: rows.map(toClientChannel),
      defaultSource: sources.find((doc) => doc.isDefault === true)?.sourceId || '',
      sources: [
        ...sources.map((doc) => ({ id: doc.sourceId, label: doc.label, order: doc.order, enabled: doc.enabled === true, isDefault: doc.isDefault === true })),
        { id: 'manual', label: 'Manual', order: 9999, enabled: true },
      ],
    });
  } catch (error) {
    return json({ ok: false, error: error.message }, error.status || 500);
  }
}

/**
 * POST /api/live/admin/channels — add a channel by hand. It belongs to no
 * feed, so no sync can ever change or remove it.
 */
export async function POST(request) {
  try {
    await requireServiceAuth(request);
    await dbConnect();
    const body = await request.json().catch(() => ({}));
    const name = String(body.name || '').replace(/\s+/g, ' ').trim().slice(0, 160);
    const url = cleanUrl(body.url);
    if (!name) return json({ ok: false, error: 'A channel name is required.' }, 400);
    if (!url) return json({ ok: false, error: 'A valid http(s) stream URL is required.' }, 400);

    const { url: canonicalUrl, token } = stripStreamToken(url);
    const row = {
      name,
      altName: String(body.altName || '').trim().slice(0, 160),
      group: '',
      language: String(body.language || '').trim(),
      region: '',
    };
    const derived = deriveChannelFields(row);
    const category = isLiveCategoryId(body.category) ? String(body.category).toLowerCase() : derived.category;
    const tamil = body.tamil === undefined ? derived.tamil : Boolean(body.tamil);
    // One row per stream URL, so the same stream cannot be added twice.
    const channelId = `manual-${crypto.createHash('sha1').update(canonicalUrl).digest('hex').slice(0, 16)}`;
    if (await LiveChannel.exists({ channelId })) {
      return json({ ok: false, error: 'That stream URL is already in the channel list.' }, 409);
    }
    const doc = await LiveChannel.create({
      channelId,
      sourceId: 'manual',
      ...row,
      groupKey: derived.groupKey,
      logo: cleanUrl(body.logo),
      category,
      tamil,
      tvgId: '',
      url: canonicalUrl,
      format: detectFormat(canonicalUrl),
      cookie: normalizeCookie(body.cookie) || token,
      keys: cleanKeys(body.keys),
      licenseUrl: cleanUrl(body.licenseUrl),
      userAgent: String(body.userAgent || '').trim().slice(0, 512),
      referer: String(body.referer || '').trim().slice(0, 512),
      headers: {},
      forceProxy: body.forceProxy === true,
      hidden: false,
      hero: false,
      edited: { name: true, logo: true, category: true, tamil: true },
      lastSeenAt: new Date(),
    });
    await recordAction({
      area: 'live', action: 'live.channel.create', targetModel: 'LiveChannel',
      summary: `Added the manual channel “${name}”`,
      target: { kind: 'live-channel', key: channelId, label: name },
      before: null,
      after: snapshot(doc.toObject ? doc.toObject() : doc),
    });
    return json({ ok: true, channel: toClientChannel(doc) }, 201);
  } catch (error) {
    return json({ ok: false, error: error.message }, error.status || 500);
  }
}

/**
 * PATCH /api/live/admin/channels  { ids: [...], action, ...fields }
 *   edit     name, altName, logo, category, tamil, url, keys, cookie, userAgent, referer, forceProxy
 *   hide / unhide / delete
 *   hero / unhero   pin one channel to the homepage banner
 */
export async function PATCH(request) {
  try {
    await requireServiceAuth(request);
    await dbConnect();
    const body = await request.json().catch(() => ({}));
    const ids = (Array.isArray(body.ids) ? body.ids : [body.channelId]).map((id) => String(id || '')).filter(Boolean);
    if (!ids.length) return json({ ok: false, error: 'ids is required' }, 400);
    const action = String(body.action || 'edit');

    if (action === 'delete') {
      const removed = await LiveChannel.deleteMany({ channelId: { $in: ids } });
      await recordAction({
        area: 'live', action: 'live.channel.delete', targetModel: 'LiveChannel', reversible: false,
        summary: `Deleted ${removed.deletedCount || 0} live channel${removed.deletedCount === 1 ? '' : 's'}`,
        target: { kind: 'live-channel', key: ids[0], label: ids.length > 1 ? `${ids.length} channels` : ids[0] },
      });
      return json({ ok: true, removed: removed.deletedCount || 0 });
    }

    if (action === 'hero' || action === 'unhero') {
      await LiveChannel.updateMany({ hero: true }, { $set: { hero: false } });
      if (action === 'hero') await LiveChannel.updateOne({ channelId: ids[0] }, { $set: { hero: true } });
      await recordAction({
        area: 'live', action: 'live.channel.hero', reversible: false,
        summary: action === 'hero' ? 'Pinned a live channel to the homepage banner' : 'Cleared the live homepage banner',
        target: { kind: 'live-channel', key: ids[0], label: ids[0] },
      });
      return json({ ok: true });
    }

    if (action === 'hide' || action === 'unhide') {
      const hidden = action === 'hide';
      const result = await LiveChannel.updateMany({ channelId: { $in: ids } }, { $set: { hidden } });
      await recordAction({
        area: 'live', action: hidden ? 'live.channel.hide' : 'live.channel.unhide', targetModel: 'LiveChannel', reversible: false,
        summary: `${hidden ? 'Hid' : 'Unhid'} ${result.modifiedCount || 0} live channel${result.modifiedCount === 1 ? '' : 's'}`,
        target: { kind: 'live-channel', key: ids[0], label: ids.length > 1 ? `${ids.length} channels` : ids[0] },
      });
      return json({ ok: true, modified: result.modifiedCount || 0 });
    }

    if (action !== 'edit') return json({ ok: false, error: `Unknown action “${action}”` }, 400);

    const before = await LiveChannel.find({ channelId: { $in: ids } }).lean();
    if (!before.length) return json({ ok: false, error: 'Channel not found' }, 404);

    const patch = {};
    if (body.name !== undefined) {
      const name = String(body.name).replace(/\s+/g, ' ').trim().slice(0, 160);
      if (!name) return json({ ok: false, error: 'The channel name cannot be empty.' }, 400);
      patch.name = name;
      patch.groupKey = normalizeChannelName(name);
    }
    if (body.altName !== undefined) patch.altName = String(body.altName).trim().slice(0, 160);
    if (body.logo !== undefined) patch.logo = cleanUrl(body.logo);
    if (body.category !== undefined) {
      if (!isLiveCategoryId(body.category)) return json({ ok: false, error: 'Unknown category.' }, 400);
      patch.category = String(body.category).toLowerCase();
    }
    if (body.tamil !== undefined) patch.tamil = Boolean(body.tamil);
    if (body.url !== undefined) {
      const url = cleanUrl(body.url);
      if (!url) return json({ ok: false, error: 'The stream URL must start with http:// or https://.' }, 400);
      const { url: canonicalUrl, token } = stripStreamToken(url);
      patch.url = canonicalUrl;
      patch.format = detectFormat(canonicalUrl);
      if (token) patch.cookie = token;
    }
    if (body.keys !== undefined) patch.keys = cleanKeys(body.keys);
    if (body.cookie !== undefined) patch.cookie = normalizeCookie(body.cookie);
    if (body.licenseUrl !== undefined) patch.licenseUrl = cleanUrl(body.licenseUrl);
    if (body.userAgent !== undefined) patch.userAgent = String(body.userAgent).trim().slice(0, 512);
    if (body.referer !== undefined) patch.referer = String(body.referer).trim().slice(0, 512);
    if (body.forceProxy !== undefined) patch.forceProxy = Boolean(body.forceProxy);
    if (!Object.keys(patch).length) return json({ ok: false, error: 'Nothing to change.' }, 400);

    // A field counts as "edited" — and so is never overwritten by a later sync
    // — only when this save really changed it. Dot-notation keeps the flags
    // other saves set. An empty logo is "no logo", so it compares as ''.
    const changed = (field, value) => before.some((doc) => String(doc[field] ?? '') !== String(value ?? ''));
    if (patch.name !== undefined && changed('name', patch.name)) patch['edited.name'] = true;
    if (patch.logo !== undefined && changed('logo', patch.logo)) patch['edited.logo'] = true;
    if (patch.category !== undefined && changed('category', patch.category)) patch['edited.category'] = true;
    if (patch.tamil !== undefined && changed('tamil', patch.tamil)) patch['edited.tamil'] = true;

    await LiveChannel.updateMany({ channelId: { $in: ids } }, { $set: patch });
    const after = await LiveChannel.find({ channelId: { $in: ids } }).lean();
    await recordAction({
      area: 'live', action: 'live.channel.edit', targetModel: 'LiveChannel',
      summary: `Edited ${after.length} live channel${after.length === 1 ? '' : 's'} (${Object.keys(patch).join(', ')})`,
      target: { kind: 'live-channel', key: ids[0], label: after[0]?.name || ids[0] },
      before: before.length === 1 ? snapshot(before[0]) : null,
      after: after.length === 1 ? snapshot(after[0]) : null,
    });
    return json({ ok: true, channels: after.map(toClientChannel) });
  } catch (error) {
    return json({ ok: false, error: error.message }, error.status || 500);
  }
}

/** DELETE /api/live/admin/channels?channelId=… */
export async function DELETE(request) {
  try {
    await requireServiceAuth(request);
    await dbConnect();
    const channelId = String(new URL(request.url).searchParams.get('channelId') || '').trim();
    if (!channelId) return json({ ok: false, error: 'channelId is required' }, 400);
    const before = await LiveChannel.findOne({ channelId }).lean();
    if (!before) return json({ ok: false, error: 'Channel not found' }, 404);
    await LiveChannel.deleteOne({ channelId });
    await recordAction({
      area: 'live', action: 'live.channel.delete', targetModel: 'LiveChannel', reversible: false,
      summary: `Deleted the live channel “${before.name}”`,
      target: { kind: 'live-channel', key: channelId, label: before.name },
      before: snapshot(before),
      after: null,
    });
    return json({ ok: true, removed: 1 });
  } catch (error) {
    return json({ ok: false, error: error.message }, error.status || 500);
  }
}
