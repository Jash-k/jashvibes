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
    const bigMoov = box('moov', box('free', Buffer.alloc(600 * 1024)), ac3.subarray(8));
    const largeFile = Buffer.concat([box('ftyp', Buffer.from('isom0000')), bigMoov]);
    const ranges = [];
    global.fetch = async (_url, init) => {
      const wanted = String(init.headers.Range); ranges.push(wanted);
      const m = /^bytes=(\d*)-(\d+)$/.exec(wanted);
      const start = m[1] ? Number(m[1]) : Math.max(0, largeFile.length - Number(m[2]));
      const end = m[1] ? Math.min(largeFile.length - 1, Number(m[2])) : largeFile.length - 1;
      return new Response(largeFile.subarray(start, end + 1), { status: 206, headers: {'content-range': `bytes ${start}-${end}/${largeFile.length}`} });
    };
    assert.deepEqual(await probeMp4Audio('https://example.test/large-moov.mp4'), ['DD 5.1']);
    assert.equal(ranges.length, 2, 'large fast-start moov gets a bounded second range');
    global.fetch = async () => new Response(ac3, {status: 206,headers:{'content-range':`bytes 10-${ac3.length+9}/${ac3.length+10}`}});
    assert.deepEqual(await probeMp4Audio('https://example.test/wrong-range.mp4'), [], 'host must return the range requested');
  } finally { global.fetch = original; }
  console.log('PASS MP4 audio metadata: AC-3, E-AC-3, AAC, malformed files and hosts ignoring range');
})().catch(e => { console.error(e); process.exitCode = 1; });
