# Database maintenance

The app only ever deletes a row when you ask it to, so a database that has survived a few
versions collects three kinds of quiet mess:

* **rows duplicating a key that is supposed to be single** — the catalogue cache
  (`tamilmv_scrapes`) and the manual poster matches (`title_matches`) are both written with
  `upsert`, and an upsert is not atomic against a concurrent one;
* **live channels nothing can show** — their source row no longer exists;
* **indexes that cost writes without serving a query**, plus old collections from earlier
  versions that no code reads any more.

None of it raises an error. It shows up as a database that only grows, and as an admin panel
that slowly stops matching reality.

`scripts/db-maintenance.cjs` is the pass that clears it. It is **dry by default**: the audit
reads, prints what it would do, and changes nothing until you ask for a tier.

## Running it

```bash
npm run db:audit                                  # read-only report — always safe
npm run db:clean                                  # safe tier
npm run db:clean -- --drop media                  # + drop one named legacy/unknown collection
npm run db:clean -- --drop-indexes                # + drop the known low-value indexes
```

Flags: `--all` (accepted for compatibility; same as the safe tier) · `--json` · `--uri=<uri>` ·
`--help`.

It uses the same connection chain as the app — `DB` → `DB_URI` → `MONGODB_URI` — so anywhere
the app can connect, the tool can too: your machine, a VPS shell, or the **Shell** tab of the
Render service (the dependencies are already installed there).

**Take a backup first if the database holds anything you would miss:**

```bash
mongodump --uri "$DB" --out ./backup-$(date +%F)
```

## The tiers

| Tier | Command | What it removes or repairs |
|---|---|---|
| audit | `db:audit` | nothing — report only |
| safe | `db:clean` | duplicate cache/match rows (keeping the freshest), channels whose source row **does not exist at all**, the `count` on `livesources`, the indexes the app relies on |
| explicit | `--drop <name>` / `--drop-indexes` | one named collection (a legacy or unknown one), or the known low-value indexes |

The `all` tier and its unused / broken / not-seen / hidden channel rules went with the Live TV
rebuild: every field those rules read no longer exists, and Live TV now removes its own rows (a
sync deletes what its feed no longer lists; the admin hides or deletes by hand). `--all` is still
accepted and does what the safe tier does.

`--drop` and `--drop-indexes` are separate commands on purpose: asking to drop one collection
never quietly runs the other tiers alongside it.

## What is never touched

| Protected | Why |
|---|---|
| Channels **added by hand**, **pinned to the homepage**, or with a field the admin **edited** | They encode a decision you made. Hand-added channels have no source row by design, so they are never orphans. |
| Channels that are **hidden** | Hidden is a decision, not mess. They are counted and kept. |
| `catalogoverrides` rows | Renames, pins and hides that cannot be regenerated. Reported, never removed. |
| `title_matches` rows, other than exact duplicate keys | Manual poster matches — a duplicate row is noise, a lone row is your work. |
| `voditems` — **all of them** | See below. |
| `stremiopins` | They self-prune when you next save the Stremio shelf. |
| `settings`, `liveprofiles`, `stremioaddons`, `vodsources`, `musicplaylists` | Configuration. Reported, never touched. |

**VOD items are reported and never deleted**, and this is deliberate rather than cautious:
`/api/vod` filters on `hidden` alone, so an item with an empty `sources` array is *still listed*
on `/classics`. Deleting those would remove content you can see. The audit counts them —
`no source`, `no streams`, `unmatched` — so you can decide, one by one, in the admin panel.

## Reading the report

```
INVENTORY      every collection with its size and last write. Anything not read by the app is
               called out as `unknown`; anything the app no longer reads as `legacy`.
DUPLICATES     groups of rows sharing a key that should be single — the freshest is kept.
LIVE CHANNELS  how many are shown, hidden, protected or hand-added, and how many have no
               source row at all.
SOURCE         the `count` on a source that drifted from the rows it summarises, with the
COUNTERS       exact numbers: `count 999 → 14`.
VOD ITEMS      counts for your attention. Nothing is deleted.
INDEXES        what the app needs and does not have, and what nothing has used.
PLAN           every action with its tier, so `--safe` and `--all` are never a surprise.
```

A tidy database ends with `nothing to do — the database is already tidy`.

## Notes

* **Usage counts are evidence, not proof.** `$indexStats` resets when `mongod` restarts, so an
  index can read "0 ops" while still being useful. Only the known low-value set is ever dropped,
  and their ops are printed next to them: the indexes of the old Live TV schema
  (`livechannels.selected_1`, `favorite_1`, `live_list_hot`, `live_by_source`), the
  low-cardinality `livechannels.hidden_1`, and the unused `musicplaylists` text index.
* **`media` is a legacy collection.** It is the v10 catalogue (`sources[]` with embedded
  streams). Its only readers are `/api/stream` and `/api/resolve`, and **no client
  code calls either of them** any more. (`/api/seed`, the legacy screenscape demo seeder,
  was removed in the cleanup — it called a `/api/zinkmovies/details` route that no longer exists.) Confirm your own tooling does not either, then
  `--drop media`.
* **Deleting channels settles its own books.** Any run that removes channels recomputes the
  `livesources` count in the same pass, so the next audit does not ask for a repair.
* **Idempotent.** Running it twice removes nothing the second time.
* The counter rule is the one `syncSource()` applies after every sync, written without Mongoose
  so this file keeps loading in plain Node.
