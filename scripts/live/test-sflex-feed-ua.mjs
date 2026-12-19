import assert from 'node:assert/strict';
import { feedUserAgent } from '../../lib/live/sync.js';
assert.equal(feedUserAgent('http://sflex.fun/Sflex-Jio/ZioTvPlus.php'), 'Mozilla/5.0');
assert.equal(feedUserAgent('https://SFLEX.FUN/Sflex-Jio/ZioTvPlus.php'), 'Mozilla/5.0');
assert.notEqual(feedUserAgent('https://sflex.fun.example.com/list'), 'Mozilla/5.0');
assert.notEqual(feedUserAgent('not-a-url'), 'Mozilla/5.0');
console.log('SFlex playlist user-agent selection passed.');
