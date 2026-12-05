import { NextResponse } from 'next/server';
import dbConnect from '@/lib/db';
import { resolveChannel } from '@/lib/live/resolve';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(data, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * GET /api/live/resolve?channelId=<id>[&refresh=1]
 *
 * Everything the player needs for one stream. `refresh=1` forces a fresh Jio
 * token instead of using the stored one (the player calls this when the CDN
 * refuses a request).
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const channelId = String(searchParams.get('channelId') || '').trim();
    if (!channelId) return json({ ok: false, error: 'channelId is required' }, 400);
    await dbConnect();
    const result = await resolveChannel(channelId, { force: searchParams.get('refresh') === '1' });
    if (!result.ok) return json(result, result.status || 500);
    return json(result);
  } catch (error) {
    return json({ ok: false, error: error.message || 'Resolve failed' }, 500);
  }
}
