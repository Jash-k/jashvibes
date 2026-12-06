// Which language is a set of lyric lines in, and which record wins.
//
// The complaint this covers: the stage showed Tamil sometimes, romanised Tamil
// sometimes, English sometimes, all labelled the same. These are the rules that
// make it deterministic — and the owner's order (Tamil script → Tanglish →
// English) enforced by a test rather than by good intentions.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// The lib modules use the  alias; the repo's alias-register hook resolves it,
// so this suite runs through  like the rest.
const load = async (file) => import(pathToFileURL(path.join(process.cwd(), 'lib', file)).href);

(async () => {
  const { detectScript, declaredScript, scriptPoints, SCRIPT_LABEL, hasWords } = await load('lyricsLang.js');
  const { parseTtml } = await load('lyricsSources.js');
  const { sameRecording, rankRecords, pickByLanguage, songName, describeRecord } = await load('lyricsEngine.js');

  /* ── the three scripts a Tamil song arrives in ───────────────────────────── */
  assert.equal(detectScript('வாத்தி கமிங் ஒத்து'), 'tamil');
  assert.equal(detectScript('[00:12.34] ஏய் என்னடா இது'), 'tamil');
  assert.equal(detectScript('Vaaththi coming oththae'), 'thanglish');
  assert.equal(detectScript('Naan unna nenachen, unna marakka mudiyala'), 'thanglish');
  assert.equal(detectScript('I thought of you, and I could not forget'), 'latin');
  assert.equal(detectScript('घूँघट उठा के मिला ले तू अखियाँ'), 'other-indic');
  assert.equal(detectScript(''), 'none');
  assert.equal(detectScript('[00:01.00]'), 'none');
  // A Tamil line with an English hook is still Tamil: the 25% floor.
  assert.equal(detectScript('வாத்தி coming ஒத்து'), 'tamil');
  // An English line quoting one Tamil word is not.
  assert.equal(detectScript('This is a song about a boy who says vanakkam every morning to everyone'), 'latin');
  assert.equal(hasWords(''), false);
  assert.equal(hasWords('ஹான்'), true);

  /* ── a declared language beats a guess ───────────────────────────────────── */
  // lrc.red's Tamil document is transliterated Apple text: the words read as
  // Tanglish, the document says "ta", and Tanglish is what the declaration means here.
  assert.equal(declaredScript('ta'), 'tamil');
  assert.equal(declaredScript('ta-IN'), 'tamil');
  assert.equal(declaredScript('thanglish'), 'thanglish');
  assert.equal(declaredScript('hi'), '');

  /* ── the owner's order ───────────────────────────────────────────────────── */
  assert.ok(scriptPoints('tamil') > scriptPoints('thanglish'));
  assert.ok(scriptPoints('thanglish') > scriptPoints('latin'));
  assert.ok(scriptPoints('latin') > scriptPoints('other-indic'));
  assert.equal(SCRIPT_LABEL.tamil.includes('Tamil'), true);
  assert.equal(SCRIPT_LABEL.thanglish.includes('Tanglish'), true);

  /* ── the right recording, and only then the language ─────────────────────── */
  assert.equal(songName('Vaathi Coming (From "Master")'), 'vaathi coming');
  assert.equal(songName('Mittai Mazhai [Tamil]'), 'mittai mazhai');
  assert.equal(sameRecording({ title: 'Vaathi Coming (From "Master")' }, { title: 'Vaathi Coming' }), true);
  assert.equal(sameRecording({ title: 'Vaathi Coming (Remix)' }, { title: 'Vaathi Coming' }), false);
  assert.equal(sameRecording({ title: 'Radhe Radhe' }, { title: 'Radhe Radhe (Reprise)' }), false);
  assert.equal(sameRecording({ title: 'A different song' }, { title: 'Vaathi Coming' }), false);

  const wanted = { title: 'Vaathi Coming', duration: 228 };
  const records = [
    { source: 'lrclib', title: 'Vaathi Coming', duration: 228, synced: true, plainLyrics: 'Vaaththi coming oththae\nNaan unna nenachen' },
    { source: 'youtube', title: 'Vaathi Coming', duration: 228, synced: false, plainLyrics: 'ஹான் ஹான்\nஏய் என்னடா இது' },
    { source: 'lrcred', title: 'Vaathi Coming', duration: 228, synced: true, wordTimed: true, plainLyrics: 'Aahn aahn\nAeii', lang: 'ta' },
    { source: 'lrclib', title: 'Radhe Radhe', duration: 200, synced: true, plainLyrics: 'घूँघट उठा के' },
  ];
  const ranked = rankRecords(records, wanted);
  assert.equal(ranked.at(-1).same, false, 'another song sorts last even as a record');
  // The pick is Tamil script first, whatever the timing — the owner's rule. So an
  // untimed YouTube record in Tamil script beats a word-timed Apple record whose
  // lines are transliterated (which is exactly what lrc.red returns for this song).
  const picked = pickByLanguage(ranked);
  assert.equal(picked.source, 'youtube');
  assert.equal(picked.script, 'tamil');
  // Inside Tamil script the order is still timing: word, then line.
  const timedTamil = rankRecords([
    { source: 'lrcred', title: 'Vaathi Coming', duration: 228, synced: true, wordTimed: true, plainLyrics: 'வாத்தி கமிங் ஒத்து\nஏய் என்னடா இது' },
    { source: 'lrclib', title: 'Vaathi Coming', duration: 228, synced: true, plainLyrics: 'வாத்தி கமிங் ஒத்து\nஏய் என்னடா' },
  ], wanted);
  assert.equal(pickByLanguage(timedTamil).source, 'lrcred', 'word timing wins inside Tamil');
  // And a record whose words are romanised is Tanglish even when lrc.red declares
  // the document Tamil — the declaration is not evidence, the words are.
  assert.equal(ranked.find((record) => record.source === 'lrcred').script, 'thanglish');
  // With no Tamil-script record at all, Tanglish is next — not the English translation.
  const noTamil = rankRecords([
    { source: 'lrclib', title: 'Vaathi Coming', duration: 228, synced: true, plainLyrics: 'I thought of you and I could not forget' },
    { source: 'lrclib', title: 'Vaathi Coming', duration: 228, synced: false, plainLyrics: 'Naan unna nenachen, unna marakka mudiyala' },
  ], wanted);
  assert.equal(pickByLanguage(noTamil).script, 'thanglish');
  // …and English only when it is all there is.
  const onlyEnglish = rankRecords([{ source: 'youtube', title: 'Vaathi Coming', duration: 228, plainLyrics: 'I thought of you' }], wanted);
  assert.equal(pickByLanguage(onlyEnglish).script, 'latin');

  /* ── TTML: the word timing the old pipeline never had ───────────────────── */
  const ttml = '<?xml version="1.0"?><tt xmlns="http://www.w3.org/ns/ttml" xmlns:lrc="http://lrc.red/lyric-ttml-internal" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" lrc:timing="Word" xml:lang="ta"><body dur="3:48.258"><div begin="6.620" end="7.321"><p begin="6.620" end="7.321"><span begin="6.620" end="7.321">Aahn</span></p></div><div begin="7.607" end="8.498"><p begin="7.607" end="8.498"><span begin="7.607" end="7.998">Aahn</span> <span begin="7.998" end="8.498">aahn</span></p></div></body></tt>';
  const parsed = parseTtml(ttml);
  assert.equal(parsed.lines.length, 2);
  assert.equal(parsed.lines[0].time, 6.62);
  assert.equal(parsed.lines[1].text, 'Aahn aahn');
  assert.equal(parsed.words.length, 2);
  assert.equal(parsed.words[1].spans.length, 2);
  assert.equal(parsed.lang, 'ta');
  assert.deepEqual(parseTtml(''), { lines: [], words: [], lang: '' });
  assert.deepEqual(parseTtml('<html>not ttml</html>'), { lines: [], words: [], lang: '' });

  /* ── what the stage is told it is showing ───────────────────────────────── */
  // The list now reads in the owner's language order, so its head is the Tamil record; the
  // label test is about `describeRecord` naming a provider, so it asks for a specific record
  // rather than for whichever one happens to sort first.
  const info = describeRecord(ranked.find((record) => record.source === 'lrcred'));
  assert.equal(info.sourceLabel, 'lrc.red');
  assert.equal(info.timing, 'word');
  assert.equal(info.fallback, false);
  assert.equal(describeRecord({ source: 'youtube', script: 'latin' }).fallback, true);

  console.log('PASS lyrics language rules: Tamil script → Tanglish → English, word timing wins inside a script, '
    + 'another recording never chosen, the words decide the language (not a declaration), Apple TTML parsed with per-word spans.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
