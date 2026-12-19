import assert from 'node:assert/strict';
import { parseFeed } from '../../lib/live/parse.js';
import { buildLiveDrm } from '../../lib/player/policy/liveTv.js';
import { prepareEntries } from '../../lib/live/sync.js';
const input = `#EXTM3U
#EXTINF:-1,Example
#KODIPROP:inputstream.adaptive.license_type=clearkey
#KODIPROP:inputstream.adaptive.license_key=https://license.example/key
https://jiotvpllive.cdn.jio.com/example.mpd
`;
const [row] = parseFeed(input);
assert.equal(row.licenseType, 'clearkey');
assert.equal(row.licenseUrl, 'https://license.example/key');
assert.deepEqual(buildLiveDrm(row).servers, { 'org.w3.clearkey': 'https://license.example/key' });
assert.equal(prepareEntries([row], {jio: true}).length, 1);
const [other] = parseFeed(JSON.stringify([{name: 'Example', url: 'https://example.com/a.mpd', license_url: 'https://license.example/key', license_type: 'widevine'}]));
assert.equal(other.licenseType, 'widevine');
assert.deepEqual(buildLiveDrm(other).servers, { 'com.widevine.alpha': 'https://license.example/key' });
console.log('Licence type survives M3U/JSON import and chooses the correct DRM system.');
