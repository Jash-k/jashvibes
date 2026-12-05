# Lyrics pipeline

Five sources, one rule for what to show: **Tamil script first, then romanised
Tamil (Tanglish), then English** — and whichever one is shown says so.

## Order of operations

```
song metadata (title, artist, album, duration)
  ─→ the owner's / viewer's saved choice        (database, read first, always wins)
  ─→ in-memory bundle                           (15 min, 120 songs)
  ─→ MongoDB cache                              (found answers only, 90 days)
  ─→ one lookup across every source, in parallel
       lrcred        lrc.red      Apple word-timed TTML (search.json → s/{ISRC}.ttml)
       betterlyrics  boidu.dev    the same TTML from the second host
       lrclib        lrclib.net   line-timed LRC, the largest catalogue
       kugou         kugou.com    line LRC, hash → id → accesskey → base64
       youtube       innertube    the song's own lyrics tab (plain text, Tamil script)
  ─→ sameRecording filter   ─→ rank by timing, language, duration, source
  ─→ pick the best Tamil record; else the best Tanglish; else the best English
  ─→ cache the answer, then reply with the words *and* what they are
```

`lib/lyricsEngine.js` owns the decision, `lib/lyricsSources.js` owns the
endpoints and their parsers, `lib/lyricsLang.js` owns what language a line of
words is in, and `app/api/music/lyrics/route.js` owns the transport. Nothing
else makes a choice.

## The rule

Two questions are asked of every record, in this order.

1. **Is this the same recording?** Title folded (`songName`), packaging brackets
   dropped (`From "Master"`, `Tamil`, `Soundtrack`), version words kept
   (`Remix`, `Live`, `Reprise`, `Sped Up` — these name a *different* recording),
   duration within tolerance. A remix's words played in time with the original is
   the worst thing a lyrics stage can do.
2. **What language are the words?** `detectScript` reads the letters: Tamil
   codepoints → `tamil`, Latin letters that fold onto Tamil phonology →
   `thanglish`, plain Latin → `latin`, another Indic script → `other-indic`.

A declared language is **not** evidence. lrc.red's *Vaathi Coming* TTML says
`xml:lang="ta"` and its words are transliterated Apple text; ranking on the
declaration put Tanglish in the Tamil slot. `scriptOf` always reads the words.

Timing only breaks ties **inside** a language tier: a plain Tamil record from
YouTube beats a word-timed Tanglish record from lrc.red, and inside Tamil a
word-timed record beats a line-timed one. That is deliberate — the owner asked
for the words in Tamil, and the karaoke highlight is a second reward.

`describeRecord` then labels the answer: script, source and timing. The panel
prints one quiet line above the words (`Tamil · தமிழ் · LRCLIB · line timing`)
and the record list badges every row with its script, so an English fallback can
never be mistaken for Tamil.

## Sources, and what each is for

| id | what it gives | why it is here |
| --- | --- | --- |
| `lrcred` | Apple word-timed TTML | the only word-level timing that exists for film songs |
| `betterlyrics` | the same TTML, second host | a second path to the same records when lrc.red is down |
| `lrclib` | line LRC | the largest catalogue, and the only one that carries most Tamil songs as Tamil script |
| `kugou` | line LRC | covers the Indian catalogue the LRC sources miss; keyword search needs its hash chain, which the adapter implements |
| `youtube` | the song's lyrics tab, plain | exact recordings only; the only source with full Tamil script for some songs |

Dropped, with the evidence: **LyricsPlus** (`lyricsplus.prjktla.workers.dev`
answers 404/`1042` from every host in the BitChord list), **SimpMusic** and
**Unison** (`404`), **Megalobiz** (HTML scrape, no stable contract),
**BiniLyrics** (`307` off the BitChord endpoint). The adapters are gone rather
than left switched off, so the file is the list of what actually answers.

Two provider traps are load-bearing and must not be "cleaned up":

- **BetterLyrics must never be sent `al`.** With the album it switches to a keyed
  path and answers `401 API key required`; without it, the same endpoint answers
  normally. A miss is `{"ttml": ""}`, not a 404.
- **YouTube lyrics are not in `descriptionBodyText`.** They are in
  `musicDescriptionShelfRenderer.description.runs`, and the tab only exists on an
  exact recording — so up to three search hits are tried in order, and the first
  one with the tab wins.

## Budgets and the answer

Each source gets its own 2.5 s slice and the whole lookup a 9 s ceiling; a source
that misses or fails is dropped, never waited for. A measured *Vaathi Coming*
lookup across five sources is 860–980 ms, and 578 ms when only YouTube answers.

The route caches **only found answers** (`entry.result || entry.list.length`).
An outage is never stored as a verdict: a `none`/`provider-error` row in the
cache is ignored on read, so a bad minute cannot poison a song for 90 days.
`Retry-After: 2` accompanies a 503.

## Choosing a record

`GET /api/music/lyrics?candidates=1` returns every record for the song with its
`script`, `wordTimed`, `same` and the `autoId`/`savedId` that are in force.
`POST {action:'choose', source, recordId}` re-fetches the record **server-side**
(`fetchRecord`) — the browser never sends lyrics text — pins it with
`saveLyricsOverride` and writes an audit row (`lyrics.choose`, with a
before/after `lyricsSnapshot`). `POST {action:'clear'}` removes the pin. Both
need an owner session; both are the same store the admin Lyrics tab writes.

`?force=1` bypasses every cache, `?reload=1` skips the cache but keeps the
owner's pin.

## Checks

- `scripts/test-lyrics-languages.cjs` — detection (including the 25 %
  Tamil-with-English-hook floor), the script tier, `songName`/`sameRecording`,
  the three-tier pick, TTML parsing.
- `scripts/test-lyrics-pipeline.cjs` — the source list and its order, the one
  lookup, the route contract (choose/clear, audit, override-first), the panel.
- `scripts/test-music-browser.cjs` — the panel in a browser, at four viewports,
  asserting the provenance line names the script, the source and the timing.
