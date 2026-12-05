# Fixed Canvas Music — release notes

## Layout and source mapping
- Desktop (>900px): app rail, Library on left, current artwork/lyrics on right, shared transport below.
- Mobile (≤900px): player canvas; Open Library reveals the bounded library sheet above persistent mini-player. Close/Return to player restores player. Short screens shrink artwork.
- New → `/api/music/new`: JioSaavn's own New Releases feed (`content.getAlbums`, newest first) — "New albums" cards with release dates, then "New tracks" with dates and Play all. A fresh visit opens here; the search-based list is the labelled fallback.
- Tracks → `/api/music/trending`, trending song selection (not a promise of a complete song catalogue); favourites filter and song search.
- Albums → `/api/music/albums`; selection → `/api/music/album`.
- Artists → `/api/music/artists`; selection → `/api/music/artist` top songs + available albums.
- Playlists → `/api/music/playlists` plus imported lists; selection → `/api/music/playlist`.
- Search → existing `/api/music/search`, results mapped to selected category.
- `tab` and mobile `library` state are URL-backed. Collection contents and query are local state.

Only panel contents scroll. Browsing and opening collections do not replace the queue. Playing a track/Play all explicitly queues its collection; Add to queue appends. Existing media focus, readiness/recovery, quality-position retention and streaming integrations are preserved. The global app dock is omitted only on Music.

## Focus mode (the lock button in the transport)

One button, three effects, and one thing that must stay truthful:

- **Blur.** Every layer except what you chose to look at blurs (`filter: blur(16px) brightness(.6)`):
  topbar, library, now-playing text, the Lyrics panel's own header and footer, transport, rail, dock.
  In **lyrics** mode the sleeve blurs too and the lines stay sharp; in **artwork** mode the sleeve stays
  sharp. Blurring is applied per layer rather than to an ancestor, because `filter` creates a stacking
  context — blurring `.mc-player` would trap the Artwork/Lyrics toggle under the lock layer.
- **The one live control.** The Artwork/Lyrics toggle is deliberately raised above the lock layer
  (`z-index:170` vs the guard's `150`) so you can change what focus shows without unlocking. It is the
  only interactive element while locked, and the touch guard is not an `aria-modal` dialog precisely
  because that control is meant to be used.
- **Touch lock, and nothing written on it.** `PocketLock` draws one thing — the drag handle at the
  bottom. There is no lock glyph, no "Focus locked", no swipe hint, no footer: a caption printed over the
  lyrics you locked the screen to look at defeats the point. The swipe's own feedback is the vignette
  thinning as you pull. Four ways out — swipe down anywhere, slide the handle right, Escape, or the Back
  button. Focus pushes exactly one history entry, so Back leaves focus instead of leaving the Music
  section; a gesture exit gives that entry back. The handle keeps an accessible label and the region keeps
  an accessible name, because the words were on screen, not gone from assistive tech.
- **Size is not part of focus.** Locking the screen used to shrink the sleeve to a thumbnail (60 px on
  desktop, 48×48 on phones), which is the one thing focus had no business changing: the artwork disc and
  the lyrics sleeve keep the measurements they have unlocked — `min(36dvh,360px)` / `min(43dvh,400px)`
  for the disc, `clamp(110px,13vw,190px)` / `min(25dvh,220px)` for the sleeve — on every breakpoint, and
  the phone rule that re-flowed the now-playing row under focus is gone with them. Focus changes what is
  sharp, not how big the record is.
- **Screen awake.** `lib/wakeLock.js` requests Screen Wake Lock inside the click (the API needs a user
  gesture), releases when focus ends, and re-takes it when the tab becomes visible again. Unsupported
  browsers (iOS before 16.4, some in-app browsers) and refusals are announced through the shell's status
  line ("This browser will not hold the screen awake") — the shell, not the guard, because the guard
  prints nothing now. Silence there would be the one lie this state must not tell. No silent-video
  fallback.

The mobile Lyrics panel has **no exit button**: the Library button leaves focus, and the gestures above
leave locked focus. The desktop expand glyph remains. The earlier `listeningMode` / `pocketMode`
prototype in `MusicEngine` (plus its second wake-lock implementation and the unused `muLockView` helper)
was dead code and has been removed.

**A desktop is never rearranged by a song.** Starting a track used to hand the screen to the lyrics — a
takeover that is right on a phone, where the stage *is* the screen, and wrong on a desktop, where the
Library being browsed sits in the same view. Playing a row on a desktop now moves nothing: the row simply
starts playing and the Library stays where it is. Focus is asked for, never assumed — the expand glyph or
the Lyrics button opens the big centred stage, and a bare `/music` opens the two-column Library + player
screen with the lyrics at their normal size. Phones keep the takeover, and keep `focus=1` in the URL, so a
rotate or a Back does not change what they were looking at.

Lyrics refresh, line-tap seek, follow/resume, timing offset and font-size controls are available. Plain lyrics are labelled and not fabricated as synchronized. Three appearance modes replace the ten legacy modes; the old provider-picker/translation UI is not retained — LRCLIB is still the only provider.

**One request per song, asked in the order the provider answers best.** A song's lyrics and its record
list come from the same lookup, and the lookup asks `track_name` *alone* first. That order is measured,
not assumed: LRCLIB treats the search fields as an AND filter, and this app's artist string is a credit
list ("Sai Abhyankkar, Sid Sriram, Karthik Netha" — lyricist, composer, singers joined) that rarely equals
LRCLIB's own `artistName`, so `track_name` + `artist_name` answers **200 with an empty array** far more
often than it helps. Across 116 real catalogue songs, the artist-first form found 74 % and returned an
empty record list for 27 of them; title-first found 78 %, filled the list with a median of 19 rows, and
left 11 songs empty. The artist form's single win — a record crowded out of a common title's 20-row page —
is why it is still asked, but only as the *second* question, and only when the first page carried no
record the matcher would accept. The free-text `q=` question (the one LRCLIB's own site asks) is spent
only when both returned no rows at all, and a refusal is never retried inside the lookup: a provider that
refused this request would refuse the next one, and the retry a person can press is worth more than one
spent automatically. Rows from the stages that ran are merged, one copy per record, so the narrowing
never shrinks the list. That is the whole reason the old cascade left: it walked a ladder (`/api/get`,
three title variants, two free-text queries and a last-resort query) and could spend a dozen requests on
one song, which is precisely how a community service starts answering 503 `ServerOverloaded`. The one
answer now carries both halves of the screen — the record the strict matcher accepts, shown on the stage,
and every record the search returned, listed in the panel — and it is remembered as a whole: fifteen
minutes in the process, 90 days in MongoDB (a miss for 12 hours), with two callers asking for the same
song at the same time sharing the call already in flight. Opening the list is therefore usually reading an
answer that already exists rather than asking again. A failure is stored nowhere, so the next ask is a
real ask, and a miss recorded during an outage is ignored from now on instead of being believed for
twelve hours.

**Recordings the catalogue renamed.** JioSaavn decorates some titles — "(Trending Version)",
"(Title Theme)", "(LoFi Mix)", "(Karaoke)", "(Reprise)", "(Remix by …)" — on the *same* recording, so an
exact-title comparison refused songs whose lyrics the provider plainly shows. The `catalogue-suffix`
tier strips those decorations from *this app's* title only, and still requires that the record agree on
the artist or the album **and** run within the duration tolerance; the verdict travels as the tier name
into the audit trail. Deliberately not stripped: M/F vocal markers (different recordings that can share a
duration to the second), Live, Acoustic, Instrumental, and language names (different words). A decoration
alone is never enough to accept, and nothing here changes what the *provider's* decorated titles mean.

**When the provider is busy.** The answer remembered for that song — the matched lyrics *and* the list —
is served instead, with a retry symbol beside the "Available" pill. The symbol appears whenever there is
something to ask for again: a busy provider, or a list with nothing in it. Nothing is invented, no other
song's words are substituted, and if nothing was ever saved for the song the panel keeps the honest
retryable state.

**Choosing a record.** One word in the panel's header — **Available** — opens the list of every record
the search returned for the current song: its title, its artist when that is not the song's, a glyph for
timed (a waveform) or plain (three lines) lyrics, and its length. This song's own records come first; the
rest of the search follows them, dimmed — including the covers, the karaoke cuts and the other languages
the gate rightly refuses to show automatically — as context to look through and pick from by hand. The record the
song is using carries a dot. The same set is offered again as a dropdown below the rows, so the whole list
can be seen at once and chosen in one gesture. The list exists because "wrong lyrics" is nearly always the
right song on the wrong record — a live cut, a different album, a karaoke track — and the strict identity
check refuses those; the list shows them anyway, because the owner can read the title and the length and
decide. Selecting a row (or an option) only *marks* it. The tick saves: the list closes, the record is
re-read from the provider on the server (the browser sends only the record id), and the panel reloads the
lyrics — from what the route already remembers, so a choice costs no extra call. One provider, several of
its records — and the choice is saved for everyone, so a phone and a desktop agree, and it appears in the
admin Lyrics tab. The panel offers no reset control: change the choice by choosing another record, or
remove it from the admin tab (the API's `clear` action). When a save fails the tick turns red for four
seconds and the reason goes to screen readers rather than onto the lyrics.

**Symbols, not sentences.** The panel prints words only where they are the content: the lyric lines, the
heading, the single word "Available", and the empty state for a song with no lyrics at all. Everything
else is a glyph — paste, follow and refresh in the footer row, timed/plain in the list, a dot for the
record in use, a red tick for a failed save. The paste form keeps its own help line, because a form is not
chrome. **The Lyrics view renders no artwork**: the sleeve was chrome around a lyric and a shrunken disc
on a locked screen, so it is not rendered there at all (which is also why the sleeve has no blur rule
under the touch lock any more). The disc belongs to the Artwork view, where it keeps its full size.

Appearance is stored under a new local storage key. Decorative spectrum is opt-in and is not an audio
analyser; reduced-motion hides it.

## Verification for this release
- `npm ci` succeeded.
- `test-lyrics-pipeline.cjs` and `test-music-pocket.cjs` pass: one search answers a song (the staged
  cascade may not come back), the questions are asked in the measured order — title, then the artist
  narrows, then one free-text question earned only by an empty answer — the merged list is never
  narrowed away, `catalogue-suffix` accepts a decorated catalogue title only with artist/album agreement
  and a matching length while M/F, Live and language markers survive untouched, the list reads the same
  lookup the stage does, a busy provider is served from memory with a retry symbol, a failure is never
  remembered, the tick is the only thing that writes and a choice is saved through the admin store with
  an audit entry; and on the shell side a desktop plays a row without moving any layout while no focus
  rule may resize the sleeve, with every unlocked size asserted to still exist.
- `npm run check` parses the source modules with no unresolved local imports (279 at the time of writing).
- Production webpack build passed, including after dependency audit fixes.
- Production dependency audit reported zero known vulnerabilities after compatible transitive updates.
- Production standalone server started; health endpoint responded.
- Fixture Chromium browser checks passed at 1440×900, 390×844, 320×568, 844×390: five tabs, collection opening/back, browse-without-play, explicit Play all using generated WAV, queue preserved on tab switch, queue contents, settings Escape close, lyrics focus, no page JS errors, body dimensions and transport within viewport.
- Browser tests use deterministic responses, placeholder artwork and generated WAV audio—not real copyrighted media or production upstreams.
- Real DB persistence, upstream availability, DRM, Docker runtime, Safari/iOS background audio and remote-control interaction were not tested.
- Older verification claims in repository documentation describe prior releases and are not new tests of this release.

To rerun fixture browser checks: install optional test tooling with `npm install --no-save --package-lock=false @playwright/test`, `npx playwright install --with-deps chromium`, start the built production server on port 7860 with test-only passwords and `LIVE_SYNC_MINUTES=0`, then run `npm run test:music`. `MUSIC_SCREENSHOTS` can specify a local output directory. Do not deploy fixture credentials.

## Deployment
The ZIP is a complete source repository, not a prebuilt binary. Use Node 22 LTS, your host's environment secrets, a working MongoDB and permitted upstream sources. `.env.example` contains placeholders only. Build `npm ci && npm run build`, launch `npm start`; PORT defaults to 7860. Existing Dockerfile and host configuration remain included. Back up your production DB before deploying. UI/source modifications were local; no GitHub push was made.
