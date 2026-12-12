'use strict';
const assert = require('node:assert/strict');
const box = (type, ...payload) => { const body = Buffer.concat(payload); const head = Buffer.alloc(8); head.writeUInt32BE(body.length + 8); head.write(type, 4, 'ascii'); return Buffer.concat([head, body]); };
const sound = (entry) => box('moov', box('trak', box('mdia', box('hdlr', Buffer.alloc(8), Buffer.from('soun')), box('minf', box('stbl', box('stsd', Buffer.alloc(4), Buffer.from([0,0,0,1]), entry))))));
(async () => {
  const { readMp4Audio, probeMp4Audio } = await import('../lib/moviesda/audioMetadata.js');
  const dac = Buffer.alloc(3); dac.writeUIntBE((7 << 11) | (1 << 10), 0, 3);
  const ac3 = sound(box('ac-3', Buffer.alloc(28), box('dac3', dac)));
  assert.deepEqual(readMp4Audio(ac3), ['DD 5.1']);
  const decBits = '0'.repeat(13) + '000' + '00' + '00000' + '0' + '0' + '000' + '111' + '1' + '000' + '0000' + '0';
  const dec = Buffer.from(decBits.match(/.{8}/g).map(x => parseInt(x,2)));
  assert.deepEqual(readMp4Audio(sound(box('ec-3', Buffer.alloc(28), box('dec3', dec)))), ['DD+ 5.1']);
  // ES descriptor -> DecoderConfig(0x40 MPEG-4 audio) -> AudioSpecificConfig AAC-LC stereo.
  const desc = Buffer.from([3, 22, 0, 1, 0, 4, 17, 0x40, ...Array(12).fill(0), 5, 2, 0x12, 0x10]);
  const aac = sound(box('mp4a', Buffer.alloc(28), box('esds', Buffer.alloc(4), desc)));
  assert.deepEqual(readMp4Audio(aac), ['AAC 2.0']);
  assert.deepEqual(readMp4Audio(Buffer.from('DD 5.1')), []);
  assert.deepEqual(readMp4Audio(ac3.subarray(0, ac3.length - 3)), []);
  const original = global.fetch;
  try {
    global.fetch = async () => new Response('ignored range', { status: 200 });
    assert.deepEqual(await probeMp4Audio('https://example.test/ignored.mp4'), []);
  } finally { global.fetch = original; }
  console.log('PASS MP4 audio metadata: AC-3, E-AC-3, AAC, malformed files and hosts ignoring range');
})().catch(e => { console.error(e); process.exitCode = 1; });
