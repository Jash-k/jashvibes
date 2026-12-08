import EmptyState from '@/components/EmptyState';

/*
 * app/not-found.js — the branded 404.
 *
 * The app redirects its own retired URLs (/anime, /sports, /match-center/*) via
 * next.config, so a 404 now means a stale bookmark or a mistyped hash —
 * both are people who meant to reach the app. The default Next 404 is an
 * unstyled dead end; this one keeps the cinema chrome and offers the two
 * real destinations: the catalogue and the library.
 */

export const metadata = {
  title: 'Not found — JaSH ViBeS',
};

export default function NotFound() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#050505] px-4 text-zinc-100">
      <div className="w-full max-w-md"><EmptyState title="This reel does not exist" message="The page may have moved or the link may be mistyped." action={{ label: 'Browse titles', href: '/' }} /></div>
    </main>
  );
}
