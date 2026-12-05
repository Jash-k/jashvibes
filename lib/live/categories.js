/**
 * lib/live/categories.js — the fixed Live TV category set, the Tamil detector
 * and the name normaliser used for grouping.
 *
 * Pure module: no database, no fetch, no React. The sync writes `category` and
 * `tamil` onto every channel it stores; the catalogue and the admin screens
 * read the same list, so a tab can never show a category that does not exist.
 */

export const LIVE_CATEGORIES = Object.freeze([
  { id: 'gec', name: 'GEC', ta: 'பொழுதுபோக்கு', icon: '📺' },
  { id: 'news', name: 'News', ta: 'செய்திகள்', icon: '📰' },
  { id: 'movies', name: 'Movies', ta: 'திரைப்படம்', icon: '🎬' },
  { id: 'music', name: 'Music', ta: 'இசை', icon: '🎵' },
  { id: 'devotional', name: 'Devotional', ta: 'பக்தி', icon: '🪔' },
  { id: 'kids', name: 'Kids', ta: 'குழந்தைகள்', icon: '🧸' },
  { id: 'sports', name: 'Sports', ta: 'விளையாட்டு', icon: '🏏' },
  { id: 'local', name: 'Local', ta: 'உள்ளூர்', icon: '📡' },
  { id: 'other', name: 'Other', ta: 'மற்றவை', icon: '•••' },
]);

export const LIVE_CATEGORY_IDS = Object.freeze(LIVE_CATEGORIES.map((category) => category.id));

const CATEGORY_BY_ID = new Map(LIVE_CATEGORIES.map((category) => [category.id, category]));

export function isLiveCategoryId(value = '') {
  return CATEGORY_BY_ID.has(String(value || '').trim().toLowerCase());
}

export function liveCategory(value = '') {
  return CATEGORY_BY_ID.get(String(value || '').trim().toLowerCase()) || CATEGORY_BY_ID.get('other');
}

/* ------------------------------------------------------------------ names */

const QUALITY_WORDS = /\b(hd|sd|fhd|uhd|4k|hevc|h265|1080p|720p|576p|480p|360p|240p|hq|lq|low|high|backup|alt|mirror|raw)\b/g;

/** Spellings that mean the same channel. Keep this list tiny and obvious. */
const NAME_ALIASES = new Map([
  ['vijay', 'star vijay'],
  ['vijay tv', 'star vijay'],
  ['star vijay tv', 'star vijay'],
  ['sun tv tamil', 'sun tv'],
  ['zee tamil tv', 'zee tamil'],
  ['colors tamil tv', 'colors tamil'],
]);

/**
 * The grouping key for a channel name. Quality suffixes, bracketed notes and
 * punctuation are dropped so "Sun TV", "Sun TV HD" and "Sun TV (720p)" are one
 * channel with several stream variants. Tamil-script names keep their script.
 */
export function normalizeChannelName(rawName = '') {
  const key = String(rawName || '')
    .normalize('NFKD')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(QUALITY_WORDS, ' ')
    .replace(/[^a-z0-9\u0B80-\u0BFF]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return NAME_ALIASES.get(key) || key;
}

/* -------------------------------------------------------------- Tamil test */

const TAMIL_SCRIPT = /[\u0B80-\u0BFF]/;

const TAMIL_PLACES = [
  'chennai', 'madurai', 'coimbatore', 'trichy', 'tiruchirappalli', 'salem', 'erode', 'tirunelveli', 'thanjavur', 'tiruppur',
  'vellore', 'pondicherry', 'puducherry', 'nagercoil', 'thoothukudi', 'dindigul', 'karur', 'namakkal', 'hosur', 'kanchipuram',
  'chidambaram', 'mayiladuthurai', 'nagapattinam', 'ramanathapuram', 'ramnad', 'sivakasi', 'virudhunagar', 'theni',
  'thiruvannamalai', 'viluppuram', 'cuddalore', 'ariyalur', 'perambalur', 'kovilpatti', 'rajapalayam', 'ambur', 'vaniyambadi',
  'neyveli', 'panruti', 'thindivanam', 'gingee', 'polur', 'arakkonam', 'tiruvallur', 'katpadi', 'ranipet', 'walajapet',
  'sholinghur', 'chengalpattu', 'tambaram', 'avadi', 'poonamallee', 'velachery', 'adyar', 'anna nagar', 'ambattur',
  'madhavaram', 'perambur', 'royapuram', 'saidapet', 'guindy', 'pattukkottai', 'kumbakonam', 'pollachi', 'udumalpet',
  'palakkad', 'jaffna', 'colombo', 'mannar', 'batticaloa', 'trincomalee',
];

const TAMIL_CHANNEL_WORDS = [
  'tamil', 'sun tv', 'sun news', 'sun music', 'sun life', 'sun neo', 'star vijay', 'vijay super', 'vijay takkar',
  'vijay music', 'vijay news', 'zee tamil', 'colors tamil', 'kalaignar', 'polimer', 'thanthi', 'news7', 'news 7',
  'puthiya thalaimurai', 'puthuyugam', 'puthu yugam', 'isaiaruvi', 'ss music', 'j movies', 'jaya tv', 'jaya plus',
  'jaya max', 'jaya news', 'raj tv', 'raj news', 'raj musix', 'raj digital', 'raj parivaar', 'adithya', 'ktv', 'chutti',
  'tharun', 'roja', 'vaigai', 'makkal', 'mahimai', 'madha', 'shalom', 'hosanna', 'angel tv', 'lotus tv', 'nambikkai',
  'tamilan', 'win tv', 'cauvery', 'sathiyam', 'vendhar', 'moon tv', 'paris tv', 'kumudam', 'tulir', 'sirius', 'sakthi',
  'vasanth', 'tamil naaptol', 'naaptol tamil', 'dd tamil', 'podhigai', 'sahana', 'sana tv', 'sana plus', 'ntc tv',
  'thirumalai', 'namasthe', 'kudanthai', 'ondru', 'ulaga', 'thagaval', 'tholaippu', 'manithan', 'thirai', 'velicham',
  'gtv', 'bhakthi', 'abp nandini', 'arasan', 'chithiram', 'sivan', 'murugan', 'amman', 'ayappan', 'kovil', 'sony vizha',
  'star sports 1 tamil', 'star sports 2 tamil', 'sports tamil', 'chennai', 'madurai', 'coimbatore', 'trichy', 'salem',
  'erode', 'tirunelveli', 'thanjavur', 'tiruppur', 'vellore', 'pondicherry', 'puducherry', 'nagercoil', 'thoothukudi',
  'dindigul', 'karur', 'namakkal', 'hosur', 'kanchipuram', 'chidambaram', 'mayiladuthurai', 'nagapattinam',
  'ramanathapuram', 'sivakasi', 'virudhunagar', 'theni', 'thiruvannamalai', 'viluppuram', 'cuddalore', 'ariyalur',
  'perambalur', 'kovilpatti', 'rajapalayam', 'ambur', 'vaniyambadi', 'neyveli', 'panruti', 'thindivanam', 'gingee',
  'polur', 'arakkonam', 'tiruvallur', 'katpadi', 'ranipet', 'walajapet', 'sholinghur', 'chengalpattu', 'tambaram',
  'avadi', 'poonamallee', 'velachery', 'adyar', 'anna nagar', 'ambattur', 'madhavaram', 'perambur', 'royapuram',
  'saidapet', 'guindy', 'pattukkottai', 'kumbakonam', 'pollachi', 'udumalpet', 'jaffna', 'colombo',
];

const escapeRx = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TAMIL_NAME_RX = new RegExp(`\\b(?:${TAMIL_CHANNEL_WORDS.map(escapeRx).join('|')})\\b`, 'i');
// A feed that states its language is believed: "Raj News Malayalam" and
// "KTV Bangla" share a word with Tamil channels but are not Tamil.
const OTHER_LANGUAGE_RX = /^(hindi|malayalam|telugu|kannada|bengali|bangla|marathi|gujarati|punjabi|urdu|oriya|odia|assamese|english|sanskrit|sinhala|nepali|kashmiri|konkani|maithili|sindhi|dogri|manipuri|bodo|santali|arabic|french|german|spanish|russian|chinese|japanese|korean|thai|vietnamese|indonesian|malay|turkish|persian|hebrew|italian|portuguese|dutch|afrikaans)$/i;
const TAMIL_PLACE_RX = new RegExp(`\\b(?:${TAMIL_PLACES.map(escapeRx).join('|')})\\b`, 'i');

/**
 * Is this channel Tamil? The feed's own `language` field wins; otherwise the
 * group, the Tamil-script name, the region and a list of well-known Tamil
 * channel names decide. A false positive only moves a channel into the default
 * "Tamil" tab — the "All" tab always shows everything.
 */
export function isTamilChannel({ name = '', altName = '', group = '', language = '', region = '' } = {}) {
  const stated = String(language).trim();
  if (/^ta(m|mil)?$/i.test(stated) || /tamil/i.test(stated)) return true;
  if (OTHER_LANGUAGE_RX.test(stated)) return false;
  if (TAMIL_SCRIPT.test(String(altName)) || TAMIL_SCRIPT.test(String(name))) return true;
  if (/tamil|\u0B80-\u0BFF/.test(String(group))) return true;
  if (TAMIL_PLACE_RX.test(String(region)) || TAMIL_PLACE_RX.test(String(group))) return true;
  return TAMIL_NAME_RX.test(String(name));
}

/* ------------------------------------------------------------- categories */

const CATEGORY_RULES = [
  ['news', /\b(news|news7|news 7|thanthi|polimer|puthiya|thalaimurai|sathiyam|cauvery|thagaval|seithigal|parliament|india today|aaj tak|republic|times now|ndtv|mirror now|wion|cnbc|bbc|cnn|al jazeera|dd news|news18|abp|public news|sudarshan|saam tv|tv9|cvoter|ajay india|good news today)\b/i],
  ['sports', /\b(sports?|cricket|football|kabaddi|ten \d|star sports|sony ten|sony sports|eurosport|fancode|willow|ptv|dd sports|rugby|tennis|hockey|badminton|racing|motorsport)\b/i],
  ['movies', /\b(movies?|cinema|cineplex|films?|thirai|thiraippayanam|goldmines|b4u|shemaroo|andpictures|zee cinema|sony max|star gold|colors cineplex|raj digital|j movies|plex|action movies|thriller|comedy movies)\b/i],
  ['music', /\b(music|musix|songs?|isai|isaiaruvi|ss music|mtv|vh1|9xm|zoom|zing|mastiii|balle|mirchi|radio|fm)\b/i],
  ['kids', /\b(kids?|children|cartoon|nickelodeon|disney|chutti|peppa|baby|junior|toon|sonic|hungama|moonbug|cocomelon|pogo|manga)\b/i],
  ['devotional', /\b(devotional|religious|spiritual|bhakti|bhakthi|aastha|astha|sanskar|sadhna|satsang|disha|ishwar|jinvani|dharma|quran|islam|muslim|christian|christ|bible|jesus|gospel|church|god|grace|hosanna|shalom|madha|angel tv|faith|pray|prayer|mandir|temple|kovil|ashram|swami|sai|krishna|shiva|murugan|amman|ayappan|hanuman|ganesh|durga|kali|lakshmi|saraswati|venkatesh|tirupati|buddha|zen|meditation|yoga|darshan|pravachan|bhajan|kirtan|updesh|manna|zion|bethel|calvary|daystar|tbn|hope tv|blessing|seventh day|adhyatm|atm|svbc|shubh|manav|katyayani|aryaputra|swaraj)\b/i],
  ['local', /\b(local|plc|cable|district|village|taluk)\b/i],
];

const GEC_NAME_RX = /\b(sun tv|star vijay|vijay super|vijay takkar|zee tamil|colors tamil|kalaignar|raj tv|raj parivaar|jaya tv|jaya plus|jaya max|polimer tv|chutti|adithya|ktv|thirumalai|namasthe|kudanthai|ondru|ulaga|manithan|thirai|velicham|gtv|vasanth|sakthi|win tv|moon tv|paris tv|kumudam|tulir|sirius|vendhar|sathiyam|arasan|chithiram|dd tamil|podhigai)\b/i;
const GEC_GROUP_RX = /\b(entertainment|gec|general|tamil|hindi|english|regional|malayalam|telugu|kannada|bengali|marathi|gujarati|punjabi|urdu|oriya|assamese)\b/i;

/**
 * One of the fixed category ids for a feed row. The feed's own group is tried
 * first (it is the broadcaster's own label), then the channel name, then the
 * GEC families, then "other".
 */
export function classifyCategory({ name = '', group = '', language = '' } = {}) {
  const groupText = String(group || '');
  const nameText = String(name || '');
  for (const [id, rx] of CATEGORY_RULES) if (rx.test(groupText)) return id;
  for (const [id, rx] of CATEGORY_RULES) if (rx.test(nameText)) return id;
  if (GEC_NAME_RX.test(nameText)) return 'gec';
  if (/^ta(m|mil)?$|^tamil$/i.test(String(language || '').trim())) return 'gec';
  if (GEC_GROUP_RX.test(groupText)) return 'gec';
  return 'other';
}

/* ---------------------------------------------------------------- ordering */

/** Channels the Tamil view opens with, in this order. */
const FEATURED = [
  'star vijay', 'sun tv', 'zee tamil', 'colors tamil', 'kalaignar tv', 'polimer news', 'thanthi tv', 'sun news',
  'news7 tamil', 'puthiya thalaimurai', 'sun music', 'isaiaruvi', 'ss music', 'j movies', 'raj tv', 'jaya tv',
  'star sports 1 tamil', 'vijay super', 'vijay takkar', 'adithya tv', 'ktv', 'chutti tv',
];
const FEATURED_RANK = new Map(FEATURED.map((key, index) => [key, index]));

export function featuredRank(groupKey = '') {
  // A card id can carry a `manual:` prefix or an `@source` suffix (see
  // catalogue.js); the ranking only cares about the channel name.
  const key = String(groupKey || '').replace(/^manual:/, '').replace(/@[^@]*$/, '');
  const rank = FEATURED_RANK.get(key);
  return rank === undefined ? FEATURED.length : rank;
}
