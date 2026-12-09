# Repository cleanup and performance audit

Base reviewed: `0abf48bf8c224ec5e067eba0b170a1bb5be81b01`.

## Important security finding — not fixed by this cleanup

`npm audit --omit=dev` reported two critical entries in the dependency chain: direct `mongoose` 8.24.12 and its transitive `mongodb` 6.20.0. The advisories are [GHSA-qmhq-mh7j-xr7c](https://github.com/advisories/GHSA-qmhq-mh7j-xr7c) (critical) and [GHSA-77w5-j825-v4qm](https://github.com/advisories/GHSA-77w5-j825-v4qm) (high). An audit finding is not proof of exploitation; exposure depends on the app's configuration and threat model. Audit suggested a major Mongoose upgrade (9.13.3 at audit time). Plan a separate urgent dependency upgrade, check the latest fixed version and Node compatibility, test all DB models, migrations, sessions, admin and connection failure behaviour, and rerun the audit. This patch deliberately does not silently make a potentially breaking database upgrade.

## What the patch removes

- The unreferenced `BootSplash`, `LoadVeil`, `RingLogo`, `useLoadVeil`, `bootPhase` and `loadProgress` modules and their obsolete CSS. The public shell no longer renders these after the previous logo-removal change.
- The leftover progress-store calls and timers in section links and pages, which had no mounted observer after that change. Link-level pending feedback and route skeletons remain.
- Tests that exclusively enforced the retired ring implementation, while retaining tests for the shell, prefetching, cache use and skeletons.

## Performance fixes included

- Vault facet counts now use a single pass per eligible dimension rather than scanning all eligible titles once for every possible facet value. Counts are skipped altogether while the filter menu is closed. Search, category selection, quality multiselect and facet definitions remain unchanged. The new fixture compares counts with the previous algorithm on 5,000 records.
- Speculative section data requests retain the two-request concurrency cap, but now abort after 15 seconds and discard expired queued requests rather than running obsolete work. Explicit navigation can still claim an in-flight response.

These are code-path improvements, not measured end-to-end speed guarantees. Test on a representative low-powered TV and mobile connection before claiming a specific speedup.

## Other findings and recommendations

1. **Release manifest drift:** `npm run manifest:check` already fails on a pristine base (44 differences). Refresh the manifest as a separate release-management task after verifying what it describes. Its generator currently writes build/health as passed; don't regenerate it blindly before those checks are actually complete.
2. **Hosting cold starts:** `render.yaml` declares `plan: free` and a 384 MB Node limit, but the actual deployed dashboard may differ. Check Render metrics, sleep settings, memory and upstream timings before choosing a paid always-on plan or changing resources. Code changes cannot guarantee removal of hosting or third-party delays.
3. **Live guide:** the guide cache is process-local. After a restart it must be fetched again; a shared bounded cache or scheduled ingest could help, subject to Render/storage design. Test freshness and failure handling before changing it.
4. **Image and CSS weight:** `public/tamil-serials-card.jpg` is about 1.1 MB and `public/anime-card.jpg` about 465 KB. Both are referenced by Extras; optimize and test quality rather than delete them. `app/globals.css` is roughly 155 KB uncompressed in this tree; profile actual transferred CSS and consider scoping further only after measuring.
5. **Vault snapshot:** `data/vault-snapshot.json` is about 7.9 MB and is used when `VAULT_USE_BUNDLED_SNAPSHOT=true`; it is not safe to delete without changing that supported fallback.
6. **TV focus and playback:** verify remote arrows, focus order, route changes, playback and screen-reader behaviour on actual devices. Static inspection and a production build cannot prove these interactions work.
7. **Audit limitations:** static imports, route conventions, tests and asset references were reviewed, but dynamically referenced resources, public URLs, deployment settings and external consumers can escape static searches. Historical docs, reports, data, public assets and dependencies were retained when their safety could not be established.
