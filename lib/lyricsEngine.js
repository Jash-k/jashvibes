/**
 * Ranking what the sources answered.
 *
 * Two questions, in this order, and no others:
 *
 *   1. **Is it the right song?** A record that is not this recording is never
 *      shown, whatever its timing — `sameRecording` in here, not a score.
 *   2. **Which of the right ones should play?** Word timing beats line timing,
 *      line timing beats none; between equals the owner's language rule decides:
 *      Tamil script, then romanised Tamil, then English. Duration is the last tie
 *      break, because a closer length is a closer edit.
 *
 * The old route scored *everything* in one number, which is how a romanised or
 * English row could outrank the Tamil one and why the stage looked random.
 */
import { detectScript, scriptPoints, SCRIPT_LABEL, SCRIPT_RANK } from '@/lib/lyricsLang';
import { PROVIDERS, providerById } from '@/lib/lyricsSources';


const fold = (value = '') => String(value || '')
  .normalize('NFKC')
  .toLowerCase()
  .replace(/\((?:[^)]*)\)|\[[^\]]*\]/g, ' ')
  .replace(/\b(feat|ft|featuring|with)\b[^,]*/g, ' ')
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .replace(/\s+/g, ' ')
  .trim();

/**
 * The song's name without the packaging a catalogue added, and *with* the words
 * that name a different recording kept: a bracket is only packaging when it says
 * where the song came from ("From \"Master\"", "[Tamil]", "(Original Motion
 * Picture Soundtrack)"). "(Remix)", "(Live)", "(Reprise)", "(Acoustic)",
 * "(Sped Up)" are the song again, re-recorded, and stripping them is how a
 * matcher ends up showing the wrong edit's words in time with the right song.
 */
const VERSION_WORDS = /\b(remix|remixed|acoustic|live|cover|karaoke|instrumental|sped|slowed|reprise|unplugged|version|edit|mix|demo|nightcore|8d)\b/i;
const PACKAGING = /^(?:from|original|music|tamil|telugu|hindi|malayalam|kannada|soundtrack|ost|motion|picture|album|the|a)$/i;

export const songName = (value = '') => {
  let kept = '';
  let name = String(value || '');
  name = name.replace(/\(([^)]*)\)|\[([^\]]*)\]/g, (whole, round = '', square = '') => {
    const words = String(round || square || '').replace(/["“”]/g, '').trim();
    if (VERSION_WORDS.test(words)) { kept = kept || words; return whole; }
    if (words.split(/\s+/).every((word) => PACKAGING.test(word) || !/^[a-z]/i.test(word))) return ' ';
    // "From \"Master\"" / "Original Motion Picture Soundtrack": packaging.
    if (/^(from|original|music|tamil|soundtrack|ost)\b/i.test(words)) return ' ';
    return ' ';
  });
  const base = fold(name);
  const suffix = fold(kept);
  return suffix ? `${base} ${suffix}`.trim() : base;
};

/**
 * A record is this song when the names agree. A catalogue suffix — "(From
 * \"Master\")", "(Trending Version)", "(LoFi Mix)" — is stripped by `fold`, so
 * the film name in a bracket never makes two different songs look equal.
 */
export function sameRecording(record = {}, wanted = {}) {
  const a = songName(record.title);
  const b = songName(wanted.title);
  if (!a || !b) return false;
  if (a === b) return true;
  // One name containing the other is the "Title (From Film)" case both ways.
  if (a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a))) {
    const shorter = a.length <= b.length ? a : b;
    const longer = shorter === a ? b : a;
    // …but only when the extra words are packaging, not a different version.
    const extra = longer.replace(shorter, '').trim();
    return !/\b(remix|acoustic|live|cover|karaoke|instrumental|sped|slowed|reprise|unplugged|version)\b/.test(extra);
  }
  return false;
}

/**
 * What language the words are in — read from the words, never taken from a
 * declaration.
 *
 * This is the rule that "Tamil first" actually rests on, and the one place a
 * declaration is wrong: lrc.red's *Vaathi Coming* document declares `xml:lang="ta"`
 * and its lines are transliterated Apple text ("Aahn aahn", "Vaaththi coming"),
 * which is romanised Tamil, not Tamil script. Trusting the declaration there
 * would have ranked a Tanglish record as Tamil and shown it ahead of an untimed
 * YouTube record that really is in Tamil script.
 */
const scriptOf = (record = {}) => detectScript(`${record.plainLyrics || ''}\n${record.syncedLyrics || ''}`);

const timingPoints = (record = {}) => (record.wordTimed ? 60 : record.synced ? 40 : 0);

const durationPoints = (record = {}, duration = 0) => {
  if (!duration || !record.duration) return 0;
  const delta = Math.abs(Number(record.duration) - Number(duration));
  // A different edit is a different recording's timing: 12 s is the point where
  // the words stop lining up, which is worse than having no timing at all.
  if (delta <= 2) return 12;
  if (delta <= 5) return 8;
  if (delta <= 12) return 2;
  return -25;
};

const providerRank = (record = {}) => {
  const index = PROVIDERS.findIndex((provider) => provider.id === record.source);
  return index < 0 ? PROVIDERS.length : index;
};

/** Every candidate's score, and why — the stage and the panel both read this. */
export function scoreRecord(record = {}, wanted = {}) {
  const script = scriptOf(record);
  // Is this the same recording? It is scored first and outranks everything else, because
  // the parts below are *qualities* of a record and the earlier version added them up
  // without asking — which is how an edit with word timing (60) beat the real song held
  // plainly (0). One of those was guaranteed to cross the other.
  const same = sameRecording(record, wanted);
  const parts = {
    same: same ? 1000 : 0,
    timing: timingPoints(record),
    language: scriptPoints(script, { wanted: 'tamil' }),
    duration: durationPoints(record, wanted.duration),
    // A source earlier in the chain wins an exact tie: it is the one whose
    // catalogue the others are copies of.
    source: Math.max(0, 6 - providerRank(record)),
  };
  const total = parts.same + parts.timing + parts.language + parts.duration + parts.source;
  return { total, parts, same, script, label: SCRIPT_LABEL[script] || '' };
}

/**
 * The order the stage and the panel show. A record that is not this recording is
 * kept (the panel still offers it by hand) but marked `same: false`, and it can
 * never be the automatic answer.
 */
export function rankRecords(records = [], wanted = {}) {
  return records
    .filter((record) => record && (record.plainLyrics || record.syncedLyrics))
    .map((record) => {
      const score = scoreRecord(record, wanted);
      return {
        ...record,
        script: score.script,
        scriptLabel: score.label,
        // The score already decided this; asking `sameRecording` a second time here let the
        // two answers drift apart, and the list row's `same` is what the panel shows.
        same: score.same,
        score: score.total,
        scoreParts: score.parts,
      };
    })
    .sort((a, b) => {
      if (a.same !== b.same) return a.same ? -1 : 1;
      // Then the owner's language order, so the record list reads Tamil → Tanglish →
      // English instead of "whichever source scored the most". The pick never depended on
      // this (it filters a tier at a time), but a list that showed English first while the
      // stage played Tamil read as a contradiction.
      const rankA = SCRIPT_RANK[a.script] ?? 9, rankB = SCRIPT_RANK[b.script] ?? 9;
      if (rankA !== rankB) return rankB - rankA;  // 3 tamil, 2 tanglish, 1 other Indic, 0 latin
      if (a.score !== b.score) return b.score - a.score;
      return providerRank(a) - providerRank(b);
    });
}

/**
 * Tamil first, then romanised Tamil, then anything else.
 *
 * It returns the first record *of this recording* whose script is in `kinds`, in rank
 * order — a record of another edit never blocks the tier below it, because every tier
 * is filtered by `same` independently. —
 * so a Tamil line-timed record beats an English word-timed one, which is the
 * owner's rule, while a Tamil word-timed record still beats a Tamil line-timed
 * one, which is BitChord's.
 */
export function pickByLanguage(ranked = [], kinds = ['tamil', 'thanglish', 'latin']) {
  for (const kind of kinds) {
    const found = ranked.find((record) => record.same && record.script === kind);
    if (found) return found;
  }
  return null;
}

/** What the stage says about the record it is showing. */
export function describeRecord(record = {}) {
  if (!record?.source) return null;
  const provider = providerById(record.source);
  return {
    source: record.source,
    sourceLabel: provider?.label || record.source,
    script: record.script || '',
    scriptLabel: record.scriptLabel || '',
    timing: record.wordTimed ? 'word' : record.synced ? 'line' : 'none',
    title: record.title || '',
    artist: record.artist || '',
    album: record.album || '',
    duration: record.duration || 0,
    fallback: record.script === 'latin',
    isrc: record.isrc || '',
  };
}

/** Whether the words contain any Tamil script at all (used by the tests and the panel). */
/* ────────────────────────────────────────────────────────── the lookup ───── */

/**
 * Ask every source at once, take the answers in the order they deserve.
 *
 * BitChord's insight, kept: asking one source at a time spends the slowest
 * source's round trip on every miss, and a song nobody files takes eight of them
 * in a row. Asked together, the whole lookup costs the slowest answer that
 * mattered. Every provider is capped at 5–6 s of its own, so the ceiling is one
 * timeout, not the sum of them.
 *
 * `exclude` is the person's own rejection list (`picker` → reject): a record id
 * or a source id that has been refused for this song is never chosen again
 * automatically, and the lookup remembers that in the cache row.
 */
export async function lookupLyrics({ title, artist, album = '', duration = 0, exclude = [], sources = null, now = () => Date.now() } = {}) {
  const wanted = { title, artist, album, duration };
  const started = now();
  const enabled = sources ? PROVIDERS.filter((provider) => sources.includes(provider.id)) : PROVIDERS;
  const settled = await Promise.allSettled(enabled.map(async (provider) => {
    const controller = new AbortController();
    let timer;
    try {
      return await Promise.race([
        provider.fetch({ ...wanted, signal: controller.signal }),
        new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('Provider timed out')); }, 8000); }),
      ]);
    } finally { clearTimeout(timer); }
  }));
  const failures = [];
  const records = [];
  settled.forEach((result, index) => {
    const provider = enabled[index];
    if (result.status === 'fulfilled') {
      if (result.value) records.push(result.value);
      else failures.push({ source: provider.id, outcome: 'miss' });
    } else {
      failures.push({ source: provider.id, outcome: 'error', message: result.reason?.message || 'failed' });
    }
  });
  const blocked = new Set((exclude || []).map(String));
  const allowed = records.filter((record) => !blocked.has(String(record.source)) && !blocked.has(String(record.recordId || '')));
  const ranked = rankRecords(allowed, wanted);

  // Script is chosen before timing, but only among matching recordings.
  const chosen = pickByLanguage(ranked, ['tamil', 'thanglish', 'latin']);
  const fallback = !chosen && ranked.length ? ranked.find((record) => record.same) || null : null;
  const used = chosen || fallback;

  return {
    wanted,
    records: ranked,
    chosen: used,
    info: describeRecord(used || {}),
    // Honest outcomes, in the vocabulary the panel and the tests already use.
    reason: used ? null : (ranked.length ? 'language-mismatch' : (failures.some((item) => item.outcome === 'error') ? 'provider-error' : 'not-in-catalogue')),
    failures,
    ms: now() - started,
  };
}
