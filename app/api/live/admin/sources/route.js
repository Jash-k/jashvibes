import { NextResponse } from 'next/server';
import { requireServiceAuth } from '@/lib/serverAuth';
import { recordAction } from '@/lib/adminAudit';
import dbConnect from '@/lib/db';
import LiveChannel from '@/models/LiveChannel';
import LiveSource from '@/models/LiveSource';
import { ensureSingleActiveSource, seedDefaultSources } from '@/lib/live/sync';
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
 * Make one source the only active one. Returns how many others were switched
 * off and how many homepage pins had to be cleared because they pointed at a
 * channel of another source (hand-added channels keep their pin).
 */
async function activateSource(sourceId) {
  const off = await LiveSource.updateMany({ sourceId: { $ne: sourceId }, enabled: true }, { $set: { enabled: false } });
  await LiveSource.updateOne({ sourceId }, { $set: { enabled: true } });
  const pins = await LiveChannel.updateMany({ hero: true, sourceId: { $nin: [sourceId, 'manual'] } }, { $set: { hero: false } });
  return { switchedOff: off.modifiedCount || 0, heroCleared: pins.modifiedCount || 0 };
}

/** GET /api/live/admin/sources — every source, in list order. */
export async function GET(request) {
  try {
    await requireServiceAuth(request);
    await dbConnect();
    await ensureSingleActiveSource();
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
 * A new source arrives switched off. `enabled: true` is not a stored field
 * here: it means "make this the source /live shows", and switches the others off.
 */
export async function POST(request) {
  try {
    await requireServiceAuth(request);
    await dbConnect();
    const body = await request.json().catch(() => ({}));

    if (body.action === 'seed') {
      const { added } = await seedDefaultSources();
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
      { $set: fields, $setOnInsert: { enabled: false } },
      { upsert: true, new: true },
    );
    const switched = body.enabled === true ? await activateSource(sourceId) : { switchedOff: 0, heroCleared: 0 };
    const fresh = body.enabled === true ? await LiveSource.findOne({ sourceId }).lean() : doc;
    await recordAction({
      area: 'live', action: before ? 'live.source.edit' : 'live.source.add', targetModel: 'LiveSource',
      summary: `${before ? 'Edited' : 'Added'} the live source “${label}”${body.enabled === true ? ' and made it the active source' : ''}`,
      target: { kind: 'live-source', key: sourceId, label },
      before: before ? toClientSource(before) : null,
      after: toClientSource(fresh),
    });
    return json({ ok: true, source: toClientSource(fresh), ...switched });
  } catch (error) {
    return json({ ok: false, error: error.message }, error.status || 500);
  }
}

/**
 * PATCH /api/live/admin/sources
 *   { sourceId, enabled: true }   make this the one source /live shows; every other source is switched off
 *   { sourceId, ...fields }       update label / url / type / order / tamil / jio / headers / note
 *
 * There is no "disable": the active source stays active until another one is
 * chosen, so /live is never left without a source by a stray click.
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

    if (body.enabled === false && before.enabled === true) {
      return json({ ok: false, error: `“${before.label}” is the active source. Switch to another source first.` }, 409);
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

    const activating = body.enabled === true && before.enabled !== true;
    const switched = activating ? await activateSource(sourceId) : { switchedOff: 0, heroCleared: 0 };
    const doc = Object.keys(patch).length
      ? await LiveSource.findOneAndUpdate({ sourceId }, { $set: patch }, { new: true })
      : await LiveSource.findOne({ sourceId }).lean();
    if (!doc) return json({ ok: false, error: 'Source not found' }, 404);
    if (activating) {
      const parts = [`Switched Live TV to “${doc.label}”`];
      if (switched.switchedOff) parts.push(`${switched.switchedOff} other source${switched.switchedOff === 1 ? '' : 's'} switched off`);
      if (switched.heroCleared) parts.push(`homepage pin cleared on ${switched.heroCleared} channel${switched.heroCleared === 1 ? '' : 's'} of another source`);
      await recordAction({
        area: 'live', action: 'live.source.activate', targetModel: 'LiveSource',
        summary: parts.join('; '),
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
    return json({ ok: true, source: toClientSource(doc), sources: sources.map(toClientSource), ...switched });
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
    // Deleting the active source leaves /live with none until another is chosen.
    await recordAction({
      area: 'live', action: 'live.source.remove', targetModel: 'LiveSource', reversible: false,
      summary: `Removed the live source “${before.label}” and ${removed.deletedCount || 0} of its channels`,
      target: { kind: 'live-source', key: sourceId, label: before.label },
      before: toClientSource(before),
      after: null,
    });
    return json({ ok: true, removed: true, removedChannels: removed.deletedCount || 0 });
  } catch (error) {
    return json({ ok: false, error: error.message }, error.status || 500);
  }
}
