/* Best-effort ISO BMFF file metadata. Never infer codecs from file names. */
const LIMIT = 512 * 1024;
const MAX_MOOV = 2 * 1024 * 1024;
const memo = new Map();
const codecNames = { 'ac-3': 'DD', 'ec-3': 'DD+', mp4a: 'AAC', Opus: 'Opus', alac: 'ALAC', 'fLaC': 'FLAC' };

function boxes(buffer, start, end) {
  const result = [];
  for (let pos = start; pos + 8 <= end;) {
    let size = buffer.readUInt32BE(pos), header = 8;
    const type = buffer.toString('latin1', pos + 4, pos + 8);
    if (size === 1) {
      if (pos + 16 > end) break;
      const big = buffer.readBigUInt64BE(pos + 8);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) break;
      size = Number(big); header = 16;
    } else if (size === 0) size = end - pos;
    if (size < header || pos + size > end) break;
    result.push({ type, start: pos + header, end: pos + size });
    pos += size;
  }
  return result;
}
function children(buffer, parent, type) { return boxes(buffer, parent.start, parent.end).filter((b) => b.type === type); }

// Only show channel layout for AC-3 when the codec-specific dac3 box says so.
// Sample-entry channel counts can be placeholders, especially for Dolby streams.
function dolbyChannels(buffer, entry) {
  const nestedStart = entry.start + 28;
  if (nestedStart > entry.end) return '';
  const dac3 = boxes(buffer, nestedStart, entry.end).find((b) => b.type === 'dac3');
  if (!dac3 || dac3.end - dac3.start < 3) return '';
  const n = buffer.readUIntBE(dac3.start, 3);
  const acmod = (n >> 11) & 7, lfe = (n >> 10) & 1;
  const count = [2, 1, 2, 3, 3, 4, 4, 5][acmod];
  return `${count}.${lfe}`;
}

// MPEG-4 AudioSpecificConfig is nested in ES descriptors inside esds.
function aacCodec(buffer, entry) {
  const esds = boxes(buffer, entry.start + 28, entry.end).find((box) => box.type === 'esds');
  if (!esds || esds.start + 4 > esds.end) return '';
  function descriptors(start, end, depth = 0) {
    if (depth > 3) return false;
    for (let p = start; p + 2 <= end;) {
      const tag = buffer[p++]; let length = 0, done = false;
      for (let n = 0; n < 4 && p < end; n++) { const b = buffer[p++]; length = length * 128 + (b & 127); if (!(b & 128)) { done = true; break; } }
      if (!done || p + length > end) return false;
      const finish = p + length;
      if (tag === 3 && length >= 3) {
        const flags = buffer[p + 2]; let nested = p + 3;
        if (flags & 0x80) nested += 2;
        if (flags & 0x40) { if (nested >= finish) return false; nested += 1 + buffer[nested]; }
        if (flags & 0x20) nested += 2;
        if (nested <= finish) { const found = descriptors(nested, finish, depth + 1); if (found) return found; }
      }
      if (tag === 4 && length >= 13 && buffer[p] === 0x40) {
        // objectTypeIndication 0x40 identifies MPEG-4 Audio. Verify that an
        // AudioSpecificConfig exists and names a recognised AAC object type.
        let q = p + 13;
        if (q + 3 <= finish && buffer[q++] === 5) {
          let len = 0, complete = false;
          for (let n = 0; n < 4 && q < finish; n++) { const b = buffer[q++]; len = len * 128 + (b & 127); if (!(b & 128)) { complete = true; break; } }
          if (complete && len >= 2 && q + len <= finish && [1, 2, 3, 4, 5, 6, 17, 23, 29].includes(buffer[q] >> 3)) {
            // Standard sampling-frequency index is 4 bits; 15 adds 24 explicit bits.
            const bits = Array.from(buffer.subarray(q, q + Math.min(len, 8)), (v) => v.toString(2).padStart(8, '0')).join('');
            const offset = bits.slice(5, 9) === '1111' ? 33 : 9;
            const channelConfig = bits.length >= offset + 4 ? parseInt(bits.slice(offset, offset + 4), 2) : 0;
            const layout = { 1: '1.0', 2: '2.0', 3: '3.0', 4: '4.0', 5: '5.0', 6: '5.1', 7: '7.1' }[channelConfig] || '';
            return ['AAC', layout].filter(Boolean).join(' ');
          }
        }
      }
      p = finish;
    }
    return false;
  }
  return descriptors(esds.start + 4, esds.end) || '';
}

function eac3Channels(buffer, entry) {
  const dec3 = boxes(buffer, entry.start + 28, entry.end).find((box) => box.type === 'dec3');
  if (!dec3 || dec3.end - dec3.start < 5) return '';
  const bits = Array.from(buffer.subarray(dec3.start, dec3.end), (v) => v.toString(2).padStart(8, '0')).join('');
  // Multiple independent or dependent substreams can add channels: avoid guessing.
  if (parseInt(bits.slice(13, 16), 2) !== 0 || parseInt(bits.slice(35, 39), 2) !== 0) return '';
  const acmod = parseInt(bits.slice(28, 31), 2), lfe = parseInt(bits.slice(31, 32), 2);
  return `${[2, 1, 2, 3, 3, 4, 4, 5][acmod]}.${lfe}`;
}

export function readMp4Audio(buffer) {
  if (!Buffer.isBuffer(buffer)) return [];
  const root = { start: 0, end: buffer.length };
  const moov = children(buffer, root, 'moov')[0];
  if (!moov) return [];
  const labels = [];
  for (const trak of children(buffer, moov, 'trak')) {
    for (const mdia of children(buffer, trak, 'mdia')) {
      const hdlr = children(buffer, mdia, 'hdlr')[0];
      if (!hdlr || hdlr.start + 12 > hdlr.end || buffer.toString('ascii', hdlr.start + 8, hdlr.start + 12) !== 'soun') continue;
      for (const minf of children(buffer, mdia, 'minf')) for (const stbl of children(buffer, minf, 'stbl')) for (const stsd of children(buffer, stbl, 'stsd')) {
        if (stsd.start + 8 > stsd.end) continue;
        for (const entry of boxes(buffer, stsd.start + 8, stsd.end)) {
          const codec = codecNames[entry.type];
          if (!codec) continue;
          // mp4a is a generic MPEG-4 audio sample entry, not necessarily AAC.
          // Only call it MPEG-4 audio unless a decoder configuration is parsed.
          const name = entry.type === 'mp4a' ? (aacCodec(buffer, entry) || 'MPEG-4 audio') : codec;
          const channels = entry.type === 'ac-3' ? dolbyChannels(buffer, entry) : entry.type === 'ec-3' ? eac3Channels(buffer, entry) : '';
          labels.push([name, channels].filter(Boolean).join(' '));
        }
      }
    }
  }
  return [...new Set(labels)];
}

async function range(url, value, timeout, maxBytes = LIMIT) {
  const response = await fetch(url, { headers: { Range: value, Referer: 'https://movies.downloadpage.xyz/' }, redirect: 'follow', signal: timeout, cache: 'no-store' });
  const contentRange = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') || '');
  const requested = /^bytes=(\d*)-(\d+)$/.exec(value);
  const start = Number(contentRange?.[1]), end = Number(contentRange?.[2]), total = Number(contentRange?.[3]);
  const expectedStart = requested?.[1] ? Number(requested[1]) : Math.max(0, total - Number(requested?.[2]));
  const expectedEnd = requested?.[1] ? Math.min(total - 1, Number(requested[2])) : total - 1;
  if (response.status !== 206 || !contentRange || !requested || !Number.isSafeInteger(total) || total <= 0 || start !== expectedStart || end !== expectedEnd || end < start || end - start + 1 > maxBytes) {
    await response.body?.cancel(); return null;
  }
  const reader = response.body?.getReader(); if (!reader) return null;
  const chunks = []; let length = 0;
  try {
    while (length <= maxBytes) {
      const { done, value: bytes } = await reader.read();
      if (done) break;
      length += bytes.length;
      if (length > maxBytes) return null;
      chunks.push(bytes);
    }
    return length === end - start + 1 ? Buffer.concat(chunks.map((v) => Buffer.from(v))) : null;
  } finally { await reader.cancel().catch(() => {}); }
}

export async function probeMp4Audio(url) {
  const cached = memo.get(url);
  if (cached && Date.now() - cached.at < 20 * 60 * 1000) return cached.audio;
  let audio = [];
  try {
    const signal = AbortSignal.timeout(3500);
    const head = await range(url, `bytes=0-${LIMIT - 1}`, signal);
    if (head) audio = readMp4Audio(head);
    // Fast-start files frequently have a moov larger than the first 512 KiB.
    // Walk real top-level box headers, then request precisely the bounded box;
    // do not search arbitrary compressed payload bytes for a magic string.
    if (head && !audio.length) {
      for (let pos = 0; pos + 8 <= head.length;) {
        let size = head.readUInt32BE(pos), header = 8;
        const type = head.toString('ascii', pos + 4, pos + 8);
        if (size === 1) {
          if (pos + 16 > head.length) break;
          const n = head.readBigUInt64BE(pos + 8);
          if (n > BigInt(MAX_MOOV)) break;
          size = Number(n); header = 16;
        }
        if (size < header) break;
        if (type === 'moov') {
          if (pos + size > head.length && size <= MAX_MOOV) {
            const full = await range(url, `bytes=${pos}-${pos + size - 1}`, signal, MAX_MOOV);
            if (full?.length === size) audio = readMp4Audio(full);
          }
          break;
        }
        if (pos + size > head.length) break;
        pos += size;
      }
    }
    if (!audio.length) {
      const tail = await range(url, `bytes=-${LIMIT}`, signal);
      // A moov box at EOF is accepted only if its declared extent exactly reaches EOF.
      if (tail) for (let pos = 0; pos + 8 <= tail.length; pos++) {
        if (tail.toString('ascii', pos + 4, pos + 8) !== 'moov') continue;
        const size = tail.readUInt32BE(pos);
        if (size >= 8 && pos + size === tail.length) { audio = readMp4Audio(tail.subarray(pos)); break; }
      }
    }
  } catch { /* restricted host, timeout, unavailable range or invalid file */ }
  if (memo.size >= 200) memo.delete(memo.keys().next().value);
  memo.set(url, { at: Date.now(), audio });
  return audio;
}

// Only use URLs already returned by the server-side resolver; never accept a URL
// from a separate client request. Limit concurrent upstream requests per response.
export async function annotateMp4Audio(items) {
  const queue = items.filter((item) => item.health !== 'dead').slice(0, 12);
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
    while (queue.length) { const item = queue.shift(); item.audio = await probeMp4Audio(item.url); }
  }));
  return items;
}

/** Return cached labels immediately; best-effort probes warm future requests. */
export function annotateMp4AudioFast(items, warm = annotateMp4Audio) {
  const result = items.map((item) => {
    const cached = memo.get(item.url);
    return cached && Date.now() - cached.at < 20 * 60 * 1000 ? { ...item, audio: cached.audio } : { ...item };
  });
  // A separate copy prevents late probe results from mutating an active response.
  void Promise.resolve().then(() => warm(result.map((item) => ({ ...item })))).catch(() => {});
  return result;
}
