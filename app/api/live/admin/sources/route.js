import { NextResponse } from 'next/server';
import { requireServiceAuth } from '@/lib/serverAuth';
import { recordAction } from '@/lib/adminAudit';
import dbConnect from '@/lib/db';
import LiveChannel from '@/models/LiveChannel';
import LiveSource from '@/models/LiveSource';
import { ensureDefaultSource, seedDefaultSources } from '@/lib/live/sync';
import { sourceIdFromLabel } from '@/lib/live/seedSources';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(data, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

function toClientSource(doc = {}) {
  return {
    sourceId: doc.sourceId,
    label: doc.label,
    type: doc.type,
    url: doc.url,
    enabled: doc.enabled === true,
    isDefault: doc.isDefault === true,
    order: Number(doc.order ?? 100),
    tamil: doc.tamil || '',
    jio: Boolean(doc.jio),
    headers: doc.headers || {},
    note: doc.note || '',
    count: Number(doc.count || 0),
    lastSyncAt: doc.lastSyncAt || null,
    lastError: doc.lastError || '',
  };
}

function cleanUrl(value = '') {
  const url = String(value || '').trim();
  return /^https?:\/\//i.test(url) ? url : '';
}

function cleanTamilMode(value = '') {
  const mode = String(value || '').trim().toLowerCase();
  return ['hint', 'filter'].includes(mode) ? mode : '';
}

function cleanNote(value = '') {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 200);
}

const listSources = () => LiveSource.find({}).sort({ order: 1, label: 1 }).lean();

/**
 * Make one source the default: the one /live opens with. It is switched on if
 * it was off, and every other source loses the flag. Nothing else changes —
 * a viewer can still pick any source that is on.
 */
async function makeDefault(sourceId) {
  const cleared = await LiveSource.updateMany({ sourceId: { $ne: sourceId }, isDefault: true }, { $set: { isDefault: false } });
  await LiveSource.updateOne({ sourceId }, { $set: { isDefault: true, enabled: true } });
  return { defaultsCleared: cleared.modifiedCount || 0 };
}

/** GET /api/live/admin/sources — every source, in list order. */
export async function GET(request) {
  try {
    await requireServiceAuth(request);
    await dbConnect();
    await ensureDefaultSource();
    const sources = await listSources();
    return json({ ok: true, sources: sources.map(toClientSource) });
  } catch (error) {
    return json({ ok: false, error: error.message }, error.status || 500);
  }
}

/**
 * POST /api/live/admin/sources
 *   { label, url, type, order, tamil, jio, note }   add (or update) one source
 *   { action: 'seed' }                              add the missing default sources
 *
 * A new source arrives on, so it is synced like the rest; it is not the
 * default until the admin says so (`isDefault: true`).
 */
export async function POST(request) {
  try {
    await requireServiceAuth(request);
    await dbConnect();
    const body = await request.json().catch(() => ({}));

    if (body.action === 'seed') {
      const { added } = await seedDefaultSources();
      await ensureDefaultSource();
      await recordAction({
        area: 'live', action: 'live.source.seed', reversible: false,
        summary: `Restored the default live sources (${added} added)`,
        target: { kind: 'live-sources', key: 'defaults', label: 'Live sources' },
      });
      const sources = await listSources();
      return json({ ok: true, added, sources: sources.map(toClientSource) });
    }

    const label = String(body.label || '').trim().slice(0, 80);
    const url = cleanUrl(body.url);
    if (!label || !url) return json({ ok: false, error: 'A label and an http(s) feed URL are required.' }, 400);
    const sourceId = String(body.sourceId || '').trim() || sourceIdFromLabel(label);
    const before = await LiveSource.findOne({ sourceId }).lean();
    const fields = {
      label,
      url,
      type: body.type === 'json' ? 'json' : 'm3u',
      order: Number.isFinite(Number(body.order)) ? Number(body.order) : 100,
      tamil: cleanTamilMode(body.tamil),
      jio: Boolean(body.jio),
      headers: body.headers && typeof body.headers === 'object' && !Array.isArray(body.headers) ? body.headers : {},
    };
    if (body.note !== undefined) fields.note = cleanNote(body.note);
    const doc = await LiveSource.findOneAndUpdate(
      { sourceId },
      { $set: fields, $setOnInsert: { enabled: true, isDefault: false } },
      { upsert: true, new: true },
    );
    if (body.isDefault === true) await makeDefault(sourceId);
    const fresh = body.isDefault === true ? await LiveSource.findOne({ sourceId }).lean() : doc;
    await recordAction({
      area: 'live', action: before ? 'live.source.edit' : 'live.source.add', targetModel: 'LiveSource',
      summary: `${before ? 'Edited' : 'Added'} the live source “${label}”${body.isDefault === true ? ' and made it the default' : ''}`,
      target: { kind: 'live-source', key: sourceId, label },
      before: before ? toClientSource(before) : null,
      after: toClientSource(fresh),
    });
    return json({ ok: true, source: toClientSource(fresh) });
  } catch (error) {
    return json({ ok: false, error: error.message }, error.status || 500);
  }
}

/**
 * PATCH /api/live/admin/sources
 *   { sourceId, isDefault: true }   make this the source /live opens with
 *   { sourceId, enabled: false }    turn the source off (not the default one)
 *   { sourceId, enabled: true }     turn a source that is off back on
 *   { sourceId, ...fields }         update label / url / type / order / tamil / jio / headers / note
 *
 * The default source cannot be turned off: make another one the default first.
 */
export async function PATCH(request) {
  try {
    await requireServiceAuth(request);
    await dbConnect();
    const body = await request.json().catch(() => ({}));

    const sourceId = String(body.sourceId || '').trim();
    if (!sourceId) return json({ ok: false, error: 'sourceId is required' }, 400);
    const before = await LiveSource.findOne({ sourceId }).lean();
    if (!before) return json({ ok: false, error: 'Source not found' }, 404);

    if (body.enabled === false && before.isDefault === true) {
      return json({ ok: false, error: `“${before.label}” is the default source. Make another source the default first.` }, 409);
    }

    const patch = {};
    if (body.label !== undefined) patch.label = String(body.label).trim().slice(0, 80);
    if (body.url !== undefined) patch.url = cleanUrl(body.url);
    if (body.type !== undefined) patch.type = body.type === 'json' ? 'json' : 'm3u';
    if (body.order !== undefined && Number.isFinite(Number(body.order))) patch.order = Number(body.order);
    if (body.tamil !== undefined) patch.tamil = cleanTamilMode(body.tamil);
    if (body.jio !== undefined) patch.jio = Boolean(body.jio);
    if (body.note !== undefined) patch.note = cleanNote(body.note);
    if (body.headers !== undefined && body.headers && typeof body.headers === 'object' && !Array.isArray(body.headers)) patch.headers = body.headers;
    if (patch.url === '') return json({ ok: false, error: 'The feed URL must start with http:// or https://.' }, 400);
    if (patch.label === '') return json({ ok: false, error: 'The label cannot be empty.' }, 400);
    if (body.enabled === true && before.enabled !== true) patch.enabled = true;
    if (body.enabled === false && before.enabled === true) patch.enabled = false;

    const makingDefault = body.isDefault === true && before.isDefault !== true;
    if (Object.keys(patch).length) await LiveSource.updateOne({ sourceId }, { $set: patch });
    if (makingDefault) await makeDefault(sourceId);
    const doc = await LiveSource.findOne({ sourceId }).lean();
    if (!doc) return json({ ok: false, error: 'Source not found' }, 404);

    if (makingDefault) {
      await recordAction({
        area: 'live', action: 'live.source.default', targetModel: 'LiveSource',
        summary: `“${doc.label}” is now the source Live TV opens with`,
        target: { kind: 'live-source', key: sourceId, label: doc.label },
        before: toClientSource(before),
        after: toClientSource(doc),
      });
    } else if (patch.enabled === true) {
      await recordAction({
        area: 'live', action: 'live.source.enable', targetModel: 'LiveSource',
        summary: `Turned the live source “${doc.label}” on`,
        target: { kind: 'live-source', key: sourceId, label: doc.label },
        before: toClientSource(before),
        after: toClientSource(doc),
      });
    } else if (patch.enabled === false) {
      await recordAction({
        area: 'live', action: 'live.source.disable', targetModel: 'LiveSource',
        summary: `Turned the live source “${doc.label}” off`,
        target: { kind: 'live-source', key: sourceId, label: doc.label },
        before: toClientSource(before),
        after: toClientSource(doc),
      });
    } else if (Object.keys(patch).length) {
      await recordAction({
        area: 'live', action: 'live.source.edit', targetModel: 'LiveSource',
        summary: `Updated the live source “${doc.label}” (${Object.keys(patch).join(', ')})`,
        target: { kind: 'live-source', key: sourceId, label: doc.label },
        before: toClientSource(before),
        after: toClientSource(doc),
      });
    }
    const sources = await listSources();
    return json({ ok: true, source: toClientSource(doc), sources: sources.map(toClientSource) });
  } catch (error) {
    return json({ ok: false, error: error.message }, error.status || 500);
  }
}

/** DELETE /api/live/admin/sources?sourceId=… — removes the source and its channels. */
export async function DELETE(request) {
  try {
    await requireServiceAuth(request);
    await dbConnect();
    const sourceId = String(new URL(request.url).searchParams.get('sourceId') || '').trim();
    if (!sourceId) return json({ ok: false, error: 'sourceId is required' }, 400);
    const before = await LiveSource.findOne({ sourceId }).lean();
    if (!before) return json({ ok: false, error: 'Source not found' }, 404);
    await LiveSource.deleteOne({ sourceId });
    const removed = await LiveChannel.deleteMany({ sourceId });
    // Deleting the default hands the flag to the next source that is on, so
    // /live is never left without one.
    let nextDefault = '';
    if (before.isDefault === true) {
      const next = await LiveSource.findOne({ enabled: true }).sort({ order: 1, label: 1 }).select('sourceId').lean();
      if (next) {
        await LiveSource.updateOne({ sourceId: next.sourceId }, { $set: { isDefault: true } });
        nextDefault = next.sourceId;
      }
    }
    await recordAction({
      area: 'live', action: 'live.source.remove', targetModel: 'LiveSource', reversible: false,
      summary: `Removed the live source “${before.label}” and ${removed.deletedCount || 0} of its channels`,
      target: { kind: 'live-source', key: sourceId, label: before.label },
      before: toClientSource(before),
      after: null,
    });
    return json({ ok: true, removed: true, removedChannels: removed.deletedCount || 0, nextDefault });
  } catch (error) {
    return json({ ok: false, error: error.message }, error.status || 500);
  }
}
