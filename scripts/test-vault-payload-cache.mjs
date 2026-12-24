import assert from 'node:assert/strict';
import { createVaultPayloadCache } from '../lib/vaultPayloadCache.js';
let base = [{ id: 'a' }], overrides = [], reads = 0, builds = 0, fail = false, newBase = false;
const load = createVaultPayloadCache({
  loadBase: async ({ force }) => { if (force || newBase) { base = [...base]; newBase = false; } return base; },
  readOverrides: async () => { reads++; if (fail) throw new Error('DB failed'); return overrides; },
  fingerprint: JSON.stringify,
  build: (raw, edits, version) => { builds++; return { raw, edits, version }; },
});
const a = await load(), b = await load();
assert.equal(a, b); assert.equal(builds, 1); assert.equal(reads, 2, 'overrides are checked on every request');
overrides = [{ id: 'a', hidden: true }];
const hidden = await load(); assert.notEqual(hidden, a); assert.equal(hidden.edits[0].hidden, true);
overrides = [{ id: 'a', hidden: false, patch: { title: 'edited' } }];
assert.equal((await load()).edits[0].patch.title, 'edited', 'equal-count edits invalidate');
fail = true; await assert.rejects(load(), /DB failed/, 'never return a cached payload on DB failure'); fail = false;
const prior = await load(); newBase = true; assert.notEqual(await load(), prior, 'new upstream rows invalidate');
const beforeForce = builds; await load({ force: true }); assert.equal(builds, beforeForce + 1, 'force rebuilds');
console.log('Vault payload cache: reuse, fresh overrides, failures, upstream refresh and force passed.');
