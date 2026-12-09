/** Tests the persistent shell, route skeletons and bounded section prefetching. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

const read = (file) => fs.readFileSync(file, 'utf8');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  // ── 4. the shell owns the chrome; pages must not draw their own ────────────
  const gate = read('components/AuthGate.js');
  assert.equal(gate.match(/<RailNav/g).length, 1, 'AuthGate must be the only rail host');
  assert.equal(gate.match(/<MobileDock/g).length, 1, 'AuthGate must be the only dock host');
  assert(gate.includes('key={pathname} className={`jv-route-content'), 'content wrapper must be keyed by pathname');
  assert(!gate.includes('<LoadVeil') && !gate.includes('<BootSplash'), 'no logo overlays on boot or navigation');
  assert(!gate.includes('veil.blurring'), 'do not obscure usable content during navigation');
  assert(gate.includes("useState('unlocked')"), 'public content paints without a startup delay');
  assert(/const RAIL_SECTIONS = \['\/', '\/vault', '\/extras', '\/stremio', '\/classics'\]/.test(gate));
  assert(/<RailNav onOpenSearch=\{/.test(gate), 'the rail must be handed the palette opener');

  for (const file of [
    'app/vault/page.js',
    'app/classics/page.js',
    'app/stremio/page.js',
    'components/extras/ExtrasApp.jsx',
    'components/home/HomeClient.jsx',
  ]) {
    assert(!read(file).includes('RailNav'), `${file} must not render its own rail (double rail = the old flicker)`);
  }
  const musicShell = read('components/music/MusicShell.jsx');
  assert(musicShell.includes('RailNav') && musicShell.includes('MobileDock'));
  assert(gate.includes("pathname.startsWith('/music')"), 'Music must be excluded from shell chrome');

  // One pending indicator, without a blocking overlay.
  const link = read('components/SectionLink.jsx');
  assert(link.includes('useLinkStatus'));
  assert(link.includes("closest('a')"), 'pending state must be applied to the anchor itself');
  assert(link.includes("classList.toggle('is-pending'"), 'the pending class must be toggled on the link');
  assert(link.includes('aria-busy'));
  assert(link.includes('idleWarm'), 'idle prefetch must stay wired');
  assert(link.includes('warmSection(href)'), 'a hovered link must warm the section\'s data');
  assert(link.includes('warmSection(href, { idle: true })'), 'the idle pass warms the light sections\' data');
  assert(link.includes('saveData'), 'idle prefetch must respect save-data');
  assert(link.includes('prefetch={false}'), 'next/link prefetch must stay off; warming is explicit');
  assert(!link.includes('jv-navigation-feedback'));
  for (const file of ['components/rail/RailNav.jsx', 'components/MobileDock.jsx']) {
    assert(read(file).includes('idleWarm={!active}'), `${file} must request idle warming`);
  }

  // ── data warming: the same URL the section will ask for, handed over once ───
  const calls = [];
  const savedFetch = globalThis.fetch;
  const savedNavigator = globalThis.navigator;
  const savedWindow = globalThis.window;
  globalThis.window = { localStorage: { getItem: () => null } };
  globalThis.fetch = (url, init) => { calls.push({ url: String(url), init }); return Promise.resolve({ ok: true }); };
  Object.defineProperty(globalThis, 'navigator', { value: { connection: {} }, configurable: true, writable: true });
  try {
    // Test the real warming module in isolation.
    const warmDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-warm-'));
    fs.writeFileSync(path.join(warmDir, 'sectionWarm.js'), read('lib/sectionWarm.js'));
    const warm = await import(pathToFileURL(path.join(warmDir, 'sectionWarm.js')).href);
    warm.warmSection('/extras');
    await sleep(10);
    assert.deepEqual(calls.map((call) => call.url), ['/api/embed-sites'], 'intent warms the section\'s own URL');
    assert.equal(calls[0].init.background, true, 'a warm must remain a background request');
    const claimed = warm.takeWarm('/api/embed-sites');
    assert(claimed && typeof claimed.then === 'function', 'the section receives the warmed response');
    assert.equal(warm.takeWarm('/api/embed-sites'), null, 'a warmed response is handed to exactly one consumer');
    assert.equal(warm.takeWarm('/api/vault?view=summary'), null, 'nothing warmed, nothing to take');

    calls.length = 0;
    warm.warmSection('/vault', { idle: true });
    assert.equal(calls.length, 0, 'the multi-megabyte Vault summary is warmed on intent only');
    warm.warmSection('/vault');
    await sleep(10);
    assert.deepEqual(calls.map((call) => call.url), ['/api/vault?view=summary']);

    calls.length = 0;
    warm.warmSection('/music', { idle: true });
    await sleep(10);
    assert.deepEqual(calls.map(call => call.url), ['/api/music/home'], 'idle warming is limited to the first essential request');
    calls.length = 0;
    warm.warmSection('/music');
    await sleep(10);
    assert.equal(calls.length, 3, 'intent warms remaining shelves without repeating the existing request');

    calls.length = 0;
    warm.warmSection('/nowhere');
    warm.warmSection('/stremio');
    assert.equal(calls.length, 0, 'sections without a warm list are left alone');

    // The section already on screen has fetched its own data: the idle pass must not double it.
    calls.length = 0;
    globalThis.window.location = { pathname: '/music' };
    warm.warmSection('/music', { idle: true });
    assert.equal(calls.length, 0, 'the idle pass does not re-fetch the section already on screen');
    warm.warmSection('/extras', { idle: true });
    await sleep(10);
    assert.deepEqual(calls.map((call) => call.url), ['/api/embed-sites'], '...but it still warms the others');
    delete globalThis.window.location;

    calls.length = 0;
    Object.defineProperty(globalThis, 'navigator', { value: { connection: { saveData: true } }, configurable: true, writable: true });
    warm.warmSection('/extras');
    assert.equal(calls.length, 0, 'save-data connections are never warmed');

    // Slow connections must not start the entire speculative catalogue at once.
    warm.__resetSectionWarm();
    Object.defineProperty(globalThis, 'navigator', { value: { connection: { effectiveType: '4g' } }, configurable: true, writable: true });
    const pending = [], started = [];
    globalThis.fetch = (url) => { started.push(url); return new Promise(resolve => pending.push(resolve)); };
    warm.warmSection('/music');
    await sleep(10);
    assert.equal(started.length, 2, 'at most two warm requests run concurrently');
    pending.shift()({ ok: true });
    await sleep(10);
    assert.equal(started.length, 3, 'a queued warm starts only when a slot opens');
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 46000;
      assert.equal(warm.takeWarm('/api/music/albums?q=Tamil&limit=48'), null, 'expired queued work is discarded');
    } finally { Date.now = realNow; }
    pending.shift()({ ok: true });
    await sleep(10);
    assert.equal(started.length, 3, 'discarded work must not start later');
    warm.__resetSectionWarm();
    for (const resolve of pending) resolve({ ok: true });
    await sleep(10);
  } finally {
    globalThis.fetch = savedFetch;
    globalThis.window = savedWindow;
    Object.defineProperty(globalThis, 'navigator', { value: savedNavigator, configurable: true, writable: true });
  }

  // Cached sections refresh in the background.
  for (const [file, needle] of [
    ['components/home/HomeClient.jsx', 'background: hasCache'],
    ['app/vault/page.js', "If-None-Match"],
    ['components/live/hooks/useLiveCatalogue.js', 'takeWarm(url)'],
    ['components/music/MusicEngine.jsx', "takeWarm('/api/music/home')"],
    ['components/extras/ExtrasApp.jsx', 'background: successful.current'],
    ['hooks/useVisibleNavItems.js', "background: true"],
    ['components/live/hooks/useAdminSession.js', "background: true"],
  ]) {
    assert(read(file).includes(needle), `${file} must keep its refresh behind the content (${needle})`);
  }
  // Skeletons and link feedback stay available without overlays.
  const css = read('app/globals.css');
  assert(!css.includes('jv-navigation-feedback'), 'the floating pill CSS must be gone');
  // Rules, not words: the comment explaining the removal is allowed to name it.
  assert(!/\.jv-boot-(bar|fill)\s*[.{:]/.test(css) && !css.includes('@keyframes jv-boot-fill'),
    'the retired boot bar must stay removed');
  assert(/\.jv-skeleton-stage\s*\{[^}]*animation:\s*jv-load-in[^}]*180ms[^}]*both/.test(css),
    '.jv-skeleton-stage must delay the fallback ~180 ms with fill-mode both (hidden before the delay)');
  assert(/@keyframes\s+jv-load-in/.test(css));
  assert(/\.jv-route-content\s*\{[^}]*animation:\s*jv-content-in/.test(css), 'content-only crossfade missing');
  assert(/@keyframes\s+jv-content-in/.test(css));
  assert(/\.jv-skl\s*\{[^}]*animation:\s*jv-skl-sheen/.test(css), 'shimmer missing on the base skeleton');
  assert(/@keyframes\s+jv-skl-sheen/.test(css));
  assert(/a\.is-pending\s*\{/.test(css), 'pressed link style missing');
  assert(/\{\s*\.jv-route-content,\s*\.jv-skeleton-stage,\s*\.jv-skl\s*\{[^}]*animation:none/.test(css.replace(/\s+/g, ' ')),
    'reduced motion must switch the animation off');

  // ── skeleton geometry per section (unchanged from the previous pass) ──────
  const skeletons = read('components/Skeletons.jsx');
  for (const variant of ['posters', 'channels', 'cards', 'shelf', 'player']) {
    assert(skeletons.includes(variant), `Skeletons.jsx must offer a ${variant} variant`);
  }
  assert(skeletons.includes('jv-skl-posters') && skeletons.includes('jv-skl-channels')
    && skeletons.includes('jv-skl-cards') && skeletons.includes('jv-skl-shelf') && skeletons.includes('jv-skl-player'));
  assert(/VARIANTS\s*=/.test(skeletons) && skeletons.includes('VARIANTS[variant] ||'), 'unknown variants must fall back, never crash');
  assert(skeletons.includes('aria-hidden="true"'), 'skeletons must be hidden from assistive tech');

  const loadingVariants = {
    'app/loading.js': 'shelf',
    'app/live/loading.js': 'channels',
    'app/music/loading.js': 'shelf',
    'app/extras/loading.js': 'cards',
    'app/stremio/loading.js': 'posters',
    'app/vault/loading.js': 'posters',
  };
  for (const [file, variant] of Object.entries(loadingVariants)) {
    const code = read(file);
    assert(code.includes(`variant="${variant}"`), `${file} should use the ${variant} skeleton`);
    assert(code.includes('SectionLoading'));
  }
  const sectionLoading = read('components/SectionLoading.jsx');
  assert(!sectionLoading.includes('RailNav'), 'a route fallback must not draw shell chrome');
  assert(sectionLoading.includes('jv-skeleton-stage') && sectionLoading.includes('aria-busy'));
  assert(!css.includes('.jv-section-skeleton'), 'the old one-shape grid for every section must be gone');

  console.log('PASS loading system: no startup/navigation overlay, persistent shell, bounded idle warming, and section skeleton geometry.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
