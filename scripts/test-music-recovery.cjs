const assert = require('node:assert/strict');
(async () => {
  const { PROVIDERS } = await import('../lib/lyricsSources.js');
  const { lookupLyrics } = await import('../lib/lyricsEngine.js');
  const saved = PROVIDERS.map(p => p.fetch);
  try {
    PROVIDERS[0].fetch = async () => ({ source: PROVIDERS[0].id, title: 'Song', synced: true, wordTimed: true, plainLyrics: 'Naan unna nenachen' });
    PROVIDERS[1].fetch = async () => ({ source: PROVIDERS[1].id, title: 'Song', plainLyrics: 'வாத்தி கமிங் ஒத்து' });
    const lookup = opts => lookupLyrics({ title: 'Song', sources: [PROVIDERS[0].id, PROVIDERS[1].id], ...opts });
    assert.equal((await lookup()).chosen.source, PROVIDERS[1].id, 'actual lookup prefers plain Tamil over timed Tanglish');
    assert.equal((await lookup({ exclude: [PROVIDERS[1].id] })).chosen.source, PROVIDERS[0].id, 'rejected source stays excluded');
    PROVIDERS[0].fetch = async () => { throw new Error('offline'); };
    PROVIDERS[1].fetch = async () => null;
    assert.equal((await lookup()).reason, 'provider-error', 'outage is not a catalogue miss');
    PROVIDERS[1].fetch = async () => ({ source: PROVIDERS[1].id, title: 'Other', plainLyrics: 'வாத்தி கமிங்' });
    assert.equal((await lookup()).chosen, null, 'wrong title never wins for script');
  } finally { PROVIDERS.forEach((p, i) => { p.fetch = saved[i]; }); }
  console.log('PASS music recovery: lookup script priority, exclusion, outages and wrong titles');
})().catch(error => { console.error(error); process.exitCode = 1; });
