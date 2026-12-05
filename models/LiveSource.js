import mongoose from 'mongoose';
import { bumpLiveCatalog } from '@/lib/catalogVersion';

/**
 * A Live TV source: one feed URL the admin chose, plus what happened the last
 * time it was synced. There is no health, probe or attestation state here on
 * purpose — a source either synced or it did not (lastError).
 *
 *   enabled  the ONE source /live is wired to. Switching is a manual admin
 *            action; nothing falls over to a second feed.
 *   order    the order of the list (lower first).
 *   tamil    ''        detect Tamil channels by name/group/language
 *            'hint'    every channel in this feed is Tamil
 *            'filter'  keep only the Tamil channels of this feed
 *   jio      this feed carries JioTV CDN tokens/keys, so an expired token can
 *            be refreshed from it while it is the active source.
 */
const LiveSourceSchema = new mongoose.Schema({
  sourceId: { type: String, required: true, unique: true, index: true },
  label: { type: String, required: true },
  type: { type: String, enum: ['m3u', 'json'], default: 'm3u' },
  url: { type: String, required: true },
  enabled: { type: Boolean, default: false, index: true },
  order: { type: Number, default: 100, index: true },
  tamil: { type: String, enum: ['', 'hint', 'filter'], default: '' },
  jio: { type: Boolean, default: false },
  headers: { type: Object, default: {} },
  note: { type: String, default: '' },
  count: { type: Number, default: 0 },
  lastSyncAt: { type: Date, default: null },
  lastError: { type: String, default: '' },
}, { timestamps: true });

// Any write to a source invalidates the cached catalogue (a switch, an edit or
// a delete all change what a viewer sees).
const INVALIDATING_HOOKS = [
  'save', 'insertMany', 'updateOne', 'updateMany', 'findOneAndUpdate',
  'deleteOne', 'deleteMany', 'findOneAndDelete', 'findOneAndReplace', 'bulkWrite',
];
for (const hook of INVALIDATING_HOOKS) {
  LiveSourceSchema.post(hook, bumpLiveCatalog);
}

export default mongoose.models.LiveSource || mongoose.model('LiveSource', LiveSourceSchema);
