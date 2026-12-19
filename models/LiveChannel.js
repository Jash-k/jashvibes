import mongoose from 'mongoose';
import { bumpLiveCatalog } from '@/lib/catalogVersion';
import { LIVE_CATEGORY_IDS } from '@/lib/live/categories';

/**
 * One playable stream. Rows are created by a source sync (or by hand in the
 * admin) and are keyed by `channelId`, a hash of source + canonical URL, so a
 * re-sync updates the same row even when the feed renamed the channel or
 * rolled its CDN token.
 *
 * `edited` remembers which fields the admin overrode; a sync never overwrites
 * those. Nothing here records whether a stream is "healthy" — a channel is
 * shown until the admin hides or deletes it.
 */
const LiveChannelSchema = new mongoose.Schema({
  channelId: { type: String, required: true, unique: true, index: true },
  sourceId: { type: String, required: true, index: true },
  name: { type: String, required: true },
  altName: { type: String, default: '' },
  groupKey: { type: String, default: '', index: true },
  logo: { type: String, default: '' },
  category: { type: String, enum: LIVE_CATEGORY_IDS, default: 'other', index: true },
  tamil: { type: Boolean, default: false, index: true },
  // What the feed itself called things; kept for the admin and for re-classification.
  group: { type: String, default: '' },
  language: { type: String, default: '' },
  region: { type: String, default: '' },
  tvgId: { type: String, default: '' },
  // Playback material.
  url: { type: String, required: true },
  format: { type: String, default: 'other' },
  cookie: { type: String, default: '' },
  keys: { type: [String], default: [] },
  licenseUrl: { type: String, default: '' },
  licenseType: { type: String, default: '' },
  userAgent: { type: String, default: '' },
  referer: { type: String, default: '' },
  headers: { type: Object, default: {} },
  forceProxy: { type: Boolean, default: false },
  // Owner controls.
  hidden: { type: Boolean, default: false, index: true },
  hero: { type: Boolean, default: false },
  edited: {
    name: { type: Boolean, default: false },
    logo: { type: Boolean, default: false },
    category: { type: Boolean, default: false },
    tamil: { type: Boolean, default: false },
  },
  lastSeenAt: { type: Date, default: null },
}, { timestamps: true });

LiveChannelSchema.index({ sourceId: 1, hidden: 1 });

const INVALIDATING_HOOKS = [
  'save', 'insertMany', 'updateOne', 'updateMany', 'findOneAndUpdate',
  'deleteOne', 'deleteMany', 'findOneAndDelete', 'findOneAndReplace', 'bulkWrite',
];
for (const hook of INVALIDATING_HOOKS) {
  LiveChannelSchema.post(hook, bumpLiveCatalog);
}

export default mongoose.models.LiveChannel || mongoose.model('LiveChannel', LiveChannelSchema);
