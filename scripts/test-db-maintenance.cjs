/*
 * The database audit's idea of "a collection the app uses".
 *
 * A maintenance tool may only ever describe a table it does not know as droppable. This suite
 * pins the one bug that made it dangerous: every Mongoose model in `models/` was missing from
 * the audit's list, so `db:clean -- --drop lyricsoverrides` was offered as "the app never reads
 * it" — the owner's saved lyrics, the lyrics cache and the audit trail, all labelled disposable.
 *
 * Run: node scripts/test-db-maintenance.cjs
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { CORE_COLLECTIONS, LEGACY_COLLECTIONS } = require('../lib/dbMaintenance.cjs');

/** Mongoose lowercases and pluralises a model name: `LyricsOverride` → `lyricsoverrides`.
 *  `Media` is the exception in this app — its model declares `collection: 'media'` explicitly
 *  (the v10 catalogue's original name), which is why the tool calls it legacy rather than core. */
const collectionOf = (model) => (model === 'Media' ? 'media' : `${model.toLowerCase()}s`);
const EXPLICIT = { Media: 'media' };

const modelsDir = path.join(__dirname, '..', 'models');
const models = fs.readdirSync(modelsDir).filter((file) => file.endsWith('.js')).map((file) => path.basename(file, '.js'));

assert.ok(models.length >= 10, `expected the app's models to be discovered, found ${models.length}`);
const known = new Set([...CORE_COLLECTIONS, ...Object.keys(LEGACY_COLLECTIONS)]);

for (const model of models) {
  const collection = collectionOf(model);
  if (EXPLICIT[model]) { assert.ok(collection === 'media', 'the explicit collection name is honoured'); continue; }
  assert.ok(
    CORE_COLLECTIONS.includes(collection),
    `models/${model}.js writes “${collection}”, which the audit must know about — otherwise db:clean offers to drop it as unknown`,
  );
  assert.ok(known.has(collection), `${collection} must be known to the audit`);
}

// The two that were actually mislabelled, named explicitly so the fix cannot be "cleaned up" away.
for (const collection of ['lyricsoverrides', 'lyricscaches', 'adminactions', 'vaultoverrides']) {
  assert.ok(CORE_COLLECTIONS.includes(collection), `${collection} is written by the app and must never read as unknown`);
  assert.ok(!Object.keys(LEGACY_COLLECTIONS).includes(collection), `${collection} is live, not legacy`);
}

// `media` is the one genuinely legacy table, and it must not also claim to be unknown.
assert.ok(Object.keys(LEGACY_COLLECTIONS).includes('media'), 'media stays declared as legacy');
assert.ok(!CORE_COLLECTIONS.includes('media'), 'media is legacy, not core');

// A collection that is not in either list is still reported as unknown — the tool's purpose survives.
assert.ok(!known.has('some_table_nobody_created'), 'a genuinely unknown collection is still unknown');

console.log(`PASS database audit: ${models.length} models all map to a known collection (lyricsoverrides, lyricscaches and adminactions included), media stays legacy-only, and a genuinely unknown table is still reported as such — all passed.`);
