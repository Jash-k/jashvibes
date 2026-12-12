'use strict';
const assert = require('node:assert/strict');
(async () => {
 const { makeTheatreGraph, theatreSourceAllowed } = await import('../lib/player/theatreGraph.js');
 assert.equal(theatreSourceAllowed({ currentSrc: 'https://cdn.test/file.mp4', crossOrigin: null }), false);
 assert.equal(theatreSourceAllowed({ currentSrc: 'blob:https://example/id', mediaKeys: {} }), false);
 assert.equal(theatreSourceAllowed({ currentSrc: 'blob:https://example/id', mediaKeys: null }), true);
 assert.equal(theatreSourceAllowed({ currentSrc: 'https://cdn.test/file.mp4', crossOrigin: 'anonymous' }), true);
 const create = (max) => {
  const nodes = [], connections = [];
  const node = (kind) => { const n = { kind, gain: {}, delayTime: {}, connect: (to, out, input) => connections.push([kind, to.kind, out, input]) }; nodes.push(n); return n; };
  const destination = node('output'); destination.maxChannelCount = max;
  return { nodes, connections, destination, createChannelSplitter: n => node(`split:${n}`), createChannelMerger: n => node(`merge:${n}`), createGain: () => node('gain'), createDelay: () => node('delay') };
 };
 const limited = create(2); assert.throws(() => makeTheatreGraph(limited, 'surround'), /5.1/);
 const ctx = create(6); makeTheatreGraph(ctx, 'surround');
 assert.equal(ctx.destination.channelCount, 6);
 assert.deepEqual(ctx.connections.filter(c => c[1] === 'merge:6').map(c => c[3]), [0,1,2,2,4,5]);
 assert.equal(ctx.nodes.filter(n => n.kind === 'delay').length, 2);
 const stereo = create(2); makeTheatreGraph(stereo, 'stereo'); assert.ok(stereo.nodes.some(n => n.kind === 'merge:2'));
 assert.throws(() => makeTheatreGraph(create(6), 'bad'), /Unknown/);
 console.log('PASS theatre: source eligibility, channel mapping, stereo and six-channel capability guard');
})().catch(e => { console.error(e); process.exitCode = 1; });
