'use client';

import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import { clearSessionCaches } from '@/lib/clientCache';
import MobileDock from '@/components/MobileDock';
import Icon from '@/components/Icons';
import RailNav from '@/components/rail/RailNav';

// The palette lives in the shell so search works from every section, not only Home.
const CommandPalette = dynamic(() => import('@/components/CommandPalette'), { ssr: false });

/* Routes that draw their own chrome. Music is a fixed canvas with its own rail and
   dock; Admin owns its whole screen; Watch, Live and the embed browser are full-bleed.
   /live is a locked 100dvh shell with its own header, rail and channel list — the shell
   MobileDock/day-night toggle would overlap it, especially on phones. */
const RAIL_SECTIONS = ['/', '/vault', '/extras', '/stremio', '/classics'];
const ownsOwnChrome = (pathname = '') => pathname.startsWith('/music') || pathname.startsWith('/admin')
  || pathname.startsWith('/watch') || pathname.startsWith('/live') || pathname.startsWith('/embed-browser');
const wantsRail = (pathname = '') => RAIL_SECTIONS.includes(pathname) || RAIL_SECTIONS.includes(`/${pathname.split('/')[1] || ''}`);

const STORAGE_KEY = 'jash_theatre_access_token';

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJsonWithRetry(url, options = {}, retries = 2) {
  let lastError = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(url, {
        cache: 'no-store',
        ...options,
        headers: {
          Accept: 'application/json',
          ...(options.headers || {}),
        },
      });

      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        const text = await response.text().catch(() => '');
        const isHtml = contentType.includes('text/html') || /^\s*</.test(text);
        const error = new Error(
          response.status === 503
            ? 'The server is temporarily unavailable (503). Wait a few seconds and try again.'
            : isHtml
              ? 'Server returned an HTML error page instead of JSON. This is usually a proxy/startup issue; try again in a few seconds.'
              : `Server returned ${contentType || 'a non-JSON response'} instead of JSON.`,
        );
        error.status = response.status;
        error.retryable = response.status >= 500 || response.status === 0 || isHtml;
        throw error;
      }

      const data = await response.json();
      return { response, data };
    } catch (error) {
      lastError = error;
      const retryable = error?.retryable || error?.status >= 500 || error?.name === 'TypeError';
      if (!retryable || attempt === retries) throw error;
      await wait(700 * (attempt + 1));
    }
  }

  throw lastError || new Error('Request failed');
}

function syncThemeColor(mode) {
  try {
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', mode === 'day' ? '#faf7f2' : '#050012');
  } catch {}
}

function DayNightToggle() {
  // Night is the designed theme — day is the secondary option. First run
  // honors the OS preference so light-mode users still land in day mode.
  const [mode, setMode] = useState('night');
  const pathname = usePathname();
  const compactMobile = pathname !== '/';

  useEffect(() => {
    let initial = 'night';
    try {
      const saved = window.localStorage.getItem('jash_theme_mode');
      const sealed = window.localStorage.getItem('jash_theme_sealed');
      if (!sealed) {
        /* One-time migration: builds before K3 auto-saved the OS scheme, so a stored 'day' was
           never a human choice — TV browsers reported light and woke up white. Seal night; an
           explicit tap on the toggle re-seals whatever the human picks. */
        window.localStorage.setItem('jash_theme_mode', 'night');
        window.localStorage.setItem('jash_theme_sealed', '1');
        initial = 'night';
      } else {
        initial = saved === 'day' ? 'day' : 'night';
      }
    } catch {}
    setMode(initial);
    document.documentElement.classList.toggle('day-mode', initial === 'day');
    syncThemeColor(initial);
  }, []);

  function toggleMode() {
    const next = mode === 'day' ? 'night' : 'day';
    setMode(next);
    try { window.localStorage.setItem('jash_theme_mode', next); window.localStorage.setItem('jash_theme_sealed', '1'); } catch {}
    document.documentElement.classList.toggle('day-mode', next === 'day');
    syncThemeColor(next);
  }

  return (
    <button
      type="button"
      onClick={toggleMode}
      className={`fixed z-[90] grid place-items-center rounded-full border border-white/10 bg-black/70 text-zinc-200 shadow-xl shadow-black/30 backdrop-blur transition hover:border-yellow-400/50 day-night-toggle ${compactMobile ? 'right-2 top-[calc(0.45rem+env(safe-area-inset-top))] h-8 w-8 text-sm sm:right-4 sm:top-[calc(0.75rem+env(safe-area-inset-top))] sm:h-9 sm:w-9' : 'right-4 top-[calc(0.75rem+env(safe-area-inset-top))] h-9 w-9 text-base'}`}
      title="Switch day/night mode"
      aria-label="Switch day/night mode"
    >
      <span aria-hidden="true" style={{ lineHeight: 1 }}>{mode === 'day' ? '☀' : '☾'}</span>
    </button>
  );
}

export default function AuthGate({ children }) {
  const pathname = usePathname();
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [status, setStatus] = useState('unlocked');
  const [error, setError] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Search intent from the rail (and anywhere else that wants it later).

  // Public viewing: do not require or mint a theatre session.
  // Owner access is independently enforced by /admin and admin APIs.

  async function unlock(event) {
    event.preventDefault();

    try {
      setStatus('verifying');
      setError('');

      const { response, data } = await fetchJsonWithRetry('/api/auth', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ password }),
      }, 2);

      if (!response.ok || !data.success) {
        throw new Error(data?.error || 'Invalid password');
      }

      window.localStorage.setItem(STORAGE_KEY, data.token);
      setStatus('unlocked');
    } catch (err) {
      setError(err.message || 'Unable to unlock');
      setStatus('locked');
    }
  }

  function resetAccess() {
    window.localStorage.removeItem(STORAGE_KEY);
        clearSessionCaches();
    // Clear the HttpOnly session cookie server-side so API access is revoked too.
    fetch('/api/auth', { method: 'DELETE', cache: 'no-store' }).catch(() => {});
    setPassword('');
    setStatus('locked');
  }

  if (pathname.startsWith('/admin')) return children;

  /* Unlocked: the shell. Rail and dock persist across every section, so a switch
     only ever repaints the content — which is what removes the flicker. */
  if (status === 'unlocked') {
    const showRail = wantsRail(pathname) && !ownsOwnChrome(pathname);
    return (
      <>
        <a href="#jv-main-content" className="jv-skip-link">Skip to content</a>
        {showRail ? <RailNav onOpenSearch={() => setPaletteOpen(true)} /> : null}
        {/* Keep the navigation shell mounted while each route renders its own fallback. */}
        <div id="jv-main-content" tabIndex={-1} key={pathname} className={`jv-route-content${!ownsOwnChrome(pathname) ? ' jv-mobile-chrome' : ''}`}>
          {children}
        </div>
        {!ownsOwnChrome(pathname) ? <><DayNightToggle /><MobileDock /></> : null}
        {/* Search is the bottom item of the desktop rail. A phone has no rail, so the same
            action is a round button in the top-left corner on *every* page, including the two
            that draw their own chrome. It is opaque frosted glass with a drop shadow, because a
            translucent disc over bright artwork (a channel card, an album sleeve) disappeared
            exactly where it was needed; and `/music` and `/live` leave the top-left corner free
            for it, so it never sits on a page title. */}
        {(
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            aria-label="Open section search (Ctrl or Command K)"
            title="Search this section (⌘K / Ctrl+K)"
            className={`jv-search-orb fixed left-2 top-2 z-[90] grid place-items-center rounded-full text-zinc-100 transition active:scale-95${ownsOwnChrome(pathname) ? ' is-bare' : ''}`}
          >
            <Icon name="search" className="h-5 w-5" />
            <span className="jv-search-shortcut" aria-hidden="true">⌘K</span>
          </button>
        )}
        <CommandPalette open={paletteOpen} onClose={setPaletteOpen} />
      </>
    );
  }

  return (
    <div className="jv-boot jv-boot-card-stage">

      <div className="relative w-full max-w-md rounded-[1.75rem] bg-[linear-gradient(115deg,#f59e0b,#dc2626_50%,#a855f7)] p-[1.5px] shadow-2xl shadow-red-950/40">
      <form
        onSubmit={unlock}
        className="w-full rounded-[calc(1.75rem-1.5px)] bg-zinc-950/[0.97] p-5 backdrop-blur sm:p-8"
      >
        <p className="text-xs font-bold uppercase tracking-[0.35em] text-red-500">
          Private Space
        </p>
        <h1 className="jash-vibes-logo mt-3 text-3xl sm:text-4xl">JaSH ViBeS</h1>
        <p className="mt-3 text-sm leading-6 text-zinc-400">
          Enter your private access password. Once unlocked, this TV/mobile/browser remembers access using local storage.
        </p>

        <label className="mt-6 block text-sm font-semibold text-zinc-300">
          Password
          <div className="relative mt-2">
            <input
              type={showPassword ? 'text' : 'password'}
              name="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              ref={(node) => {
                // Autofocus only where a real keyboard exists — popping the
                // virtual keyboard on every phone/TV unlock is hostile.
                if (node && !node.dataset.autofocused && window.matchMedia?.('(pointer:fine)')?.matches) {
                  node.dataset.autofocused = '1';
                  node.focus({ preventScroll: true });
                }
              }}
              className="jv-input !mt-0 pr-16 transition focus:ring-2 focus:ring-brand-soft"
              placeholder="Enter password"
            />
            <button
              type="button"
              onClick={() => setShowPassword((value) => !value)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full px-2.5 py-1.5 text-xs font-black uppercase tracking-wider text-zinc-500 transition hover:text-white"
            >
              {showPassword ? 'Hide' : 'Show'}
            </button>
          </div>
        </label>

        {error ? (
          <div className="jv-shake mt-4 rounded-2xl border border-red-500/30 bg-red-950/20 p-3 text-sm text-red-200">
            {error}
          </div>
        ) : null}

        <button
          type="submit"
          disabled={status === 'verifying' || !password}
          className="jv-btn-solid mt-6 w-full justify-center !rounded-2xl disabled:cursor-not-allowed disabled:opacity-60"
        >
          {status === 'verifying' ? 'Checking...' : 'Enter Theatre'}
        </button>
      </form>
      </div>
    </div>
  );
}
