/**
 * Which language a set of lyric lines is actually in, and how far that is from
 * what the person asked to read.
 *
 * The old pipeline had no language rule at all: whichever record scored highest
 * won, and LRCLIB files the same Tamil song as Tamil script, as romanised Tamil
 * ("Vaaththi coming oththae") and as English translations. So the stage would
 * sometimes show Tamil, sometimes Tanglish, sometimes a translation — all three
 * labelled the same way, which is exactly the "messy" complaint.
 *
 * This module is the one judge. It is pure and takes only text, so the route,
 * the tests and the panel all agree on what a record is.
 *
 * The order the owner asked for:
 *   tamil     Tamil script            வாத்தி கமிங்
 *   thanglish romanised Tamil         Vaaththi coming oththae
 *   other     anything else           English, Hindi, Telugu…
 *
 * English is a *fallback*: a Tamil-script record, or a romanised one, always
 * outranks an English translation of the same song. Nothing is ever translated
 * silently — `detectScript` only reads what a provider returned.
 */

/** Tamil Unicode block. */
const TAMIL_RANGE = /[\u0B80-\u0BFF]/gu;
/** Devanagari, Telugu, Kannada, Malayalam, Bengali, Gujarati, Gurmukhi, Oriya, Sinhala. */
const OTHER_INDIC = /[\u0900-\u097F\u0C00-\u0C7F\u0C80-\u0CFF\u0D00-\u0D7F\u0980-\u09FF\u0A80-\u0AFF\u0A00-\u0A7F\u0B00-\u0B7F\u0D80-\u0DFF]/gu;
const LATIN = /[A-Za-z]/g;

/**
 * Romanised-Tamil markers. These are not English words that happen to appear in
 * a Tamil song — they are the spellings a Tamil transliteration uses and an
 * English translation does not ("th", "zh", "ae", "aa" digraphs and the common
 * particles that survive transliteration).
 */
const THANGLISH_MARKERS = [
  'thaa', 'tha ', 'thu', 'dha', 'zh', 'ae', 'aa ', 'ee ', 'oo ', 'um ', 'um,', 'illa', 'illai', 'enna',
  'unna', 'nena', 'sollu', 'vaa', 'poo', 'kadhal', 'kaadhal', 'pani', 'nenju', 'manam', 'uyir', 'sirip',
  'azhag', 'thangam', 'ponnu', 'paiyan', 'solli', 'vandha', 'pothum', 'adhu', 'idhu', 'enakku', 'unakku',
  'yaaru', 'naan', 'nee ', 'nee,', 'avan', 'aval', 'venum', 'vendum', 'theva', 'mudhal', 'kannu', 'machan',
  'podhum', 'seri ', 'romba', 'konjam', 'ippo', 'appo', 'epdi', 'apdi', 'ellam', 'onnum', 'sari ',
];

const stripDecorations = (text = '') => String(text || '')
  .replace(/^\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]\s*/gm, '')
  .replace(/<[^>]+>/g, ' ')
  .trim();

const countMatches = (text, regex) => (text.match(regex) || []).length;

/**
 * The script a block of lyric text is in.
 *
 * `tamil`     at least 25% of the letters are Tamil script
 * `thanglish` Latin letters, and the romanised-Tamil markers are present
 * `other-indic` a non-Tamil Indic script dominates
 * `latin`     Latin letters with no Tamil markers — English, or another Latin
 *             language; indistinguishable here and treated the same
 * `none`      nothing readable (instrumental, credits-only)
 *
 * The 25% floor is deliberate: a Tamil line with an English hook ("Vaathi
 * coming") still reads as Tamil, while an English line quoting one Tamil word
 * does not.
 */
export function detectScript(input = '') {
  const text = stripDecorations(input);
  const letters = countMatches(text, /[A-Za-z\u0B80-\u0BFF\u0900-\u097F\u0C00-\u0C7F\u0C80-\u0CFF\u0D00-\u0D7F\u0980-\u09FF\u0A80-\u0AFF\u0A00-\u0A7F\u0B00-\u0B7F]/g);
  if (!letters) return 'none';
  const tamil = countMatches(text, TAMIL_RANGE);
  if (tamil / letters >= 0.25) return 'tamil';
  const indic = countMatches(text, OTHER_INDIC);
  if (indic / letters >= 0.25) return 'other-indic';
  const latin = countMatches(text, LATIN);
  if (!latin) return 'none';
  const lower = ` ${text.toLowerCase()} `;
  const markers = THANGLISH_MARKERS.filter((marker) => lower.includes(marker)).length;
  // Two independent markers, or one marker in a short line, is the point where a
  // transliteration separates from an English translation. "Naan unna nenachen"
  // has four; "I thought of you" has none.
  if (markers >= 2 || (markers >= 1 && latin < 60)) return 'thanglish';
  return 'latin';
}

/** The script a record claims to be, from its own metadata when a provider sends it. */
export function declaredScript(lang = '') {
  const code = String(lang || '').toLowerCase().trim();
  if (!code) return '';
  if (code === 'ta' || code.startsWith('ta-') || code === 'tamil') return 'tamil';
  if (code === 'ta-en' || code === 'tenglish' || code === 'thanglish' || code === 'tanglish') return 'thanglish';
  return '';
}

export const SCRIPT_LABEL = {
  tamil: 'தமிழ் · Tamil',
  thanglish: 'Tanglish · romanised Tamil',
  latin: 'English',
  'other-indic': 'Other language',
  none: '',
};

/** The order the owner set: Tamil script, then romanised Tamil, then everything else. */
export const SCRIPT_RANK = { tamil: 3, thanglish: 2, 'other-indic': 1, latin: 0, none: -1 };

/** True when a record is worth showing at all — an empty answer is not a language. */
export const hasWords = (input = '') => detectScript(input) !== 'none';

/**
 * How good this record's language is for a Tamil-first listener, 0–30.
 *
 * Timing matters as much as language in the final order, so the language points
 * are sized to be a *tie-breaker between equals*, not to beat a timed record:
 * the caller awards word timing and line timing its own points and language
 * decides between records of the same timing quality. `wanted` is reserved for
 * a per-device script preference; today the rule is fixed.
 */
export function scriptPoints(script, { wanted = 'tamil' } = {}) {
  if (script === wanted) return 30;
  if (wanted === 'tamil' && script === 'thanglish') return 20;
  if (wanted === 'thanglish' && script === 'tamil') return 20;
  if (script === 'latin') return 0;
  if (script === 'other-indic') return -10;
  return -20;
}
