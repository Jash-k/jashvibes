import { NextResponse } from 'next/server';
import { requireServiceAuth } from '@/lib/serverAuth';
import { recordAction } from '@/lib/adminAudit';
import { syncSources } from '@/lib/live/sync';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(data, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * POST /api/live/admin/sync  { sourceId? }
 * Syncs one source, or every source that is on. A source that fails keeps all
 * of its channels; the error is returned and stored on it.
 */
export async function POST(request) {
  try {
    await requireServiceAuth(request);
    const body = await request.json().catch(() => ({}));
    const sourceId = String(body.sourceId || '').trim();
    const results = await syncSources({ sourceId });
    const okCount = results.filter((result) => result.ok).length;
    await recordAction({
      area: 'live', action: 'live.sync', reversible: false,
      summary: `Synced ${okCount}/${results.length} live source${results.length === 1 ? '' : 's'}${sourceId ? ` (${sourceId})` : ''}`,
      target: { kind: 'live-sources', key: sourceId || 'all', label: 'Live sources' },
    });
    return json({ ok: true, results });
  } catch (error) {
    return json({ ok: false, error: error.message }, error.status || 500);
  }
}
