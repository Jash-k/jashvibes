import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import LiveChannel from '@/models/LiveChannel';
import LiveSource from '@/models/LiveSource';
import { alternativeKey, buildAlternatives } from '@/lib/live/alternatives';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(data, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * GET /api/live/alternatives?channelId=<id>
 *
 * The same channel on the OTHER sources that are on: one row per source, its
 * best stream. The page asks for this only when a channel fails to play, to
 * offer "Play from <source>" buttons — it never switches source by itself.
 * `origin` is the row that was asked about, so a deep link to a channel of
 * another source can find the source it lives on.
 */
export async function GET(request) {
  try {
    const channelId = String(new URL(request.url).searchParams.get('channelId') || '').trim();
    if (!channelId) return json({ ok: false, error: 'channelId is required' }, 400);
    await dbConnect();
    const target = await LiveChannel.findOne({ channelId }).select('channelId sourceId name groupKey hidden url').lean();
    if (!target || target.hidden || !target.url) return json({ ok: true, origin: null, alternatives: [] });

    const sources = await LiveSource.find({ enabled: true, sourceId: { $ne: target.sourceId } })
      .sort({ order: 1, label: 1 }).select('sourceId label').lean();
    const key = alternativeKey(target);
    const origin = { sourceId: target.sourceId, channelId: target.channelId, name: target.name || '' };
    if (!key || !sources.length) return json({ ok: true, origin, alternatives: [] });

    const rows = await LiveChannel.find({
      groupKey: key,
      sourceId: { $in: sources.map((source) => source.sourceId) },
      hidden: { $ne: true },
      url: { $exists: true, $ne: '' },
    }).select('channelId sourceId name groupKey url format hidden').lean();
    return json({ ok: true, origin, alternatives: buildAlternatives(rows, target, sources) });
  } catch (error) {
    return json({ ok: false, error: error.message || 'Could not look up other sources' }, 500);
  }
}
