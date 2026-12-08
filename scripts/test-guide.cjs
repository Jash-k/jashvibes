'use strict';
const assert = require('node:assert/strict');
(async () => {
  const { normalizeGuide, currentProgramme, channelProgrammes } = await import('../lib/live/guide.js');
  const { parseXmltv, parseXmltvDate } = await import('../lib/live/xmltv.js');
  const mid = Date.parse('2026-01-01T11:00:00Z');
  const items = normalizeGuide({ programmes: [
    { channelId: 'Vijay.in', title: 'Film', start: '2026-01-01T10:00:00Z', end: '2026-01-01T12:00:00Z' },
    { channelId: 'x', title: 'bad timezone', start: '2026-01-01T10:00:00', end: '2026-01-01T12:00:00' },
    { channelId: 'x', title: 'bad range', start: '2026-01-01T12:00:00Z', end: '2026-01-01T10:00:00Z' },
  ] });
  assert.equal(items.length, 1);
  assert.equal(currentProgramme(items, ['vijay.IN'], mid).progress, 50);
  assert.equal(currentProgramme(items, ['vijay.in'], Date.parse('2026-01-01T12:00:00Z')), null);
  assert.equal(currentProgramme(items, ['unknown'], mid), null);
  assert.equal(parseXmltvDate('20260101163000 +0530'), mid);
  assert.equal(parseXmltvDate('20260101060000 -0500'), mid);
  assert.ok(Number.isNaN(parseXmltvDate('20260230000000 +0530')));
  assert.ok(Number.isNaN(parseXmltvDate('20260101110000')));
  const parsed = await parseXmltv('<tv><channel id="jtv419"><display-name>Jaya TV &amp; HD</display-name></channel><programme channel="jtv419" start="20260101160000 +0530" stop="20260101170000 +0530"><title>Film &amp; Music</title></programme></tv>');
  assert.equal(parsed.channels[0].names[0], 'Jaya TV & HD');
  assert.equal(currentProgramme(parsed.programmes, ['jtv419'], mid).title, 'Film & Music');
  assert.equal(currentProgramme(parsed.programmes, [], mid, ['Jaya TV & HD'], parsed.channels).title, 'Film & Music');
  assert.equal(currentProgramme(parsed.programmes, [], mid, ['Jaya TV & HD'], [...parsed.channels, {id:'other',names:['Jaya TV & HD']}]), null, 'ambiguous names must not guess');
  const upcoming = [...parsed.programmes, { channelId: 'jtv419', title: 'Next show', start: mid + 3600000, end: mid + 7200000 }, { channelId: 'other', title: 'Other channel', start: mid, end: mid + 3600000 }];
  assert.deepEqual(channelProgrammes(upcoming, ['JTV419'], mid).map(p => p.title), ['Film & Music', 'Next show']);
  assert.deepEqual(channelProgrammes(upcoming, [], mid, ['Jaya TV & HD'], parsed.channels).map(p => p.title), ['Film & Music', 'Next show']);
  assert.equal(channelProgrammes(upcoming, [], mid, ['Jaya TV & HD'], [...parsed.channels, { id: 'other', names: ['Jaya TV & HD'] }]).length, 0);
  assert.equal(channelProgrammes(upcoming, ['jtv419'], mid + 7200000).length, 0);
  await assert.rejects(() => parseXmltv('<html>bad response</html>'));
  console.log('PASS programme guide: JSON, XMLTV, timezones, expiry, ID and unambiguous name matching');
})().catch(err => { console.error(err); process.exitCode = 1; });
