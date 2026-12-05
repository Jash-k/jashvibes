# Live TV

Every source (feed) → synced channel rows → one card per channel name of **one**
source, with that channel's streams from that source as variants, best quality
first → the player tries those and only shows an error when none of them plays.

**Every source is on and kept in sync; one of them is the default.** `/live`
opens with the default and shows that source only. The viewer may switch source
by hand — the switcher beside the Tamil / All India toggle, or a button on the
error screen — and the page then shows that source. **Nothing ever switches
source by itself.**

There is no health probe, sweep, admission gate or attestation. A source that
fails to load records its error; a channel is shown until the admin hides or
deletes it.

```
Admin → TV → Sources        livesources        lib/live/sync.js
        ↓ sync (every source that is on)
                            livechannels       models/LiveChannel.js
        ↓ buildCatalogue
GET /api/live/channels      cards + variants   lib/live/catalogue.js
        ↓ pick a variant
GET /api/live/resolve       url + token + keys lib/live/resolve.js
        ↓
LivePlayer → liveTv policy → JashPlayer         components/live/Player.jsx
```

## Data

`livesources` (`models/LiveSource.js`)

| field | meaning |
|---|---|
| `sourceId`, `label` | identity and the name shown to viewers |
| `type`, `url` | `m3u` or `json`, and the feed URL |
| `enabled` | on or off. Every source that is on is synced and can be chosen by a viewer |
| `isDefault` | true for the ONE source `/live` opens with |
| `order` | the order of the list (lower first); it does not affect playback |
| `tamil` | `''` detect · `hint` every row is Tamil · `filter` keep only Tamil rows |
| `jio` | a JioTV feed: its rows carry a Jio token and ClearKey keys |
| `headers` | extra request headers for the feed |
| `note` | one line shown in the admin list, so the right feed is easy to pick |
| `count`, `lastSyncAt`, `lastError` | what the last sync did |

The seed list (`lib/live/seedSources.js`) is seven sources: `jio-stb`
(JioTV+ STB, the default), `jio-stb-mirror`, `jio-lodalahsun`
(`https://lodalahsun.com/`, a second Jio STB host), `tamil-local`,
`tamil-gemini`, `iptv-org-tamil`, `iptv-org-india`. The JioTV+ Mobile and
JioTV+ Web feeds were removed on 2026-12-05 and are no longer seeded.

`livechannels` (`models/LiveChannel.js`)

`channelId` is `<sourceId>-<sha1(canonical url)[0:16]>`, so one stream is one
row and re-syncing updates it in place. A row keeps the stream `url` without
its token, the token in `cookie`, ClearKey pairs in `keys`, the feed's
`userAgent` / `referer` / `headers`, `format`, `category`, `tamil`, `groupKey`
(the normalised name that groups a source's streams into one card), `hidden`,
`hero`, and `edited.{name,logo,category,tamil}` — the fields an admin overrode,
which a later sync leaves alone.

Categories are fixed (`lib/live/categories.js`): GEC, News, Movies, Music,
Devotional, Kids, Sports, Local, Other.

## Sync — `lib/live/sync.js`

- `seedDefaultSources()` adds the seed sources that are missing, switched on,
  and marks `jio-stb` as the default when it is new. Existing rows are never
  touched; after the first seed the admin owns the list.
- `ensureDefaultSource()` runs at most once a minute on catalogue and admin
  requests. On an install that predates the all-sources rule it switches every
  source on, once (recorded in settings, so a source the admin turns off later
  stays off), and marks the first source as the default. From then on it only
  makes sure there is exactly one default and that it is on. It also backfills
  the seed notes, once.
- `dropRemovedSources()` runs first: a database that still has JioTV+ Mobile
  or JioTV+ Web (`REMOVED_SOURCE_IDS`) loses those sources and their rows,
  once, before "every source is on" could switch them back on.
- `syncSources({ sourceId })` syncs one source (even one that is off, so it can
  be filled before it is shown), or every source that is on. A feed that cannot
  be read or parsed records `lastError` and changes nothing else.
- `maybeSyncStaleSources()` is the timer: the first request to
  `/api/live/channels` after a source that is on is older than
  `LIVE_SYNC_MINUTES` refreshes it in the background, without blocking the
  response. A source that was never synced is awaited instead (8 s at most,
  once a minute), so switching to it fills /live without a manual sync.
- Rows the feed no longer lists are deleted — unless the feed shrank to less
  than half of a list of 20 or more, which is treated as a broken feed.
- A Jio DASH row with no ClearKey pair is not stored: it cannot be decrypted.
- A stream token in the URL (`__hdnea__`) is moved into `cookie` at sync time
  and re-attached when the stream is played.
- An M3U `#KODIPROP:…license_key=` line is a comma-separated list: every
  `kid:key` pair on the line is stored, one per DRM period.

## Catalogue — `GET /api/live/channels`

`?scope=tamil|all&category=<id>&q=<text>&source=<id>` → `{ ok, scope, category,
q, count, totalVariants, channels, categories, source, sourceLabel,
defaultSource, sources, needSync, hint, generatedAt }`.
`count` is the number of cards returned; `totalVariants` counts the stream rows
behind the whole catalogue of that source.

`source` is the source the page is showing: the one asked for when it is on,
otherwise the default. `sources` lists every source that is on (plus
`manual`), each with `count` and `isDefault`.

Each card is `{ id, name, altName, logo, category, tamil, categories,
variants: [{ channelId, sourceId, sourceLabel, format, tamil, category,
name? }] }`.

- A card belongs to **one source**: every variant has the same `sourceId`, so
  the player's ladder can never leave the source the page is showing.
- Variants are ordered by quality — UHD, FHD, HD, SD — read from the stream's
  name, or from its URL path when the name says nothing
  (`variantQualityRank()` in `lib/live/catalogue.js`).
- A variant carries its own `name` only when the feed named it differently
  from the card ("Star Vijay HD", "Star Vijay").
- A hand-added channel (`sourceId: 'manual'`) is always its own card, with the
  id `manual:<normalised name>`, and is shown with every source.

The built catalogue is kept in memory per source for
`LIVE_CHANNELS_CACHE_TTL_MS` (15 s) and every model write drops it, so an admin
edit is visible on the next request. The response is gzipped.

## Alternatives — `GET /api/live/alternatives`

`?channelId=<id>` → `{ ok, origin: { sourceId, channelId, name }, alternatives:
[{ sourceId, label, channelId, name, format }] }`: the same channel on the other
sources that are on, the best stream of each, in list order
(`lib/live/alternatives.js`). It is a list for the error screen's buttons —
nothing calls it to change source by itself.

## Resolve — `GET /api/live/resolve`

`?channelId=<id>&refresh=1` → `{ ok, channel, playUrl, originUrl, cookie, drm,
clearKeys, format, needsProxy, expiresAt, tokenSource }`, or
`{ ok:false, status, code, retryable, error }` with `code` one of `NOT_FOUND`,
`SOURCE_DISABLED`, `NO_TOKEN`.

- A row whose source is off answers `SOURCE_DISABLED`.
- A Jio row whose token is missing, expiring within ten minutes, or has no keys
  of its own is looked up by rendition (host + path) in the Jio feeds that are
  on (`lib/live/jioToken.js`, rebuilt at most every 5 minutes, or 15 s when
  forced).
- The browser plays a stream directly unless it cannot: `http://` URLs, a
  cookie / Referer / User-Agent requirement, or `forceProxy`. Those go through
  `/api/live-proxy`, which adds the headers and fixes mixed content.

## Player

`components/live/Player.jsx` resolves one variant and hands it to `JashPlayer`
through `lib/player/policy/liveTv.js`.

- ClearKey pairs come from the feed's key list; a licence URL becomes a licence
  server instead.
- Recoveries, in order: for a Jio row, ask the server for a current token and
  reload; then retry through the relay. A 451 (wrong region) skips the token
  refresh — the CDN is refusing the viewer's IP, not the token.
- A hard refusal (401/403/404/410/451) with no recovery left is terminal, so
  `LivePage.jsx` moves to the next stream of the same card: same source, best
  quality first. Only when every stream has failed does the page show the error
  screen.
- **No starting screen.** Nothing is drawn over a stream that is starting: the
  frame stays black (the player's poster is the channel's logo) until the first
  frame or the error screen. A card with the logo, the name and a spinner used
  to cover it for up to 15 s, which read as a second loading screen.
- **Error screen.** It says why, and "Tried all N streams from <source>". The
  buttons are *Try again*, *Back to the page's source* (after a hand-picked
  alternative) and one button per other source that carries the channel
  (`/api/live/alternatives`). Nothing is tried until the viewer presses one.
- **Streams list.** The channel's streams are in the player's settings panel
  ("Streams for this channel"), not under the picture; picking one plays it.
  The page keeps one line under the player: the channel, the source, and
  *Favorite*.
- On desktop the frame is the largest 16:9 box that fits the centre column
  (`.jvp-live-fill` / `.jvp-live-box` in `app/globals.css`); on a phone it is
  the full width.
- PageUp / PageDown zap through the visible list, and `G` opens the in-player
  channel guide while the player has focus.

The viewer's source choice is remembered on the device
(`localStorage['jash_live_source']`). A deep link `/live?channel=<id>` switches
once to the source that owns the row, then stays there.

## Admin

`/admin?tab=tv` has two screens.

| route | what it does |
|---|---|
| `GET /api/live/admin/sources` | list every source with count, last sync, note, on/off and which one is the default |
| `POST /api/live/admin/sources` | add a source (it arrives on), edit one, or `{action:'seed'}` to restore the defaults |
| `PATCH /api/live/admin/sources` | `{sourceId, isDefault:true}` makes it the default · `{sourceId, enabled:false}` turns it off (409 for the default) · `{sourceId, enabled:true}` turns it on · `{sourceId, ...fields}` edits it |
| `DELETE /api/live/admin/sources?sourceId=` | delete a source and its channels; returns `nextDefault` |
| `POST /api/live/admin/sync` | `{sourceId?}` → per-source results; no id syncs every source that is on |
| `GET /api/live/admin/channels` | `q`, `source`, `category`, `scope=tamil\|all\|hidden`, `page`, `pageSize`; returns `defaultSource` |
| `POST /api/live/admin/channels` | add a channel by hand (one row per stream URL) |
| `PATCH /api/live/admin/channels` | `{ids, action: edit\|hide\|unhide\|delete\|hero\|unhero}` |
| `DELETE /api/live/admin/channels?channelId=` | delete one channel |
| `GET /api/live/admin/session` | admin session check |

- There is exactly one default, and it cannot be turned off — only replaced —
  so /live is never left without a source by a stray click. Deleting the
  default hands the default to the next source that is on.
- There is no reorder: order no longer decides what plays.
- `/api/live/hero` ignores a pin whose source is off.
- The Channels screen opens on the default source. The source filter reaches
  every other source's rows, marked `SOURCE OFF` when that source is off.
- All of these require the admin session (`lib/serverAuth.js`) and are audited
  (`lib/adminAudit.js`). Hiding keeps the row; deleting removes it, and a later
  sync brings it back only if its feed still lists it.

## Environment

| variable | default | meaning |
|---|---|---|
| `LIVE_SYNC_MINUTES` | `30` | how long a source that is on may go unsynced (5–720; `0` = never) |
| `LIVE_CHANNELS_CACHE_TTL_MS` | `15000` | in-memory catalogue lifetime, per source |
| `LIVE_INDEX_SYNC` | `1` | `0` skips the boot-time index reconciliation |

## Tests

`scripts/live/test-live-pipeline.mjs` covers the pure contracts: feed parsing
(including the lodalahsun M3U shape), categories and Tamil detection, the
one-source catalogue (quality order, a hand-added card never joining a feed
card), sync preparation, the seeds and the default, source selection, the
alternatives list, Jio token helpers, the relay decision, the playback policy,
the player shell's framing, and that the removed health / V2 code stays
removed.

Browser checks live outside the repository (`qa/` in the workspace):
`liveui.py` (the page), `liveadmin.py` (Admin → TV) and `quick.py` (the source
switcher, the error screen, the settings panel, the phone search button).

## Limits

- JioTV streams only play from India: the CDN answers 451 elsewhere. Outside
  India the page tries each stream of the channel, shows the error screen, and
  waits — another source is offered, never chosen automatically.
- A Jio row needs a live `__hdnea__` token and its ClearKey list. A row of one
  Jio feed with no key of its own borrows one, by rendition path, from another
  Jio feed that is on.
- The lodalahsun host generates a new playlist per request; its tokens last six
  hours.
- ClearKey DASH needs desktop Chromium/Firefox or Android Chrome.
- The feeds are third-party and change without notice. A source that stops
  working shows its error in Admin → TV → Sources; nothing is hidden for it.
