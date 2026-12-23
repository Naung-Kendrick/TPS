// 100% Offline 3-Layer Myanmar & English Occupation Spell-Check Engine for HDC
// Layer 1: Offline Myanmar Dictionary + Forward Longest-Match Segmentation + English Lexicon
// Layer 2: Real-Word & Format Typo Alias Map
// Layer 3: Intra-File Fuzzy Typo Detector with Strict False-Positive Guards

import {
  CANONICAL_OCCUPATIONS,
  CANONICAL_OCCUPATIONS_LIST,
  MYANMAR_WORD_COMPONENTS,
  MYANMAR_WORD_COMPONENTS_LIST,
  ALLOWED_ENGLISH_OCCUPATIONS_LIST,
  ALLOWED_ENGLISH_OCCUPATIONS_LOWER,
  OCCUPATION_TYPO_ALIASES,
  OCCUPATION_AUTO_NORMALIZE_MAP,
  OCCUPATION_JUNK_VALUES,
} from './data/myanmarOccupationDict.js';

// ============ OCCUPATION NORMALIZATION & INTERNAL HELPERS ============

/**
 * Normalizes character/encoding/visual-order glitches and unambiguous variant spellings
 * on Occupation values at input/import/export time without losing specific job titles.
 */
export const normalizeOccupationText = (val) => {
  if (val === null || val === undefined) return '';
  let s = String(val)
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!s || s === '-' || s === '—') return s;

  // 1. Character / encoding / visual-order fixes:
  // - စျေး / ေစ◌ျး → ဈေး (including visual-order ေစျးေရာင်း → ဈေးရောင်း)
  s = s.replace(/\u1031(?:\u1005[\u103B\u103C\u107E]?|\u1008)\u1038\u1031\u101B\u102C\u1004\u103A\u1038/g, 'ဈေးရောင်း');
  s = s.replace(/\u1031(?:\u1005[\u103B\u103C\u107E]?|\u1008)\u1038/g, 'ဈေး');
  s = s.replace(/\u1005\u103B\u1031\u1038/g, 'ဈေး');

  // - ျပု → ပြု (visual-order medial before ပု when not attached to a preceding bare consonant, e.g. သူနာျပု → သူနာပြု)
  s = s.replace(/(^|[^\u1000-\u1021])[\u103B\u103C\u107E]\u1015\u102F/g, '$1ပြု');

  // - ဥ် → ဉ် (e.g. ယာဥ်မောင်း → ယာဉ်မောင်း)
  s = s.replace(/\u1025\u103A/g, '\u1009\u103A');
  s = s.replace(/\u1025\u1039/g, '\u1009\u1039');

  // - လ္ဘက် → လက်ဖက် (e.g. လ္ဘက် → လက်ဖက်, လ္ဘက်ခြောက်ရောင်းဝယ်ရေး → လက်ဖက်ခြောက်ရောင်းဝယ်ရေး)
  s = s.replace(/\u101C\u1039\u1018\u1000\u103A/g, 'လက်ဖက်');

  // Normalize slash spacing for slash-variants before map lookup (e.g. "ရောင်း / ဝယ်" → "ရောင်း/ဝယ်")
  const slashCompact = s.replace(/\s*\/\s*/g, '/');
  if (Object.prototype.hasOwnProperty.call(OCCUPATION_AUTO_NORMALIZE_MAP, slashCompact)) {
    return OCCUPATION_AUTO_NORMALIZE_MAP[slashCompact];
  }

  // 2. Exact typo / variant canonicalization
  if (Object.prototype.hasOwnProperty.call(OCCUPATION_AUTO_NORMALIZE_MAP, s)) {
    return OCCUPATION_AUTO_NORMALIZE_MAP[s];
  }

  return s;
};

const cleanOccupationText = (val) => normalizeOccupationText(val);

const levenshteinDistance = (a, b) => {
  if (a === b) return 0;
  if (!a) return b.length;
  if (!b) return a.length;

  const m = a.length;
  const n = b.length;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);

  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const chA = a[i - 1];
    for (let j = 1; j <= n; j++) {
      const cost = chA === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
};

const myanmarToArabicDigits = (text) =>
  String(text ?? '').replace(/[၀-၉]/g, (ch) => String('၀၁၂၃၄၅၆၇၈၉'.indexOf(ch)));

/**
 * Strips zero-width/NBSP chars, whitespace, tone marks (း, ့, ံ),
 * and normalizes vowel length pairs (ါ→ာ, ီ→ိ, ူ→ု) for phonetic/visual comparison.
 */
export const toMyanmarOccupationSkeleton = (text) => {
  if (!text) return '';
  return String(text)
    .replace(/[\u200B-\u200D\uFEFF\u00A0\s]/g, '')
    // Strip tone marks: visarga (း), dot-below (့), anusvara (ံ)
    .replace(/[\u1038\u1037\u1036]/g, '')
    // Normalize vowel length pairs: ါ->ာ, ီ->ိ, ူ->ု
    .replace(/\u102B/g, '\u102C')
    .replace(/\u102E/g, '\u102D')
    .replace(/\u1030/g, '\u102F');
};

// Precompute combined Myanmar lexicon and max word length for O(n * maxLen) segmentation
const COMBINED_MYANMAR_LEXICON = new Set([
  ...CANONICAL_OCCUPATIONS_LIST,
  ...MYANMAR_WORD_COMPONENTS_LIST,
]);

let MAX_LEXICON_WORD_LEN = 1;
for (const word of COMBINED_MYANMAR_LEXICON) {
  if (word.length > MAX_LEXICON_WORD_LEN) {
    MAX_LEXICON_WORD_LEN = word.length;
  }
}

// Precompute skeletons for canonical occupations for fast suggestion lookup
const CANONICAL_SKELETON_MAP = new Map();
for (const entry of CANONICAL_OCCUPATIONS_LIST) {
  const skel = toMyanmarOccupationSkeleton(entry);
  if (skel && !CANONICAL_SKELETON_MAP.has(skel)) {
    CANONICAL_SKELETON_MAP.set(skel, entry);
  }
}

// Case-insensitive lookup for English/ASCII aliases (e.g. N.G.O, n..g.o, I.N.G.O.)
const ASCII_ALIAS_MAP_LOWER = new Map();
for (const [k, v] of Object.entries(OCCUPATION_TYPO_ALIASES)) {
  if (/^[A-Za-z0-9.\s-]+$/.test(k)) {
    ASCII_ALIAS_MAP_LOWER.set(k.toLowerCase(), v);
  }
}

const lookupAlias = (text) => {
  if (!text) return null;
  if (Object.prototype.hasOwnProperty.call(OCCUPATION_TYPO_ALIASES, text)) {
    const sugg = OCCUPATION_TYPO_ALIASES[text];
    return sugg !== text ? sugg : null;
  }
  const lower = text.toLowerCase();
  if (ASCII_ALIAS_MAP_LOWER.has(lower)) {
    const sugg = ASCII_ALIAS_MAP_LOWER.get(lower);
    return sugg !== text ? sugg : null;
  }
  return null;
};

/**
 * Checks if a Myanmar token is a dotted abbreviation such as "သ.တ.လ" or "ပ.ည.ရ"
 * where every dot-separated part is 1 Myanmar consonant + optional diacritics.
 */
const isMyanmarDottedAbbreviation = (token) => {
  if (!token || !token.includes('.')) return false;
  const parts = token.split('.').filter((p) => p !== '');
  if (parts.length < 2) return false;
  return parts.every((part) => /^[\u1000-\u102A][\u102B-\u103E]*$/.test(part));
};

/**
 * Splits a Myanmar string into minimal grapheme-like consonant clusters (syllable units)
 * so unknown residual segments are never split mid-diacritic.
 */
const getClusterEnd = (str, startIdx) => {
  let i = startIdx + 1;
  while (i < str.length) {
    const code = str.charCodeAt(i);
    // Keep medials, vowels, asat, virama+stacked consonant, tones attached to cluster
    if ((code >= 0x102b && code <= 0x103e) || code === 0x1039) {
      i++;
      if (code === 0x1039 && i < str.length) i++;
    } else {
      break;
    }
  }
  return i;
};

/**
 * Exact-cover DP check: returns true if the entire Myanmar string can be cleanly
 * partitioned into valid dictionary entries from COMBINED_MYANMAR_LEXICON.
 */
const canFullySegmentMyanmar = (token) => {
  const n = token.length;
  if (n === 0) return true;
  if (COMBINED_MYANMAR_LEXICON.has(token)) return true;

  const dp = new Array(n + 1).fill(false);
  dp[0] = true;

  for (let i = 0; i < n; i++) {
    if (!dp[i]) continue;
    const maxEnd = Math.min(n, i + MAX_LEXICON_WORD_LEN);
    for (let end = i + 1; end <= maxEnd; end++) {
      if (!dp[end] && COMBINED_MYANMAR_LEXICON.has(token.slice(i, end))) {
        dp[end] = true;
      }
    }
  }
  return dp[n];
};

/**
 * Forward Longest-Match Segmentation against CANONICAL_OCCUPATIONS ∪ MYANMAR_WORD_COMPONENTS.
 * Returns { covered: boolean, matchedSegments: string[], unknownSegments: string[] }.
 */
const segmentMyanmarToken = (token) => {
  if (!token) return { covered: true, matchedSegments: [], unknownSegments: [] };
  if (COMBINED_MYANMAR_LEXICON.has(token) || canFullySegmentMyanmar(token)) {
    return { covered: true, matchedSegments: [token], unknownSegments: [] };
  }

  const matchedSegments = [];
  const unknownSegments = [];
  let unknownBuf = '';
  let idx = 0;

  while (idx < token.length) {
    let matchedWord = null;
    const maxLen = Math.min(MAX_LEXICON_WORD_LEN, token.length - idx);

    for (let len = maxLen; len >= 1; len--) {
      const candidate = token.slice(idx, idx + len);
      if (COMBINED_MYANMAR_LEXICON.has(candidate)) {
        matchedWord = candidate;
        break;
      }
    }

    if (matchedWord) {
      if (unknownBuf) {
        unknownSegments.push(unknownBuf);
        unknownBuf = '';
      }
      matchedSegments.push(matchedWord);
      idx += matchedWord.length;
    } else {
      const nextIdx = getClusterEnd(token, idx);
      unknownBuf += token.slice(idx, nextIdx);
      idx = nextIdx;
    }
  }

  if (unknownBuf) {
    unknownSegments.push(unknownBuf);
  }

  return {
    covered: unknownSegments.length === 0,
    matchedSegments,
    unknownSegments,
  };
};

const findClosestCanonicalMyanmar = (text) => {
  if (!text) return null;
  const skel = toMyanmarOccupationSkeleton(text);
  if (skel && CANONICAL_SKELETON_MAP.has(skel)) {
    const match = CANONICAL_SKELETON_MAP.get(skel);
    if (match !== text) return match;
  }

  let best = null;
  let bestDist = 3;
  for (const cand of CANONICAL_OCCUPATIONS_LIST) {
    if (cand === text) continue;
    if (Math.abs(cand.length - text.length) > 2) continue;
    const d = levenshteinDistance(text, cand);
    if (d > 0 && d <= 2 && d < bestDist) {
      bestDist = d;
      best = cand;
    }
  }
  return best;
};

const findClosestEnglishOccupation = (token) => {
  const lower = token.toLowerCase();
  const maxAllowed = lower.length <= 3 ? 1 : 2;
  let best = null;
  let bestDist = maxAllowed + 1;

  for (const cand of ALLOWED_ENGLISH_OCCUPATIONS_LIST) {
    const candLower = cand.toLowerCase();
    if (candLower === lower) return cand;
    if (Math.abs(candLower.length - lower.length) > maxAllowed) continue;
    const d = levenshteinDistance(lower, candLower);
    if (d > 0 && d <= maxAllowed && d < bestDist) {
      bestDist = d;
      best = cand;
    }
  }
  return best;
};

// ============ LAYER 1 & LAYER 2: ROW-LEVEL CHECK ============

/**
 * Checks a single row's occupation against:
 * - Hard Errors: cross-column junk values, pure numbers/punctuation, gender mismatch (ကျောင်းသား/ကျောင်းသူ)
 * - Layer 2 Warnings: known real-world & formatting typo aliases
 * - Layer 1 Warnings: offline Myanmar dictionary + Forward Longest-Match segmentation & English lexicon
 *
 * Returns null if valid, or { severity: 'error' | 'warning', field, issue, suggestion? }.
 */
export const checkOccupationRow = (rawOccupation, rawGender) => {
  const occ = cleanOccupationText(rawOccupation);
  if (!occ || occ === '-' || occ === '—') return null;

  const gender = cleanOccupationText(rawGender);

  // ── Hard Error A: Cross-column paste & non-occupation relationship/status errors ──
  if (OCCUPATION_JUNK_VALUES.has(occ)) {
    return {
      severity: 'error',
      field: 'အလုပ်အကိုင်',
      issue: `အလုပ်အကိုင် အကွက်တွင် "${occ}" သည် အလုပ်အကိုင်မဟုတ်သော တန်ဖိုး (ကျား/မ၊ တော်စပ်ပုံ၊ လူမျိုး၊ ဘာသာ သို့မဟုတ် အခြေအနေဖော်ပြချက်) ဖြစ်နေပါသည် — မှန်ကန်သော အလုပ်အကိုင်ကို ပြန်လည်ဖြည့်သွင်းပါ (Non-occupation value "${occ}" in Occupation)`,
    };
  }

  // ── Hard Error B: Foreign non-Myanmar / non-English scripts (e.g. Thai [\u0E00-\u0E7F]) ──
  if (/[\u0E00-\u0E7F]/.test(occ) || /[^\u1000-\u109F\uAA60-\uAA7F\uA9E0-\uA9FFA-Za-z0-9\s.,\-–—_/\\()&'"+:;!?]/.test(occ)) {
    return {
      severity: 'error',
      field: 'အလုပ်အကိုင်',
      issue: `အလုပ်အကိုင် အကွက်တွင် မြန်မာ သို့မဟုတ် အင်္ဂလိပ်မဟုတ်သော နိုင်ငံခြားစာလုံးများ ("${occ}") ပါဝင်နေပါသည် — မြန်မာယူနီကုဒ် သို့မဟုတ် အင်္ဂလိပ်ဖြင့်သာ ဖြည့်သွင်းပါ (Unsupported foreign script in Occupation)`,
    };
  }

  // ── Hard Error C: Single-character stray input or pure numbers/punctuation ──
  if (Array.from(occ).length === 1) {
    return {
      severity: 'error',
      field: 'အလုပ်အကိုင်',
      issue: `အလုပ်အကိုင် အကွက်တွင် စာလုံးတစ်လုံးတည်း ("${occ}") မထည့်ရပါ — မှန်ကန်သော အလုပ်အကိုင်အမည် အပြည့်အစုံ ဖြည့်သွင်းပါ (Single-character value "${occ}" is not a valid occupation)`,
    };
  }

  if (/^[0-9၀-၉\s.,\-–—_/\\!?@#$%^&*()+=:;'"~`|<>]+$/.test(occ)) {
    return {
      severity: 'error',
      field: 'အလုပ်အကိုင်',
      issue: `အလုပ်အကိုင် အကွက်တွင် ဂဏန်း သို့မဟုတ် သင်္ကေတချည်းသာ ("${occ}") မထည့်ရပါ — မှန်ကန်သော အလုပ်အကိုင်အမည် ဖြည့်သွင်းပါ (Occupation cannot contain only numbers or punctuation)`,
    };
  }

  // ── Hard Error D: Gender vs. Occupation consistency (ကျောင်းသား / ကျောင်းသူ) ──
  if (occ === 'ကျောင်းသား' && gender === 'မ') {
    return {
      severity: 'error',
      field: 'ကျား/မ နှင့် အလုပ်အကိုင်',
      issue: `အလုပ်အကိုင် "ကျောင်းသား" သည် အမျိုးသားဖြစ်ရမည် — ကျား/မ အကွက်တွင် "မ" ဖြစ်နေပါသည် — "ကျောင်းသူ" ဟု ပြင်ဆင်ပါ သို့မဟုတ် ကျား/မ အကွက်ကို စစ်ဆေးပါ (Occupation "ကျောင်းသား" conflicts with gender "မ"; use "ကျောင်းသူ" or check Gender)`,
    };
  }
  if (occ === 'ကျောင်းသူ' && (gender === 'က' || gender === 'ကျား')) {
    return {
      severity: 'error',
      field: 'ကျား/မ နှင့် အလုပ်အကိုင်',
      issue: `အလုပ်အကိုင် "ကျောင်းသူ" သည် အမျိုးသမီးဖြစ်ရမည် — ကျား/မ အကွက်တွင် "${gender}" ဖြစ်နေပါသည် — "ကျောင်းသား" ဟု ပြင်ဆင်ပါ သို့မဟုတ် ကျား/မ အကွက်ကို စစ်ဆေးပါ (Occupation "ကျောင်းသူ" conflicts with gender "${gender}"; use "ကျောင်းသား" or check Gender)`,
    };
  }

  // ── Layer 2: Known Real-Word & Format Typo Aliases (Warning) ──
  const fullAlias = lookupAlias(occ);
  if (fullAlias) {
    return {
      severity: 'warning',
      field: 'အလုပ်အကိုင် စာလုံးပေါင်း',
      suggestion: fullAlias,
      issue: `အလုပ်အကိုင် "${occ}" စာလုံးပေါင်း သို့မဟုတ် ပုံစံ မှားယွင်းနေပုံပေါ်ပါသည် — "${fullAlias}" ကို ဆိုလိုပါသလား? (Did you mean "${fullAlias}"?)`,
    };
  }

  // ── Layer 1: Exact Canonical Dictionary Match ──
  if (CANONICAL_OCCUPATIONS.has(occ)) {
    return null;
  }
  if (ALLOWED_ENGLISH_OCCUPATIONS_LOWER.has(occ.toLowerCase())) {
    return null;
  }

  // Split mixed text into tokens by whitespace, /, (, ), , (preserve hyphenated tokens first for e.g. Self-Employed)
  const roughTokens = occ.split(/[\s/(),]+/).filter(Boolean);
  const tokens = [];
  for (const rt of roughTokens) {
    if (ALLOWED_ENGLISH_OCCUPATIONS_LOWER.has(rt.toLowerCase()) || lookupAlias(rt)) {
      tokens.push(rt);
    } else if (/[-–—]/.test(rt)) {
      for (const sub of rt.split(/[-–—]+/).filter(Boolean)) {
        tokens.push(sub);
      }
    } else {
      tokens.push(rt);
    }
  }

  const unrecognizedParts = [];
  let bestSuggestion = null;

  for (const token of tokens) {
    // Skip pure numeric modifiers inside multi-token occupations (e.g., "Grade 10")
    if (/^[0-9၀-၉.]+$/.test(token)) continue;

    // Check token-level alias (e.g., "N.G.O ဝန်ထမ်း" -> "NGO")
    const tokenAlias = lookupAlias(token);
    if (tokenAlias) {
      unrecognizedParts.push(token);
      if (!bestSuggestion) {
        bestSuggestion = occ.replace(token, tokenAlias);
      }
      continue;
    }

    const hasMyanmar = /[\u1000-\u109F]/.test(token);
    const hasLatin = /[A-Za-z]/.test(token);

    if (hasLatin && !hasMyanmar) {
      const cleanedEng = token.replace(/^\.+|\.+$/g, '');
      if (!cleanedEng) continue;
      if (ALLOWED_ENGLISH_OCCUPATIONS_LOWER.has(cleanedEng.toLowerCase())) {
        continue;
      }
      const engSugg = findClosestEnglishOccupation(cleanedEng);
      unrecognizedParts.push(token);
      if (engSugg && !bestSuggestion) {
        bestSuggestion = occ.replace(token, engSugg);
      }
    } else if (hasMyanmar) {
      if (isMyanmarDottedAbbreviation(token)) {
        continue;
      }
      const strippedMm = token.replace(/\.+$/g, '');
      if (!strippedMm) continue;
      if (CANONICAL_OCCUPATIONS.has(strippedMm) || MYANMAR_WORD_COMPONENTS.has(strippedMm)) {
        continue;
      }

      const segRes = segmentMyanmarToken(strippedMm);
      if (!segRes.covered) {
        unrecognizedParts.push(...segRes.unknownSegments);
        if (!bestSuggestion) {
          const tokenSugg = findClosestCanonicalMyanmar(strippedMm);
          if (tokenSugg) {
            bestSuggestion = tokens.length === 1 ? tokenSugg : occ.replace(strippedMm, tokenSugg);
          }
        }
      }
    }
  }

  if (unrecognizedParts.length === 0) {
    return null;
  }

  // Try whole-string canonical match if token-level didn't find one
  if (!bestSuggestion && /[\u1000-\u109F]/.test(occ)) {
    bestSuggestion = findClosestCanonicalMyanmar(occ);
  }

  const uniqueUnknowns = Array.from(new Set(unrecognizedParts));
  const unknownStr = uniqueUnknowns.map((u) => `"${u}"`).join('၊ ');

  if (bestSuggestion && bestSuggestion !== occ) {
    return {
      severity: 'warning',
      field: 'အလုပ်အကိုင် စာလုံးပေါင်း',
      suggestion: bestSuggestion,
      issue: `အလုပ်အကိုင် "${occ}" တွင် စံအဘိဓာန်၌ မတွေ့ရသော အပိုင်း (${unknownStr}) ပါဝင်နေပါသည် — "${bestSuggestion}" ကို ဆိုလိုပါသလား? (Unrecognized part ${unknownStr}; did you mean "${bestSuggestion}"?)`,
    };
  }

  return {
    severity: 'warning',
    field: 'အလုပ်အကိုင် စာလုံးပေါင်း',
    suggestion: null,
    issue: `အလုပ်အကိုင် "${occ}" တွင် စံအဘိဓာန်၌ မတွေ့ရသော အပိုင်း (${unknownStr}) ပါဝင်နေပါသည် — စာလုံးပေါင်း မှန်ကန်မှု ရှိ/မရှိ ပြန်လည်စစ်ဆေးပါ (Unrecognized occupation segment ${unknownStr}; please verify spelling)`,
  };
};

// ============ LAYER 3: INTRA-FILE FUZZY TYPO DETECTOR ============

const PROTECTED_DISTINCT_OCCUPATION_PAIRS = [
  ['ကျောင်းသား', 'ကျောင်းသူ'],
  ['တောင်သူ', 'တောင်ယာ'],
  ['လယ်ယာ', 'တောင်ယာ'],
  ['ဆရာ', 'ဆရာမ'],
  ['ဈေးရောင်း', 'ဈေးသည်'],
  ['စျေးရောင်း', 'စျေးသည်'],
  ['စက်ပြင်', 'စက်ချုပ်'],
  ['စက်ပြင်', 'စက်မောင်း'],
  ['စက်ချုပ်', 'စက်မောင်း'],
  ['ကုန်သည်', 'ကုန်တင်'],
  ['ကုန်သည်', 'ကုန်တင်/ချ'],
  ['လယ်သမား', 'တောင်သူ'],
  ['လယ်သမား', 'လယ်ယာ'],
  ['မူကြို', 'မှီခို'],
  ['ပန်းရံ', 'ပန်းပု'],
  ['ပန်းတိမ်', 'ပန်းထိုး'],
  ['ပန်းဘဲ', 'ပန်းပု'],
];

const isProtectedDistinctPair = (occA, occB) => {
  const a = cleanOccupationText(occA);
  const b = cleanOccupationText(occB);
  if (!a || !b || a === b) return true;

  // Never flag two distinct exact canonical occupations as typos of each other
  if (CANONICAL_OCCUPATIONS.has(a) && CANONICAL_OCCUPATIONS.has(b)) {
    return true;
  }

  for (const [p1, p2] of PROTECTED_DISTINCT_OCCUPATION_PAIRS) {
    if ((a === p1 && b === p2) || (a === p2 && b === p1)) return true;
  }

  // Guard gendered Myanmar pairs: X vs Xမ, ...သား vs ...သူ
  if (a + 'မ' === b || b + 'မ' === a) return true;
  if (
    (a.endsWith('သား') && b.endsWith('သူ') && a.slice(0, -3) === b.slice(0, -2)) ||
    (b.endsWith('သား') && a.endsWith('သူ') && b.slice(0, -3) === a.slice(0, -2))
  ) {
    return true;
  }

  // Guard differing digits (e.g. Grade 1 vs Grade 2)
  const digitsA = (myanmarToArabicDigits(a).match(/\d+/g) || []).join(',');
  const digitsB = (myanmarToArabicDigits(b).match(/\d+/g) || []).join(',');
  if ((digitsA || digitsB) && digitsA !== digitsB) {
    return true;
  }

  // Guard short pure-ASCII acronyms (e.g. NGO vs INGO, HR vs PR)
  if (
    /^[A-Za-z0-9\s\-/&.]+$/.test(a) &&
    /^[A-Za-z0-9\s\-/&.]+$/.test(b) &&
    Math.min(a.length, b.length) <= 4
  ) {
    return true;
  }

  return false;
};

/**
 * Layer 3: Compares minority occupation spellings against higher-frequency occupations
 * within the same uploaded file using tone-insensitive skeletons and Levenshtein distance.
 *
 * @param {Array<{ rowNumber: number, data: Object }>} allRowsList
 * @returns {Array<{ rowNumber: number, data: Object, field: string, value: string, issue: string, suggestion: string }>}
 */
export const detectIntraFileOccupationTypos = (allRowsList) => {
  if (!Array.isArray(allRowsList) || allRowsList.length === 0) return [];

  const occupationCountMap = new Map();

  for (const item of allRowsList) {
    const occ = cleanOccupationText(item?.data?.occupation);
    if (!occ || occ === '-' || occ === '—') continue;
    if (OCCUPATION_JUNK_VALUES.has(occ)) continue;
    if (Array.from(occ).length === 1) continue;
    if (/[\u0E00-\u0E7F]/.test(occ) || /[^\u1000-\u109F\uAA60-\uAA7F\uA9E0-\uA9FFA-Za-z0-9\s.,\-–—_/\\()&'"+:;!?]/.test(occ)) continue;
    if (/^[0-9၀-၉\s.,\-–—_/\\!?@#$%^&*()+=:;'"~`|<>]+$/.test(occ)) continue;

    if (!occupationCountMap.has(occ)) occupationCountMap.set(occ, []);
    occupationCountMap.get(occ).push(item);
  }

  if (occupationCountMap.size <= 1) return [];

  const sortedOccs = Array.from(occupationCountMap.entries()).sort(
    (a, b) => b[1].length - a[1].length
  );

  const flaggedMinors = new Set();
  const warnings = [];

  for (let i = 0; i < sortedOccs.length; i++) {
    const [dominant, domRows] = sortedOccs[i];
    // Never treat a known typo alias as the canonical dominant spelling
    if (lookupAlias(dominant)) continue;

    const domSkel = toMyanmarOccupationSkeleton(dominant);

    for (let j = i + 1; j < sortedOccs.length; j++) {
      const [minor, minorRows] = sortedOccs[j];
      if (flaggedMinors.has(minor)) continue;
      // Skip known typo aliases already caught by Layer 2
      if (lookupAlias(minor)) continue;
      if (minorRows.length >= domRows.length) continue;
      if (isProtectedDistinctPair(minor, dominant)) continue;

      const minSkel = toMyanmarOccupationSkeleton(minor);
      const isSkeletonMatch = domSkel !== '' && minSkel === domSkel;
      const minLen = Math.min(minor.length, dominant.length);
      const dist = levenshteinDistance(minor, dominant);
      const isCloseEdit =
        (minLen >= 3 && dist <= 1) || (minLen >= 5 && dist <= 2);

      if (isSkeletonMatch || isCloseEdit) {
        flaggedMinors.add(minor);
        const issue = `အလုပ်အကိုင် "${minor}" (${minorRows.length} ကြောင်း) သည် ဤဖိုင်တွင် အများဆုံးသုံးထားသော "${dominant}" (${domRows.length} ကြောင်း) နှင့် စာလုံးပေါင်း ကွဲလွဲနေပုံပေါ်ပါသည် — "${dominant}" ကို ဆိုလိုပါသလား? (Possible occupation typo of "${dominant}": ${minorRows.length} rows vs ${domRows.length} rows)`;

        for (const rowItem of minorRows) {
          warnings.push({
            rowNumber: rowItem.rowNumber,
            data: rowItem.data,
            field: 'အလုပ်အကိုင် စာလုံးပေါင်း',
            value: rowItem.data.occupation,
            issue,
            suggestion: dominant,
          });
        }
      }
    }
  }

  return warnings;
};
