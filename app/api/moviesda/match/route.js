/** Match directly on Moviesda; no scraper index or external repository. */
import { NextResponse } from 'next/server';
import { matchMoviesda } from '@/lib/moviesdaSource';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  try {
    const params = new URL(request.url).searchParams;
    const type = String(params.get('type') || 'movie');
    if (type !== 'movie' && type !== 'series') {
      return NextResponse.json({ match: null }, { headers: { 'Cache-Control': 'no-store' } });
    }

    const title = params.get('title');
    const year = Number(params.get('year')) || 0;
    const match = await matchMoviesda({ tmdbId: params.get('tmdbId'), title, year, allowSeries: type === 'series' });

    return NextResponse.json(
      {
        match: match
          ? {
              title: match.title,
              year: match.year,
              pageUrl: match.pageUrl,
              tmdbId: match.tmdbId || 0,
              mp4Count: match.mp4Count,
              embedCount: match.embedCount,
              kind: match.kind || (match.source === 'search' ? 'movie' : ''),
            }
          : null,
      },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  } catch {
    return NextResponse.json({ match: null }, { headers: { 'Cache-Control': 'no-store' } });
  }
}
