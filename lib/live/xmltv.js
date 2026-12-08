/** Streaming-style XMLTV parser: no DOM or externally resolved entities. */
import { Parser } from 'htmlparser2';

export function parseXmltvDate(input = '') {
  const match = String(input).trim().match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s*([+-])(\d{2})(\d{2})$/);
  if (!match) return NaN;
  const [, y, mo, d, h, mi, sec, sign, oh, om] = match;
  const values = [y, mo, d, h, mi, sec, oh, om].map(Number);
  const [year, month, day, hour, minute, second, offsetHour, offsetMinute] = values;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59 || offsetHour > 23 || offsetMinute > 59) return NaN;
  const utc = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(utc);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return NaN;
  const offset = (offsetHour * 60 + offsetMinute) * 60000 * (sign === '+' ? 1 : -1);
  return utc - offset;
}

/** Parse only names, IDs, titles and times; yield regularly for large guides. */
export async function parseXmltv(xml) {
  const channels = [], programmes = [];
  let channel = null, programme = null, capture = '', text = '', sawTv = false;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (name === 'tv') sawTv = true;
      else if (name === 'channel' && !programme) channel = { id: String(attrs.id || '').slice(0, 120), names: [] };
      else if (name === 'programme') programme = { channelId: String(attrs.channel || '').slice(0, 120), start: parseXmltvDate(attrs.start), end: parseXmltvDate(attrs.stop), title: '' };
      else if ((name === 'display-name' && channel && !programme) || (name === 'title' && programme && !programme.title)) { capture = name; text = ''; }
    },
    ontext(value) { if (capture && text.length < 500) text += value; },
    onclosetag(name) {
      if (name === capture) {
        const value = text.trim().replace(/\s+/g, ' ').slice(0, 200);
        if (name === 'display-name' && channel && value && channel.names.length < 4) channel.names.push(value);
        else if (name === 'title' && programme) programme.title = value;
        capture = ''; text = '';
      }
      if (name === 'channel' && channel) { if (channel.id && channel.names.length) channels.push(channel); channel = null; }
      if (name === 'programme' && programme) {
        if (programme.channelId && programme.title && Number.isFinite(programme.start) && Number.isFinite(programme.end) && programme.end > programme.start && programmes.length < 100000) programmes.push(programme);
        programme = null;
      }
    },
  }, { xmlMode: true, decodeEntities: true });
  for (let i = 0; i < xml.length; i += 256 * 1024) {
    parser.write(xml.slice(i, i + 256 * 1024));
    if (i + 256 * 1024 < xml.length) await new Promise(resolve => setImmediate(resolve));
  }
  parser.end();
  if (!sawTv) throw new Error('Not an XMLTV guide');
  return { channels, programmes };
}
