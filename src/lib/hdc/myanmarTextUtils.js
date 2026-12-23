import {
  ExcelHeaderMap,
  LOCALITY_MODIFIER_PAIRS,
  STANDARD_CSV_HEADERS,
} from './data/tpsDictionaries.js';

// ============ MYANMAR TEXT & HEADER UTILITIES ============

export const isZawgyi = (text) => {
  if (!text) return false;
  const str = String(text);

  // 1. Definite Zawgyi code points
  if (/[\u1060-\u1097\u1033\u1034]/.test(str)) return true;

  // 2. ေ at start of string or after boundary/whitespace before consonant
  if (/(?:^|[\s,.\-()\/0-9၀-၉])\u1031[\u1000-\u1021]/.test(str)) return true;

  // 3. ေ after final syllable markers (asat, tone, vowels) followed by consonant
  if (/[\u103A\u1038\u1037\u1036\u102B\u102C\u102D\u102E\u102F\u1030\u1032]\u1031[\u1000-\u1021]/.test(str)) return true;

  // 4. Zawgyi diacritic reversals
  if (/\u103A[\u102F\u1030]/.test(str)) return true;
  if (/[\u102F\u1030]\u103D/.test(str)) return true;
  if (/\u103E\u103D/.test(str)) return true;
  if (/\u1039[^\u1000-\u1021]|\u1039$/.test(str)) return true;

  // 5. \u104E inside word (used as diacritic in Zawgyi)
  if (/[\u1000-\u1021]\u104E/.test(str)) return true;

  return false;
};

export const normalizeMyanmarUnicode = (text) => {
  if (!text) return text;
  let s = String(text);
  s = s.replace(/\u1025\u103A/g, '\u1009\u103A');
  s = s.replace(/\u1025\u1039/g, '\u1009\u1039');
  return s;
};

export const ensureUnicode = (text) => {
  if (!text) return text;
  return normalizeMyanmarUnicode(String(text));
};

export const deepEnsureUnicode = (value) => {
  if (typeof value === 'string') return ensureUnicode(value);
  if (Array.isArray(value)) return value.map(deepEnsureUnicode);
  if (value !== null && typeof value === 'object') {
    const result = {};
    for (const key of Object.keys(value)) {
      result[key] = deepEnsureUnicode(value[key]);
    }
    return result;
  }
  return value;
};

export const normalizeWhitespace = (text) => {
  if (text === null || text === undefined) return '';
  let s = String(text);
  s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');
  s = s.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
  s = s.replace(/\s+/g, ' ');
  return s.trim();
};

export const cleanText = (val) =>
  String(val ?? '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export const normalizeCommaList = (text) => {
  if (!text) return text;
  const parts = String(text)
    .split(/[,၊]/)
    .map((p) => normalizeWhitespace(p))
    .filter((p) => p !== '');
  return parts.join(', ');
};

export const myanmarToArabicDigits = (text) => {
  if (!text) return text;
  return String(text).replace(/[၀-၉]/g, (ch) => String('၀၁၂၃၄၅၆၇၈၉'.indexOf(ch)));
};

export const arabicToMyanmarDigits = (text) => {
  if (text === null || text === undefined || text === '') return text;
  return String(text).replace(/[0-9]/g, (ch) => '၀၁၂၃၄၅၆၇၈၉'[parseInt(ch, 10)]);
};

export const stripLocationSuffix = (seg) =>
  cleanText(seg)
    .replace(/\s+(ရပ်ကွက်|အုပ်စု|ရွာ)$/, '')
    .trim();

export const toMyanmarSkeleton = (text) => {
  if (!text) return '';
  return String(text)
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
    // Strip tone marks: visarga (း), dot-below (့), anusvara (ံ)
    .replace(/[\u1038\u1037\u1036]/g, '')
    // Normalize vowel length pairs: ါ->ာ, ီ->ိ, ူ->ု
    .replace(/\u102B/g, '\u102C')
    .replace(/\u102E/g, '\u102D')
    .replace(/\u1030/g, '\u102F')
    // Collapse whitespace and remove parentheses/hyphens for skeleton comparison only
    .replace(/[\s()\-–—]/g, '');
};

const hasLocalityModifier = (str, mod) => {
  if (mod.length === 1) {
    const esc = mod.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:\\(\\s*${esc}\\s*\\)|(?:^|\\s)${esc}(?=\\s|$)|${esc}$)`).test(str);
  }
  return str.includes(mod);
};

const stripLocalityModifier = (str, mod) => {
  const esc = mod.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (mod.length === 1) {
    return str
      .replace(new RegExp(`(?:\\(\\s*${esc}\\s*\\)|(?:^|\\s)${esc}(?=\\s|$)|${esc}$)`, 'g'), '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  return str
    .replace(new RegExp(`(?:\\(\\s*${esc}\\s*\\)|${esc})`, 'g'), '')
    .replace(/\s+/g, ' ')
    .trim();
};

export const isDistinctLegitimatePair = (baseA, baseB) => {
  const a = cleanText(baseA);
  const b = cleanText(baseB);
  if (!a || !b) return false;

  // 1. Differing ward/village numbers (e.g. မိုင်းဘော်(၁) vs မိုင်းဘော်(၂), ပန်လုံ ၁ vs ပန်လုံ ၂)
  const digitsA = (myanmarToArabicDigits(a).match(/\d+/g) || []).join(',');
  const digitsB = (myanmarToArabicDigits(b).match(/\d+/g) || []).join(',');
  if ((digitsA || digitsB) && digitsA !== digitsB) {
    return true;
  }

  // 2. Standard Myanmar locality modifier pairs (e.g. ဟောင်း/သစ်, အထက်/အောက်, ကြီး/လေး)
  for (const [mod1, mod2] of LOCALITY_MODIFIER_PAIRS) {
    const aHas1 = hasLocalityModifier(a, mod1);
    const aHas2 = hasLocalityModifier(a, mod2);
    const bHas1 = hasLocalityModifier(b, mod1);
    const bHas2 = hasLocalityModifier(b, mod2);

    if ((aHas1 && !aHas2 && bHas2 && !bHas1) || (aHas2 && !aHas1 && bHas1 && !bHas2)) {
      const coreA = toMyanmarSkeleton(stripLocalityModifier(a, aHas1 ? mod1 : mod2));
      const coreB = toMyanmarSkeleton(stripLocalityModifier(b, bHas1 ? mod1 : mod2));
      if (coreA && coreA === coreB) {
        return true;
      }
    }
  }

  return false;
};

const MYANMAR_SYLLABLE_PAT =
  /[\u1000-\u1021\u1023-\u1027\u1029\u102A\u103F\u1040-\u1049\u104E](\u1039[\u1000-\u1021]|[\u103B-\u103E\u105A-\u105D])*\u103A?[\u1037\u1038]?/g;

export const segmentSyllables = (text) => {
  if (!text) return [];
  return text.match(MYANMAR_SYLLABLE_PAT) || [];
};

export const getLevenshteinDistance = (a, b) => {
  const tmp = [];
  for (let i = 0; i <= a.length; i++) tmp[i] = [i];
  for (let j = 0; j <= b.length; j++) tmp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      tmp[i][j] = Math.min(
        tmp[i - 1][j] + 1,
        tmp[i][j - 1] + 1,
        tmp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
  }
  return tmp[a.length][b.length];
};

export const getNearestDictMatch = (word, dict, aliases = {}) => {
  if (!word) return null;
  if (aliases[word]) return aliases[word];

  const wordSyllables = segmentSyllables(word);
  let bestScore = Infinity;
  let bestMatch = null;

  for (const entry of dict) {
    const dist = getLevenshteinDistance(word, entry);
    const maxLen = Math.max(word.length, entry.length);
    const entrySyllables = segmentSyllables(entry);
    const sameFirstSyllable =
      wordSyllables.length > 0 &&
      entrySyllables.length > 0 &&
      wordSyllables[0] === entrySyllables[0];
    const isPrefix = entry.startsWith(word) || word.startsWith(entry);

    const effectiveScore = dist - (isPrefix ? 2 : 0) - (sameFirstSyllable ? 1.5 : 0);
    const isReasonableMatch =
      isPrefix ||
      sameFirstSyllable ||
      dist <= Math.max(2, Math.floor(maxLen * 0.55));

    if (isReasonableMatch && effectiveScore < bestScore) {
      bestScore = effectiveScore;
      bestMatch = entry;
    }
  }

  return bestMatch;
};

export const getSpellingSuggestion = (word, dict) => {
  if (!word || !dict) return null;
  let minDistance = 999;
  let closestMatch = null;
  for (const entry of dict) {
    const dist = getLevenshteinDistance(word, entry);
    if (dist > 0 && dist <= 2 && dist < minDistance) {
      minDistance = dist;
      closestMatch = entry;
    }
  }
  return closestMatch;
};

export const normalizeHeaderText = (h) =>
  String(h ?? '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[\u2018\u2019\u02BC`]/g, "'")
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();

const NORMALIZED_HEADER_MAP = Object.fromEntries(
  Object.entries(ExcelHeaderMap).map(([k, v]) => [normalizeHeaderText(k), v])
);

export const resolveHeaderKey = (h) => NORMALIZED_HEADER_MAP[normalizeHeaderText(h)] || null;

export const KEY_TO_CANONICAL_HEADER = {};
for (const header of STANDARD_CSV_HEADERS) {
  const key = resolveHeaderKey(header);
  if (key && !KEY_TO_CANONICAL_HEADER[key]) {
    KEY_TO_CANONICAL_HEADER[key] = header;
  }
}
