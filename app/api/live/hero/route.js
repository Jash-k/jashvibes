import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import LiveChannel from '@/models/LiveChannel';
import LiveSource from '@/models/LiveSource';
import { liveHeroResponse, LIVE_HERO_NONE } from '@/lib/live/hero';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function noStore(payload) {
  return NextResponse.json(payload, { headers: { 'Cache-Control': 'no-store' } });
}

/**
 * GET /api/live/hero — the one channel the admin pinned to the homepage banner.
 * A pin on a source that is no longer the active one is ignored, so the banner
 * never deep-links to a channel /live does not list. Any failure degrades to
 * the normal movie hero instead of breaking the page.
 */
export async function GET() {
  try {
    await dbConnect();
    const doc = await LiveChannel.findOne({ hero: true, hidden: { $ne: true } })
      .select('channelId sourceId name altName logo customLogo hidden hero forceProxy')
      .lean();
    if (!doc) return noStore(LIVE_HERO_NONE);
    // Hand-added channels belong to no feed; every other pin must be on the
    // source /live is wired to.
    if (doc.sourceId !== 'manual') {
      const active = await LiveSource.findOne({ sourceId: doc.sourceId, enabled: true }).select('sourceId').lean();
      if (!active) return noStore(LIVE_HERO_NONE);
    }
    return noStore(liveHeroResponse(doc));
  } catch (error) {
    console.error('[live-hero] read failed:', error?.message || error);
    return noStore(LIVE_HERO_NONE);
  }
}
