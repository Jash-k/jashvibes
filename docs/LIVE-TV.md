# Live TV

One source (feed) → synced channel rows → one card per channel name of that
source, with the channel's streams from that source as variants, best quality
first → the player tries those and only shows an error when none of them plays.

**/live is wired to one source at a time.** The admin picks it in
Admin → TV → Sources; every other source stays in the list, switched off, and
can be chosen by hand at any time. Nothing ever falls back to another source.

There is no health probe, sweep, admission gate or attestation. A source that
fails to load records its error; a channel is shown until the admin hides or
deletes it.

```
Admin → TV → Sources        livesources        lib/live/sync.js
        ↓ sync (the active source)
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
| `enabled` | true for the ONE source /live is wired to |
| `order` | the order of the list (lower first); it no longer affects playback |
| `tamil` | `''` detect · `hint` every row is Tamil · `filter` keep only Tamil rows |
| `jio` | a JioTV feed: its rows carry a Jio token and ClearKey keys |
| `headers` | extra request headers for the feed |
| `note` | one line shown in the admin list, so the right feed is easy to pick |
| `count`, `lastSyncAt`, `lastError` | what the last sync did |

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

- `seedDefaultSources()` adds the eight seed sources (`lib/live/seedSources.js`)
  that are missing. Only `jio-stb` (JioTV+ STB) is switched on; the other seven
  arrive off. Existing rows are never touched; after the first seed the admin
  owns the list.
- `ensureSingleActiveSource()` runs at most once a minute on catalogue and
  admin requests. On an install that predates the one-source rule it keeps the
  first source of the old order and switches the rest off, once. It also
  backfills the seed notes, once.
- `syncSources({ sourceId })` syncs one source (even a switched-off one, so it
  can be filled before it is chosen), or the active source. A feed that cannot
  be read or parsed records `lastError` and changes nothing else.
- `maybeSyncStaleSources()` is the timer: the first request to
  `/api/live/channels` after the active source is older than
  `LIVE_SYNC_MINUTES` refreshes it in the background, without blocking the
  response. A source that was never synced is awaited instead (8 s at most,
  once a minute), so switching to it fills /live without a manual sync.
- Rows the feed no longer lists are deleted — unless the feed shrank to less
  than half of a list of 20 or more, which is treated as a broken feed.
- A Jio DASH row with no ClearKey pair is not stored: it cannot be decrypted.
- A stream token in the URL (`__hdnea__`) is moved into `cookie` at sync time
  and re-attached when the stream is played.

## Catalogue — `GET /api/live/channels`

`?scope=tamil|all&category=<id>&q=<text>` → `{ ok, scope, category, q, count,
totalVariants, channels, categories, sources, needSync, hint, generatedAt }`.
`count` is the number of cards returned; `totalVariants` counts the stream rows
behind the whole catalogue.

Each card is `{ id, name, altName, logo, category, tamil, categories,
variants: [{ channelId, sourceId, sourceLabel, format, tamil, category,
name? }] }`.

- A card belongs to **one source**: every variant has the same `sourceId`, so
  the player's ladder can never leave the feed /live is wired to.
- Variants are ordered by quality — UHD, FHD, HD, SD — read from the stream's
  name, or from its URL path when the name says nothing
  (`variantQualityRank()` in `lib/live/catalogue.js`).
- A variant carries its own `name` only when the feed named it differently
  from the card ("Star Vijay HD", "Star Vijay").
- A hand-added channel (`sourceId: 'manual'`) is always its own card, with the
  id `manual:<normalised name>`, even when a feed channel has the same name.

The built catalogue is kept in memory for `LIVE_CHANNELS_CACHE_TTL_MS` (15 s)
and every model write drops it, so an admin edit is visible on the next
request. The response is gzipped.

## Resolve — `GET /api/live/resolve`

`?channelId=<id>&refresh=1` → `{ ok, channel, playUrl, originUrl, cookie, drm,
clearKeys, format, needsProxy, expiresAt, tokenSource }`, or
`{ ok:false, status, code, retryable, error }` with `code` one of `NOT_FOUND`,
`SOURCE_DISABLED`, `NO_TOKEN`.

- A row whose source is not the active one answers `SOURCE_DISABLED`.
- A Jio row whose token is missing, expiring within ten minutes, or has no keys
  of its own is looked up by rendition (host + path) in the **active** Jio feed
  (`lib/live/jioToken.js`, rebuilt at most every 5 minutes, or 15 s when
  forced). No other feed is consulted.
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
  quality first. Only when every stream has failed does the page show an error
  with Retry. Another source is never tried.
- PageUp / PageDown zap through the visible list, and `G` opens the in-player
  channel guide while the player has focus.

## Admin

`/admin?tab=tv` has two screens.

| route | what it does |
|---|---|
| `GET /api/live/admin/sources` | list every source with count, last sync, note and which one is active |
| `POST /api/live/admin/sources` | add a source (it arrives switched off), edit one, or `{action:'seed'}` to restore the defaults |
| `PATCH /api/live/admin/sources` | `{sourceId, enabled:true}` switches /live to that source; `{sourceId, ...fields}` edits it |
| `DELETE /api/live/admin/sources?sourceId=` | delete a source and its channels |
| `POST /api/live/admin/sync` | `{sourceId?}` → per-source results; no id syncs the active source |
| `GET /api/live/admin/channels` | `q`, `source`, `category`, `scope=tamil\|all\|hidden`, `page`, `pageSize`; returns `activeSource` |
| `POST /api/live/admin/channels` | add a channel by hand (one row per stream URL) |
| `PATCH /api/live/admin/channels` | `{ids, action: edit\|hide\|unhide\|delete\|hero\|unhero}` |
| `DELETE /api/live/admin/channels?channelId=` | delete one channel |
| `GET /api/live/admin/session` | admin session check |

- Switching is exclusive: the chosen source becomes active and every other one
  is switched off in the same request. The active source cannot be switched
  off — only replaced — so /live is never left without a source by a stray
  click. Deleting the active source does leave none, and the Sources screen
  says so.
- There is no reorder: with one source, order no longer decides what plays.
- A homepage pin on a channel of another source is cleared when the source is
  switched; `/api/live/hero` also ignores a pin whose source is not active.
- The Channels screen opens on the active source. The source filter reaches
  every other source's rows, marked `SOURCE OFF`.
- All of these require the admin session (`lib/serverAuth.js`) and are audited
  (`lib/adminAudit.js`). Hiding keeps the row; deleting removes it, and a later
  sync brings it back only if its feed still lists it.

## Environment

| variable | default | meaning |
|---|---|---|
| `LIVE_SYNC_MINUTES` | `30` | how long the active source may go unsynced (5–720; `0` = never) |
| `LIVE_CHANNELS_CACHE_TTL_MS` | `15000` | in-memory catalogue lifetime |
| `LIVE_INDEX_SYNC` | `1` | `0` skips the boot-time index reconciliation |

## Tests

`scripts/live/test-live-pipeline.mjs` (part of `npm run verify`) covers the pure
contracts: feed parsing, categories and Tamil detection, the one-source
catalogue (quality order, a hand-added card never joining a feed card), sync
preparation, the seed's single active source, Jio token helpers, the relay
decision, the playback policy, and that the removed health / V2 code stays
removed.

## Limits

- JioTV streams only play from India: the CDN answers 451 elsewhere. Outside
  India the page tries each stream of the channel and then shows the error —
  there is no fallback to another source.
- JioTV+ Web lists ClearKey keys but no tokens. As the only source it has no
  token to play with, so its streams answer `NO_TOKEN`; its note in the Sources
  list says so.
- ClearKey DASH needs desktop Chromium/Firefox or Android Chrome.
- The feeds are third-party and change without notice. A source that stops
  working shows its error in Admin → TV → Sources; nothing is hidden for it.
