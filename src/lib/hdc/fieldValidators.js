import {
  DICTS,
  EXCEL_FORMULA_ERROR_REGEX,
  FEMALE_NAME_PREFIXES,
  GENDERED_ROLE_ENTRIES,
  GENDER_NEUTRAL_RELATIONSHIPS,
  MALE_MA_EXCEPTIONS,
  MALE_NAME_PREFIXES,
  NATIONALITY_ALIASES,
  RELATIONSHIP_ALIASES,
  RELIGION_ALIASES,
} from './data/tpsDictionaries.js';
import {
  arabicToMyanmarDigits,
  cleanText,
  getNearestDictMatch,
  getSpellingSuggestion,
  myanmarToArabicDigits,
  segmentSyllables,
} from './myanmarTextUtils.js';
import { normalizeOccupationText } from './occupationSpellCheck.js';

// ============ FIELD NORMALIZERS & VALIDATORS ============

export const isExcelFormulaError = (val) => {
  if (val === null || val === undefined) return false;
  const s = cleanText(val);
  return s !== '' && EXCEL_FORMULA_ERROR_REGEX.test(s);
};

export const normalizeHouseholdNo = (text) => {
  if (text === null || text === undefined) return '';
  const cleaned = cleanText(text);
  if (!cleaned) return '';
  return cleaned
    .replace(/\s*[-–—]\s*/g, '-')
    .replace(/\s*\(\s*/g, '(')
    .replace(/\s*\)\s*/g, ')');
};

export const normalizeTaangLandId = (text) => {
  if (text === null || text === undefined) return '';
  let s = String(text).trim();
  if (s === '') return '';

  s = myanmarToArabicDigits(s);
  s = s.replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '');
  s = s.replace(/[–—]/g, '-');
  s = s.replace(/\s*-\s*/g, '-');

  if (/^[Nn][Oo]/i.test(s)) {
    const digits = s.replace(/^[Nn][Oo][-.,;:|\\/_=#~\s]*/i, '');
    return 'No - ' + digits;
  } else if (/^\d/.test(s)) {
    return 'No - ' + s;
  }
  return s;
};

export const getCanonicalTaangLandIdKey = (rawValue) => {
  const cleaned = String(rawValue ?? '')
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  if (cleaned === '-' || cleaned === '—' || lower === 'n/a' || lower === 'na' || cleaned === 'မရှိ') {
    return null;
  }
  let s = myanmarToArabicDigits(cleaned);
  s = s.replace(/[\s\-–—.,/_]+/g, '');
  s = s.replace(/^no/i, '');
  const canonicalDigits = s.replace(/\D/g, '');
  if (!canonicalDigits) return null;
  return `No - ${canonicalDigits}`;
};

export const normalizePreviousId = (text) => {
  if (text === null || text === undefined) return '';
  let s = String(text);
  s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');
  s = s.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
  const trimmed = s.trim();
  if (
    trimmed === '' ||
    trimmed === '-' ||
    trimmed.toLowerCase() === 'n/a' ||
    trimmed.toLowerCase() === 'na' ||
    trimmed === 'မရှိ'
  ) {
    return trimmed === '-' ? '-' : '';
  }

  s = s.replace(/[–—]/g, '-');
  s = s.replace(/\s*-\s*/g, '-');
  s = s.replace(/\s*\/\s*/g, '/');
  s = s.replace(/\s*\(\s*/g, '(');
  s = s.replace(/\s*\)\s*/g, ')');
  s = s.replace(/\s+/g, '');

  s = s.replace(/\/([^\/()]+)\/([၀-၉0-9]+)$/, '($1)$2');

  if (/^[a-zA-Z]+-/.test(s)) {
    s = s.replace(/^([a-zA-Z]+)-(.*)$/, (match, prefix, digits) => {
      return prefix.toUpperCase() + '-' + arabicToMyanmarDigits(digits);
    });
    return s;
  }

  if (/^[\u1000-\u102A]+-/.test(s)) {
    s = s.replace(/^([\u1000-\u102A]+)-(.*)$/, (match, prefix, digits) => {
      return prefix + '-' + arabicToMyanmarDigits(digits);
    });
    return s;
  }

  s = arabicToMyanmarDigits(s);
  return s;
};

/**
 * Safe Previous ID normalizer for Verified Excel export.
 * Cleans zero-width chars, spaces around `-`, `/`, `(`, `)`, normalizes en/em dashes,
 * uppercases Latin code prefixes, and preserves valid English-digit codes (e.g. NTU-127191, E/KME-292998)
 * without converting their English digits into mixed-script Myanmar digits.
 */
export const normalizePreviousIdForExport = (text) => {
  if (text === null || text === undefined) return '';
  const cleaned = cleanText(text);
  if (cleaned === '') return '';
  if (cleaned === '-' || cleaned === '—') return '-';

  let s = cleaned
    .replace(/[–—]/g, '-')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s*\/\s*/g, '/')
    .replace(/\s*\(\s*/g, '(')
    .replace(/\s*\)\s*/g, ')');

  // If it starts with Latin letters (legacy/regional code), preserve English digits and uppercase letters
  if (/^[a-zA-Z]/.test(s)) {
    const compact = s.replace(/\s+/g, ' ').trim();
    return compact.replace(/[a-z]/g, (ch) => ch.toUpperCase());
  }

  // Myanmar NRC or Myanmar-prefix code: remove internal spaces
  return s.replace(/\s+/g, '');
};

export const normalizeNationality = (text) => {
  if (text === null || text === undefined) return '';
  let s = String(text);
  s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');
  s = s.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
  s = s.replace(/\s*\+\s*/g, '+');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
};

export const isAllowedEnglishOccupation = (text) => {
  if (!text) return false;
  const s = String(text).trim();
  return /^tea(\s+(farm|farmer|plantation|worker|garden))?$/i.test(s);
};

export const normalizeOccupation = (text) => {
  if (text === null || text === undefined) return '';
  const cleaned = normalizeOccupationText(text);
  if (isAllowedEnglishOccupation(cleaned)) {
    return 'လက်ဖက်';
  }
  return cleaned;
};

export const normalizeDateOfBirth = (text) => {
  if (text === null || text === undefined) return '';
  let s = String(text).trim();
  if (s === '') return '';
  s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');
  s = s.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
  s = s.replace(/\s+/g, '');
  s = s.replace(/[-\/\uff0e\u3002\u104a\u104b,]/g, '.');
  const parts = s.split('.');
  if (parts.length === 3 && parts.every((p) => /^\d+$/.test(myanmarToArabicDigits(p)))) {
    const [d, m, y] = parts;
    const padArabic = (v) => {
      const a = myanmarToArabicDigits(v);
      return a.length === 1 ? '0' + a : a;
    };
    const padArabicYear = (v) => {
      let arabic = myanmarToArabicDigits(v);
      if (arabic.length === 2) {
        const yr = parseInt(arabic, 10);
        arabic = String(yr >= 30 ? 1900 + yr : 2000 + yr);
      }
      return arabic;
    };
    const englishDob = `${padArabic(d)}.${padArabic(m)}.${padArabicYear(y)}`;
    return arabicToMyanmarDigits(englishDob);
  }
  return arabicToMyanmarDigits(s);
};

export const formatDateCellToMyanmar = (val) => {
  if (!(val instanceof Date) || Number.isNaN(val.getTime())) return '';
  // Guard against timezone/rounding shifts (e.g. 23:59:xx of previous UTC day or UTC+06:30 midnight)
  const adjusted =
    val.getUTCHours() >= 12 ? new Date(val.getTime() + 12 * 60 * 60 * 1000) : val;
  const dd = String(adjusted.getUTCDate()).padStart(2, '0');
  const mm = String(adjusted.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = String(adjusted.getUTCFullYear());
  return arabicToMyanmarDigits(`${dd}.${mm}.${yyyy}`);
};

export const parseAndValidateMyanmarDate = (
  text,
  fieldLabel = 'မွေးသက္ကရာဇ်',
  { required = false, disallowFuture = false, minYear = 1900 } = {}
) => {
  const isDob = fieldLabel === 'မွေးသက္ကရာဇ်';
  const exampleDate = isDob ? '၁၅.၀၆.၁၉၈၅' : '၁၀.၁၀.၂၀၂၆';
  const reqMsg = `${fieldLabel} ဖြည့်စွက်ရန် လိုအပ်ပါသည် (${isDob ? 'Date of Birth is required' : 'Date is required'}, format: d.m.yyyy or dd.mm.yyyy)`;

  if (text === null || text === undefined) return { error: required ? reqMsg : null, date: null };
  const raw = String(text).replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '').trim();
  if (raw === '' || raw === '-') return { error: required ? reqMsg : null, date: null };

  if (/[a-zA-Z0-9]/.test(raw)) {
    return {
      error: `${fieldLabel} "${text}" တွင် အင်္ဂလိပ်ဂဏန်း သို့မဟုတ် အင်္ဂလိပ်စာလုံးများ လုံးဝမသုံးရပါ — မြန်မာဂဏန်းများကိုသာ သုံးရပါမည် (ဥပမာ - ${exampleDate})`,
      date: null,
    };
  }
  if (/[-/,]/.test(raw)) {
    return {
      error: `${fieldLabel} "${text}" တွင် (-), (/) သို့မဟုတ် (,) မသုံးရပါ — အစက် (.) ဖြင့်သာ ရေးရမည် (ဥပမာ - ${exampleDate})`,
      date: null,
    };
  }
  const s = myanmarToArabicDigits(raw);
  const match = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (!match) {
    return {
      error: `${fieldLabel} "${text}" ပုံစံမမှန်ပါ။ စံပုံစံ - dd.mm.yyyy ဥပမာ - ${exampleDate} (Required: dd.mm.yyyy with dots)`,
      date: null,
    };
  }
  const day = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const year = parseInt(match[3], 10);
  const now = new Date();
  const currentYear = now.getFullYear();
  if (month < 1 || month > 12) {
    return { error: `${fieldLabel} "${text}" တွင် လအမှားဖြစ်နေသည် (Month must be 01-12)`, date: null };
  }
  if (day < 1 || day > 31) {
    return { error: `${fieldLabel} "${text}" တွင် ရက်အမှားဖြစ်နေသည် (Day must be 01-31)`, date: null };
  }
  if (year < minYear || year > currentYear) {
    return {
      error: `${fieldLabel} "${text}" တွင် ခုနှစ်အမှားဖြစ်နေသည် (Year must be ${minYear}-${currentYear})`,
      date: null,
    };
  }
  const dt = new Date(year, month - 1, day);
  if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) {
    const maxDays = new Date(year, month, 0).getDate();
    return {
      error: `${fieldLabel} "${text}" မှားနေပါသည် — ${arabicToMyanmarDigits(year)} ခုနှစ် ${arabicToMyanmarDigits(month)} လပိုင်းတွင် ရက်ပေါင်း ${arabicToMyanmarDigits(maxDays)} ရက်သာရှိပါသည် (${month}/${year} only has ${maxDays} days)`,
      date: null,
    };
  }
  if (disallowFuture) {
    const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (dt > todayMidnight) {
      return {
        error: `${fieldLabel} "${text}" သည် အနာဂတ်ရက်စွဲ ဖြစ်နေပါသည် — ယနေ့ထက်ကျော်လွန်သော ရက်စွဲ မဖြစ်ရပါ (Date cannot be in the future)`,
        date: null,
      };
    }
  }
  return { error: null, date: dt };
};

export const validateDateOfBirth = (text) =>
  parseAndValidateMyanmarDate(text, 'မွေးသက္ကရာဇ်', {
    required: true,
    disallowFuture: true,
    minYear: 1900,
  }).error;

export const validateSubmissionDate = (text) =>
  parseAndValidateMyanmarDate(text, 'ဖြည့်သွင်းရက်စွဲ', {
    required: false,
    disallowFuture: true,
    minYear: 2020,
  }).error;

export const calculateExactAgeYears = (dobDate, refDate = new Date()) => {
  if (!(dobDate instanceof Date) || Number.isNaN(dobDate.getTime())) return null;
  let age = refDate.getFullYear() - dobDate.getFullYear();
  const monthDiff = refDate.getMonth() - dobDate.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && refDate.getDate() < dobDate.getDate())) {
    age--;
  }
  return age;
};

const getNearestNationality = (word) =>
  getNearestDictMatch(word, DICTS.nationalities, NATIONALITY_ALIASES);

const getNearestRelationship = (word) =>
  getNearestDictMatch(word, DICTS.relationships, RELATIONSHIP_ALIASES);

const validateDiacriticOrdering = (syllable) => {
  if (!syllable) return null;
  // Strip Kinzi (\u1004\u103A\u1039) so words with Kinzi + vowels (e.g. မင်္ဂလာ, အင်္ဂါ) do not trigger false positives
  const cleaned = syllable.replace(/\u1004\u103A\u1039/g, '');
  const medials = 'ျြွှ';
  const vowels = 'ါာိီုူေဲ';
  const asat = '်';
  const tones = '့း';
  let maxMedialIdx = -1;
  let minVowelIdx = 999;
  let maxVowelIdx = -1;
  let asatIdx = -1;
  let minToneIdx = 999;

  for (let i = 0; i < cleaned.length; i++) {
    const char = cleaned[i];
    if (medials.includes(char)) maxMedialIdx = Math.max(maxMedialIdx, i);
    if (vowels.includes(char)) {
      minVowelIdx = Math.min(minVowelIdx, i);
      maxVowelIdx = Math.max(maxVowelIdx, i);
    }
    if (char === asat) asatIdx = i;
    if (tones.includes(char)) minToneIdx = Math.min(minToneIdx, i);
  }
  if (maxMedialIdx !== -1 && minVowelIdx !== 999 && maxMedialIdx > minVowelIdx) {
    return 'မီးစွဲသင်္ကေတများသည် သရသင်္ကေတများ၏ ရှေ့တွင်ရှိရမည် (Medial signs must appear before vowel signs)';
  }
  if (maxVowelIdx !== -1 && asatIdx !== -1 && maxVowelIdx > asatIdx) {
    return 'သရသင်္ကေတများသည် အသတ် (်) ၏ ရှေ့တွင်ရှိရမည် (Vowel signs must appear before asat)';
  }
  if (asatIdx !== -1 && minToneIdx !== 999 && asatIdx > minToneIdx) {
    return 'အသတ် (်) သည် အောက်ကမြစ်/ဝစ္စပေါက်တို့၏ ရှေ့တွင်ရှိရမည် (Asat must appear before tone marks)';
  }
  if (maxVowelIdx !== -1 && minToneIdx !== 999 && maxVowelIdx > minToneIdx) {
    return 'သရသင်္ကေတများသည် အောက်ကမြစ်/ဝစ္စပေါက်တို့၏ ရှေ့တွင်ရှိရမည် (Vowel signs must appear before tone marks)';
  }
  return null;
};

export const validateMyanmarText = (text, fieldKey = null) => {
  if (!text || typeof text !== 'string') return null;
  const str = text.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (str === '' || str === '-') return null;
  const hasMyanmarChars = /[\u1000-\u109F]/.test(str);
  if (!hasMyanmarChars) return null;

  const issues = [];

  if (/([\u102B-\u103E])\1/.test(str)) {
    const match = str.match(/([\u102B-\u103E])\1/);
    const dupChar = match[1];
    let customMsg = `သရ/အသံပြောင်းသင်္ကေတ "${dupChar}" အား နှစ်ကြိမ်ဆက်တိုက် ထပ်ရိုက်မိနေပါသည် (Duplicate diacritic/vowel sign)`;
    if (dupChar === 'း') customMsg = `ဝစ္စနှစ်လုံးပေါက် (း) နှစ်ကြိမ်ဆက်တိုက် ထပ်ရိုက်မိနေပါသည် (Double Visarga - e.g. "လားး")`;
    if (dupChar === 'ံ') customMsg = `သေးသေးတင် (ံ) နှစ်ကြိမ်ဆက်တိုက် ထပ်ရိုက်မိနေပါသည် (Double Anusvara - e.g. "ကံံ")`;
    if (dupChar === '့') customMsg = `အောက်ကမြစ် (့) နှစ်ကြိမ်ဆက်တိုက် ထပ်ရိုက်မိနေပါသည် (Double Dot-Below - e.g. "က့့")`;
    if (dupChar === 'ါ' || dupChar === 'ာ') customMsg = `ရေးချ (${dupChar}) နှစ်ကြိမ်ဆက်တိုက် ထပ်ရိုက်မိနေပါသည် (Double -aa vowel - e.g. "လာာ")`;
    if (dupChar === 'ိ') customMsg = `လုံးကြီးတင် (ိ) နှစ်ကြိမ်ဆက်တိုက် ထပ်ရိုက်မိနေပါသည် (Double Lon-gyi-tin)`;
    if (dupChar === 'ီ') customMsg = `ဆံခတ် (ီ) နှစ်ကြိမ်ဆက်တိုက် ထပ်ရိုက်မိနေပါသည် (Double San-khat - e.g. "ဒီီ")`;
    if (dupChar === 'ု' || dupChar === 'ူ') customMsg = `တစ်ချောင်းငင်/နှစ်ချောင်းငင် (${dupChar}) နှစ်ကြိမ်ဆက်တိုက် ထပ်ရိုက်မိနေပါသည် (Double Lower Vowel - e.g. "သူူ")`;
    if (dupChar === '်') customMsg = `အသတ် (်) နှစ်ကြိမ်ဆက်တိုက် ထပ်ရိုက်မိနေပါသည် (Double Asat - e.g. "မင်း်")`;
    if (dupChar === 'ျ') customMsg = `ယပင့် (ျ) နှစ်ကြိမ်ဆက်တိုက် ထပ်ရိုက်မိနေပါသည် (Double Ya-Pin - e.g. "ကျျ")`;
    if (dupChar === 'ြ') customMsg = `ရရစ် (ြ) နှစ်ကြိမ်ဆက်တိုက် ထပ်ရိုက်မိနေပါသည် (Double Ya-Yit - e.g. "ကြြ")`;
    if (dupChar === 'ွ') customMsg = `ဝဆွဲ (ွ) နှစ်ကြိမ်ဆက်တိုက် ထပ်ရိုက်မိနေပါသည် (Double Wa-Sway - e.g. "ကွွ")`;
    if (dupChar === 'ှ') customMsg = `ဟထိုး (ှ) နှစ်ကြိမ်ဆက်တိုက် ထပ်ရိုက်မိနေပါသည် (Double Ha-Hto - e.g. "လှှ")`;
    issues.push(customMsg);
  }

  if (/[\u102D\u102E\u1036][\u102D\u102E\u1036]/.test(str)) {
    const match = str.match(/([\u102D\u102E\u1036])([\u102D\u102E\u1036])/);
    if (match && match[1] !== match[2]) {
      issues.push(`အပေါ်တင်သရများ ထပ်ဆင့်ငြိစွန်းနေပါသည် "${match[1]}" နှင့် "${match[2]}" (Upper Vowel Clash - e.g. "နီိ")`);
    }
  }
  if (/[\u102F\u1030][\u102F\u1030]/.test(str)) {
    const match = str.match(/([\u102F\u1030])([\u102F\u1030])/);
    if (match && match[1] !== match[2]) {
      issues.push(`အောက်ဆွဲသရများ ထပ်ဆင့်ငြိစွန်းနေပါသည် "${match[1]}" နှင့် "${match[2]}" (Lower Vowel Clash - e.g. "ထူု")`);
    }
  }

  if (/[\u1023\u1024\u1025\u1027\u1028\u1029\u102A][\u102B-\u103E]/.test(str)) {
    const match = str.match(/([\u1023\u1024\u1025\u1027\u1028\u1029\u102A])([\u102B-\u103E])/);
    issues.push(`အသံပြည့်သရ "${match[1]}" ပေါ်တွင် နောက်ထပ် သရသင်္ကေတ "${match[2]}" ထပ်ဆင့်မွမ်းမံခြင်းမှာ အမှားဖြစ်ပါသည် (Redundant independent vowel marking)`);
  }
  if (/ဦ[\u102B-\u1037\u1039-\u103E]/.test(str)) {
    const match = str.match(/ဦ([\u102B-\u1037\u1039-\u103E])/);
    issues.push(`အသံပြည့်သရ "ဦ" ပေါ်တွင် နောက်ထပ် သရသင်္ကေတ "${match[1]}" ထပ်ဆင့်မွမ်းမံခြင်းမှာ အမှားဖြစ်ပါသည် (Redundant independent vowel marking)`);
  }

  if (/\u1004\u103A\u1039([\u1000-\u1021])\1/.test(str)) {
    const match = str.match(/\u1004\u103A\u1039([\u1000-\u1021])\1/);
    issues.push(`ကင်းစီး (င်္) အောက်တွင် ဗျည်း "${match[1]}" နှစ်ကြိမ်ထပ်နေပါသည် (Kinzi duplication - e.g. "မင်္ဂဂါ")`);
  }

  if (/(\u1039)\1/.test(str)) issues.push('မမှန်ကန်သော ပေါင်းစပ်မှု - Stacking mark (္) ဆင့်ထပ်နေပါသည် (Duplicate virama)');
  if (/\u1031[^\u1000-\u102A\u1040-\u1049]*\u1031/.test(str)) issues.push('ေသင်္ကေတ တစ်လုံးထက်ပို၍ ရှေ့ဆင့်နောက်ဆင့် ဖြစ်နေပါသည် (Multiple ေ in sequence)');

  const syllablesForECheck = segmentSyllables(str);
  for (const syl of syllablesForECheck) {
    const eCount = (syl.match(/\u1031/g) || []).length;
    if (eCount > 1) {
      issues.push(`သတ်ပုံမှားယွင်းနေပါသည် - စာလုံး "${syl}" တွင် ေ တစ်လုံးထက်ပိုနေပါသည်`);
      break;
    }
  }
  if (/\u1039[^\u1000-\u102A]/.test(str)) issues.push('ဗျည်းဆင့်သင်္ကေတ (္) ပြီးနောက် ဗျည်းအက္ခရာ မရှိပါ (Invalid stacking)');
  if (/\u1039$/.test(str)) issues.push('စာသားအဆုံးတွင် ဗျည်းဆင့်သင်္ကေတ (္) မရှိရပါ (Stacking mark at end)');

  const syllables = segmentSyllables(str);
  for (const syl of syllables) {
    const orderingError = validateDiacriticOrdering(syl);
    if (orderingError) {
      issues.push(`အစီအစဉ်လွဲမှားမှု "${syl}": ${orderingError}`);
    }
  }

  if (fieldKey) {
    if (fieldKey === 'religious') {
      if (!DICTS.religions.some((r) => r === str)) {
        const sugg = RELIGION_ALIASES[str] || getSpellingSuggestion(str, DICTS.religions);
        if (sugg) {
          issues.push(`ဘာသာ "${str}" သည် စံစာရင်းတွင် မပါဝင်ပါ — အနီးစပ်ဆုံး "${sugg}" ကို ဆိုလိုပါသလား? (Did you mean "${sugg}"?)`);
        } else {
          issues.push(`ဘာသာ "${str}" သည် သတ်မှတ်ထားသော ဘာသာစာရင်း (${DICTS.religions.join('၊ ')}) တွင် မပါဝင်ပါ (Invalid religion: "${str}")`);
        }
      }
    } else if (fieldKey === 'nationality' || fieldKey === 'resident_status') {
      if (/[+\-/:=]/.test(str)) {
        issues.push('လူမျိုးအကွက်တွင် "+" သို့မဟုတ် ပေါင်းစပ်သင်္ကေတများ မသုံးရပါ — ဖခင်၏ လူမျိုးအတိုင်း လူမျိုးတစ်ခုတည်းသာ ဖြည့်သွင်းပါ (Single nationality only — follow father\'s nationality; "+" is not allowed)');
      } else if (!DICTS.nationalities.some((r) => r === str)) {
        const sugg = getNearestNationality(str);
        if (sugg) {
          issues.push(`လူမျိုး "${str}" သည် စံစာရင်းတွင် မပါဝင်ပါ — အနီးစပ်ဆုံး "${sugg}" ကို ဆိုလိုပါသလား? (Did you mean "${sugg}"?)`);
        } else {
          issues.push(`လူမျိုး "${str}" သည် သတ်မှတ်ထားသော လူမျိုးစာရင်း (${DICTS.nationalities.join('၊ ')}) တွင် မပါဝင်ပါ (Invalid nationality: "${str}")`);
        }
      }
    } else if (fieldKey === 'household_relationship') {
      if (!DICTS.relationships.some((r) => r === str)) {
        const sugg = getNearestRelationship(str);
        if (sugg) {
          issues.push(`တော်စပ်ပုံ "${str}" သည် စံစာရင်းတွင် မပါဝင်ပါ — အနီးစပ်ဆုံး "${sugg}" ကို ဆိုလိုပါသလား? (Did you mean "${sugg}"?)`);
        } else {
          issues.push(`တော်စပ်ပုံ "${str}" သည် သတ်မှတ်ထားသော တော်စပ်ပုံစာရင်း (${DICTS.relationships.join('၊ ')}) တွင် မပါဝင်ပါ (Invalid household relationship: "${str}")`);
        }
      }
    }
  }

  if (fieldKey !== 'occupation') {
    const myanmarSegments = str.split(/[\s,\-\/\.\(\)\+0-9၀-၉]+/);
    for (const seg of myanmarSegments) {
      if (/[\u1000-\u109F]/.test(seg) && /[a-zA-Z]/.test(seg)) {
        issues.push('အင်္ဂလိပ်စာလုံးနှင့် မြန်မာစာလုံး ရောနှောမသုံးရပါ (Latin characters mixed with Myanmar)');
        break;
      }
    }
  }

  return issues.length > 0 ? issues.join('; ') : null;
};

// ── Auto-correct helpers ──
export const autoCorrectDistrict = (value) => {
  if (!value || typeof value !== 'string') return value;
  const str = value.trim();
  if (str === '') return str;
  const m = str.match(/^(.+?)ခရိုင်$/);
  if (m && !str.includes(' ခရိုင်')) return `${m[1].trim()} ခရိုင်`;
  return str;
};

export const autoCorrectTownship = (value) => {
  if (!value || typeof value !== 'string') return value;
  const str = value.trim();
  if (str === '') return str;
  const m = str.match(/^(.+?)မြို့နယ်$/);
  if (m && !str.includes(' မြို့နယ်')) return `${m[1].trim()} မြို့နယ်`;
  return str;
};

export const autoCorrectWardVillageGroup = (value) => {
  if (!value || typeof value !== 'string') return value;
  const raw = value.trim();
  if (raw === '') return raw;

  const segments = raw
    .split(/[,၊]/)
    .map((part) => {
      let seg = part.trim();
      if (!seg) return '';
      seg = seg.replace(/ရက်ကွက်/g, 'ရပ်ကွက်');
      seg = seg.replace(/ရပ်ကွပ်/g, 'ရပ်ကွက်');
      seg = seg.replace(/ကျေးရွာအုပ်စု/g, 'အုပ်စု');
      seg = seg.replace(/ရွာအုပ်စု/g, 'အုပ်စု');
      seg = seg.replace(/ကျေးရွာ/g, 'ရွာ');

      // Normalize numbered ward spacing: "ရပ်ကွက် (၃)" -> "ရပ်ကွက်(၃)"
      const numberedWardMatch = seg.match(/^ရပ်ကွက်\s*\(\s*([၀-၉]+(?:\s*[-/]\s*[\u1000-\u1021၀-၉]+)?)\s*\)$/);
      if (numberedWardMatch) {
        return `ရပ်ကွက်(${numberedWardMatch[1].replace(/\s+/g, '')})`;
      }

      const suffixMatch = seg.match(/^(.+?)\s*(ရပ်ကွက်|ရွာ|အုပ်စု)$/);
      if (suffixMatch) {
        const baseName = suffixMatch[1].trim();
        if (baseName) return `${baseName} ${suffixMatch[2]}`;
      }
      return seg;
    })
    .filter(Boolean);

  return segments.join(', ');
};

export const formatHouseholdNo = (value) => {
  if (!value) return value;
  let v = String(value).replace(/\s*-\s*/g, '-');
  v = v.replace(/-/g, ' - ');
  v = v.replace(/  +/g, ' ').trim();
  return v;
};

// ── Strict validators ──
const stripInvisible = (value) =>
  String(value ?? '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .trim();

export const validateHouseholdNo = (value) => {
  if (!value || typeof value !== 'string') {
    return 'အိမ်ထောင်စုနံပါတ် မဖြစ်မနေလိုအပ်ပါသည်';
  }
  const str = stripInvisible(value);
  if (str === '') {
    return 'အိမ်ထောင်စုနံပါတ် မဖြစ်မနေလိုအပ်ပါသည်';
  }
  if (str === 'UNKNOWN' || str === 'UNKNOWN-1') {
    return 'အိမ်ထောင်စုနံပါတ်သည် "UNKNOWN" ဖြစ်လို့မရပါ';
  }
  if (/[/.,၊]/.test(str)) {
    return 'ခွဲပြားခြင်း အမှတ်များဖြစ်သော /, ., နှင့် , များကို မသုံးရပါ - ဟိုင်ဖင် (-) သာသုံးပါ';
  }
  if (/ရပ်ကွက်|ရွာ|အုပ်စု/.test(str)) {
    return 'ရပ်ကွက်၊ ရွာ၊ အုပ်စု ဟူသော စကားလုံးများ မပါဝင်ရပါ — ဥပမာ "ဟိုခိုရပ်ကွက်-၂" အစား "ဟိုခို-၂" ဟုရေးပါ။ နံပါတ်တပ် ရပ်ကွက်ဖြစ်ပါက "ရပ်ကွက်-၁" အစား "မိုင်းဘော်(၁)-၁" ကဲ့သို့ မြို့/ရပ်ကွက်အမှတ်(နံပါတ်)-အိမ်ထောင်စုနံပါတ် ပုံစံဖြင့် ရေးရမည်';
  }

  const hhNoRegex =
    /^[a-zA-Z\u1000-\u109F\s]+(?:\s*\([a-zA-Z\u1000-\u109F0-9၀-၉\s]+\))?\s*[-–—]\s*[0-9၀-၉]+$/;
  if (!hhNoRegex.test(str)) {
    return 'ပုံစံမမှန်ပါ - "အမည်-နံပါတ်" သို့မဟုတ် "အမည်(၁)-နံပါတ်" ပုံစံဖြစ်ရမည် (ဥပမာ - ကောင်းတပ်-၁၊ မိုင်းဘော်(၁)-၁)';
  }

  const seqMatch = str.match(/[-–—]\s*([0-9၀-၉]+)$/);
  if (seqMatch && parseInt(myanmarToArabicDigits(seqMatch[1]), 10) === 0) {
    return `အိမ်ထောင်စုနံပါတ် "${str}" ၏ အမှတ်စဉ်သည် ၀ (0) မဖြစ်ရပါ — ၁ မှ စတင်ရပါမည် (Household sequence number cannot be 0; must start from 1)`;
  }
  return null;
};

export const validateTaangLandId = (value) => {
  if (!value || typeof value !== 'string') return null;
  const str = stripInvisible(value);
  if (str === '') return null;

  if (!str.startsWith('No - ')) {
    return 'နံပါတ်ပုံစံသည် "No - " ဖြင့် စတင်ရပါမည် (ဥပမာ - No - 01001412000123456)';
  }

  const numericPart = str.substring(5);
  if (!/^[0-9]+$/.test(numericPart)) {
    return 'Ta\'ang Land ID နံပါတ်ကို English နံပါတ်ဖြင့်သာ ဖြည့်သွင်းရပါမည် (English digits only)';
  }

  if (numericPart.length < 15 || numericPart.length > 19) {
    return `Ta'ang Land ID နံပါတ်သည် ဂဏန်း ၁၅ လုံးမှ ၁၉ လုံးအတွင်း ဖြစ်ရပါမည် — မြို့နယ်ကုဒ်အတို (ဥပမာ No - 01003) ကိုသာ မထည့်ရပါ (Must be 15-19 digits, e.g. No - 01001412000123456)`;
  }
  return null;
};

export const validateTaangLandIdDobMatch = (taangLandId, dobDate, rawDobText = '') => {
  if (!taangLandId || typeof taangLandId !== 'string') return null;
  const cleanedId = stripInvisible(taangLandId);
  if (cleanedId === '') return null;
  if (validateTaangLandId(cleanedId) !== null) return null;
  if (!(dobDate instanceof Date) || Number.isNaN(dobDate.getTime())) return null;

  const digits = cleanedId.substring(5);
  const rest = digits.slice(5);

  const d = dobDate.getDate();
  const m = dobDate.getMonth() + 1;
  const y = dobDate.getFullYear();

  const dd = String(d).padStart(2, '0');
  const mm = String(m).padStart(2, '0');
  const candidates = Array.from(
    new Set([`${d}${m}${y}`, `${dd}${m}${y}`, `${d}${mm}${y}`, `${dd}${mm}${y}`])
  );

  const isMatch = candidates.some(
    (cand) => rest.startsWith(cand) && /^\d{4,6}$/.test(rest.slice(cand.length))
  );
  if (isMatch) return null;

  const embeddedMatch = rest.match(/^(\d{2,4}(?:19|20)\d{2})/);
  const embeddedPreview = embeddedMatch
    ? embeddedMatch[1]
    : rest.slice(0, Math.max(0, rest.length - 6));
  const dobDisplay = rawDobText || `${d}.${m}.${y}`;

  return `Ta'ang Land ID "${taangLandId}" အတွင်းရှိ မွေးသက္ကရာဇ်ဂဏန်း (${embeddedPreview}) သည် မွေးသက္ကရာဇ်ကော်လံ "${dobDisplay}" (${d}${m}${y}) နှင့် မကိုက်ညီပါ — ID နံပါတ် သို့မဟုတ် မွေးသက္ကရာဇ်ကို ပြန်လည်စစ်ဆေးပါ (DOB encoded in Ta'ang Land ID does not match Date of birth column)`;
};

const VALID_NRC_TYPES = ['နိုင်', 'ဧည့်', 'ပြု', 'သ', 'သီ', 'စ', 'ယာယီ'];

export const validatePreviousId = (value) => {
  if (!value || typeof value !== 'string') return null;
  const str = stripInvisible(value);
  if (
    str === '' ||
    str === '-' ||
    str.toLowerCase() === 'n/a' ||
    str.toLowerCase() === 'na' ||
    str === 'မရှိ'
  ) {
    return null;
  }

  const nrcRegex =
    /^(?:[၁-၉]|၁[၀-၄])\/[\u1000-\u102A\u103B-\u103E]+\((?:နိုင်|ဧည့်|ပြု|သ|သီ|စ|ယာယီ)\)[၀-၉]{6}$/;
  if (nrcRegex.test(str)) {
    return null;
  }

  const codeRegex = /^(?:[A-Z]{2,10}|[\u1000-\u102A]{2,10})-(?:[0-9]{4,8}|[၀-၉]{4,8})$/;
  if (codeRegex.test(str)) {
    return null;
  }

  const legacyIdRegex = /^([A-Z]{1,2}\/)?[A-Z]{1,4}(\/[A-Z])?[-/ ]?[0-9]{4,6}(\(D\)|\/D)?$/;
  if (legacyIdRegex.test(str)) {
    return null;
  }

  if (str.includes('/') && !/^[A-Za-z]/.test(str)) {
    const slashParts = str.split('/');
    const statePart = slashParts[0];

    const stateNum = parseInt(myanmarToArabicDigits(statePart), 10);
    if (isNaN(stateNum) || stateNum < 1 || stateNum > 14) {
      return `တိုင်း/ပြည်နယ် အမှတ်စဉ် မှားယွင်းနေပါသည် "${statePart}" - ၁ မှ ၁၄ အတွင်း ဖြစ်ရပါမည် (State code must be 1 to 14, e.g. ၁၃/)`;
    }

    if (!str.includes('(') || !str.includes(')')) {
      return `နိုင်ငံသားစိစစ်ရေးကတ် အမျိုးအစား ကွင်းစကွင်းပိတ် ထည့်သွင်းရန် လိုအပ်ပါသည် (ဥပမာ - (နိုင်))`;
    }

    const typeMatch = str.match(/\(([^)]+)\)/);
    if (typeMatch && !VALID_NRC_TYPES.includes(typeMatch[1])) {
      return `နိုင်ငံသားစိစစ်ရေးကတ် အမျိုးအစား "(${typeMatch[1]})" မှားယွင်းနေပါသည် — (နိုင်)၊ (ဧည့်)၊ (ပြု)၊ (သ)၊ (သီ)၊ (စ) သို့မဟုတ် (ယာယီ) ကိုသာ သုံးရပါမည် (Invalid NRC type "(${typeMatch[1]})"; allowed: ${VALID_NRC_TYPES.join(', ')})`;
    }

    const digitsMatch = str.match(/[၀-၉0-9]+$/);
    if (!digitsMatch || digitsMatch[0].length !== 6) {
      return `မှတ်ပုံတင်နံပါတ်အဆုံးတွင် ဂဏန်း ၆ လုံး ဖြစ်ရပါမည် (ဥပမာ - ၀၅၀၉၈၃)`;
    }

    return `Previous ID No. "${str}" ပုံစံမမှန်ပါ။ စံပုံစံ - "၁၃/နမတ(နိုင်)၀၅၀၉၈၃"`;
  }

  if (str.includes('-')) {
    const parts = str.split('-');
    const prefix = parts[0].trim();
    const digits = parts[1] ? parts[1].trim() : '';

    if (!/^[A-Z]{1,10}$/.test(prefix) && !/^[\u1000-\u102A]{2,10}$/.test(prefix)) {
      return `ရှေ့အက္ခရာကုဒ် "${prefix}" ပုံစံမမှန်ပါ — စာလုံးအကြီးဖြင့် ရေးပါ (ဥပမာ - A, BG, NTU, E/KME, SH/LSO, RGN/A သို့မဟုတ် မတန)`;
    }

    if (!/^(?:[0-9]{4,8}|[၀-၉]{4,8})$/.test(digits)) {
      return `ဟိုင်ဖင် (-) နောက်တွင် English ဂဏန်း သို့မဟုတ် မြန်မာဂဏန်း ၄ မှ ၈ လုံး ထည့်သွင်းရပါမည် — ရောနှောမသုံးရပါ (ဥပမာ - NTU-127191 သို့မဟုတ် MNTN-၀၀၁၂၇၄)`;
    }

    return `Previous ID No. "${str}" ပုံစံမမှန်ပါ။ စံပုံစံ - "NTU-127191", "MNTN-၀၀၁၂၇၄" သို့မဟုတ် "၁၃/နမတ(နိုင်)၀၅၀၉၈၃"`;
  }

  return `Previous ID No. "${str}" ပုံစံမမှန်ပါ။ စံပုံစံ - "၁၃/နမတ(နိုင်)၀၅၀၉၈၃", "NTU-127191", "E/KME-292998", "SH/LSO-123456", "A-123456" သို့မဟုတ် "MNTN-၀၀၁၂၇၄" ဖြစ်ရပါမည်`;
};

export const detectWardVillageGroupType = (value) => {
  if (!value || typeof value !== 'string') return 'unknown';
  const str = value.trim();
  if (str.includes('ရပ်ကွက်')) return 'ward';
  if (str.includes('အုပ်စု')) return 'group';
  if (str.includes('ရွာ')) return 'village';
  return 'unknown';
};

export const getExpectedGenderForRelationship = (relationship) => {
  const rel = String(relationship ?? '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!rel || GENDER_NEUTRAL_RELATIONSHIPS.has(rel)) return null;

  let role = rel.includes('၏') ? rel.slice(rel.lastIndexOf('၏') + 1).trim() : rel;
  role = role.replace(/\s*(?:နှစ်|သုံး)?ဝမ်းကွဲ$/, '').trim();

  if (role.includes(' ')) {
    const parts = role.split(' ').filter(Boolean);
    role = parts[parts.length - 1];
  }

  if (!role || GENDER_NEUTRAL_RELATIONSHIPS.has(role)) return null;

  for (const entry of GENDERED_ROLE_ENTRIES) {
    if (role === entry.role || role.endsWith(entry.role)) {
      return entry.expected;
    }
  }

  return null;
};

export const validateGenderRelationshipConsistency = (gender, relationship) => {
  const g = stripInvisible(gender);
  const rel = stripInvisible(relationship);
  if (!g || !rel) return null;

  const expected = getExpectedGenderForRelationship(rel);
  if (expected === 'male' && g === 'မ') {
    return `တော်စပ်ပုံ "${rel}" သည် အမျိုးသားဖြစ်ရမည် — ကျား/မ အကွက်တွင် "${g}" ဟု မှားယွင်းနေပါသည် (Male-only relationship "${rel}" cannot have gender "မ")`;
  }
  if (expected === 'female' && (g === 'က' || g === 'ကျား')) {
    return `တော်စပ်ပုံ "${rel}" သည် အမျိုးသမီးဖြစ်ရမည် — ကျား/မ အကွက်တွင် "${g}" ဟု မှားယွင်းနေပါသည် (Female-only relationship "${rel}" cannot have gender "${g}")`;
  }
  return null;
};

export const validateGender = (value) => {
  if (value === null || value === undefined) return null;
  const str = String(value).replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (str === '') return null;
  if (!DICTS.genders.includes(str)) {
    return `ကျား/မ အကွက်တွင် "${str}" သည် ခွင့်ပြုထားသော စာလုံးမဟုတ်ပါ — "က"၊ "ကျား" သို့မဟုတ် "မ" တစ်ခုတည်းသာ ဖြည့်သွင်းရပါမည် (Only "က", "ကျား", or "မ" is allowed)`;
  }
  return null;
};

export const validateWardVillageGroup = (value) => {
  if (!value || typeof value !== 'string') {
    return 'ရပ်ကွက်/ရွာ/အုပ်စု မဖြစ်မနေလိုအပ်ပါသည်';
  }
  const raw = stripInvisible(value);
  if (raw === '') {
    return 'ရပ်ကွက်/ရွာ/အုပ်စု မဖြစ်မနေလိုအပ်ပါသည်';
  }
  if (/ရက်ကွက်|ရပ်ကွပ်/.test(raw)) {
    return 'စာလုံးပေါင်းမှားနေပါသည် — "ရပ်ကွက်" ဟု မှန်ကန်စွာ ရေးသားပါ';
  }
  if (/ကျေးရွာအုပ်စု|ရွာအုပ်စု/.test(raw)) {
    return '"ကျေးရွာအုပ်စု / ရွာအုပ်စု" ဟု မရေးရပါ — "အုပ်စု" ဟုသာ ရေးသားပါ';
  }
  if (/ကျေးရွာ/.test(raw)) {
    return '"ကျေးရွာ" ဟု မရေးရပါ — "ရွာ" ဟုသာ ရေးသားပါ';
  }
  if (raw.includes('၊')) {
    return 'ရွာနှင့် အုပ်စုကြားတွင် မြန်မာပုဒ်ဖြတ် (၊) မသုံးရပါ — English ကော်မာ (,) သာ သုံးပါ';
  }
  const segments = raw.split(',').map((s) => s.trim()).filter(Boolean);
  for (const seg of segments) {
    if (seg === 'ရပ်ကွက်' || seg === 'ရွာ' || seg === 'အုပ်စု') {
      return `ရပ်ကွက် / ရွာ / အုပ်စု အမည် မပါရှိပါ — "${seg}" ရှေ့တွင် အမည်ဖြည့်သွင်းပါ (Location name required before "${seg}", e.g. "အောင်ချမ်းသာ ${seg}" or "ရပ်ကွက်(၁)")`;
    }

    // Allow numbered wards without a separate proper name: e.g. "ရပ်ကွက်(၁)", "ရပ်ကွက် (၃)", "ရပ်ကွက်(၁-က)", "ရပ်ကွက် ၃"
    const numberedWardParen = seg.match(/^ရပ်ကွက်\s*\(\s*([၀-၉]+)(?:\s*[-/]\s*[\u1000-\u1021၀-၉]+)?\s*\)$/);
    const numberedWardSpace = seg.match(/^ရပ်ကွက်\s+([၀-၉]+)$/);
    if (numberedWardParen || numberedWardSpace) {
      const numStr = (numberedWardParen || numberedWardSpace)[1];
      if (parseInt(myanmarToArabicDigits(numStr), 10) === 0) {
        return `ရပ်ကွက်အမှတ် "${seg}" သည် ၀ (0) မဖြစ်ရပါ — ၁ မှ စတင်ရပါမည် (Ward number cannot be 0; must start from 1)`;
      }
      continue;
    }

    if (
      (seg.endsWith('ရပ်ကွက်') && !seg.endsWith(' ရပ်ကွက်')) ||
      (seg.endsWith('ရွာ') && !seg.endsWith(' ရွာ')) ||
      (seg.endsWith('အုပ်စု') && !seg.endsWith(' အုပ်စု'))
    ) {
      return `အမည်နှင့် "ရပ်ကွက် / ရွာ / အုပ်စု" ကြားတွင် Space bar တစ်ချက် ခြားပေးရမည် (ဥပမာ — "အောင်မေတ္တာ ရပ်ကွက်") (Single space required before suffix)`;
    }
    if (/\s{2,}(ရပ်ကွက်|ရွာ|အုပ်စု)$/.test(seg)) {
      return `အမည်နှင့် "ရပ်ကွက် / ရွာ / အုပ်စု" ကြားတွင် Space bar တစ်ချက်တည်းသာ ခြားရပါမည် (Only a single space allowed before suffix)`;
    }
    const suffixMatch = seg.match(/^(.+) (ရပ်ကွက်|ရွာ|အုပ်စု)$/);
    if (!suffixMatch || !suffixMatch[1].trim()) {
      return `"${seg}" သည် " ရပ်ကွက်" ၊ " ရွာ" ၊ " အုပ်စု" ဖြင့် အဆုံးသတ်ရမည် သို့မဟုတ် နံပါတ်တပ် ရပ်ကွက်ပုံစံ "ရပ်ကွက်(၁)" ဖြစ်ရမည် — ဥပမာ "အောင်မေတ္တာ ရပ်ကွက်" ၊ "ရပ်ကွက်(၃)" ၊ "အောင်ချမ်းသာ ရွာ" ၊ "အောင်မင်္ဂလာ အုပ်စု" (Each segment must end with " ရပ်ကွက်", " ရွာ", or " အုပ်စု", or use numbered ward format like "ရပ်ကွက်(၃)")`;
    }
  }
  return null;
};

export const checkGenderNamePrefixWarning = (name, gender) => {
  const n = cleanText(name);
  const g = cleanText(gender);
  if (!n || !g) return null;

  if (g === 'မ' && MALE_NAME_PREFIXES.some((p) => n.startsWith(p))) {
    return `အမည် "${n}" သည် အမျိုးသားအမည်ရှေ့ဆက်ဖြင့် စတင်သော်လည်း ကျား/မ အကွက်တွင် "${g}" ဖြစ်နေပါသည် — မှန်ကန်မှု ရှိ/မရှိ ပြန်လည်စစ်ဆေးပါ (Name prefix suggests male, but gender is "မ")`;
  }

  const isFemalePrefix =
    FEMALE_NAME_PREFIXES.some((p) => n.startsWith(p)) ||
    (n.startsWith('မ') && !MALE_MA_EXCEPTIONS.some((ex) => n.startsWith(ex)));
  if ((g === 'က' || g === 'ကျား') && isFemalePrefix) {
    return `အမည် "${n}" သည် အမျိုးသမီးအမည်ရှေ့ဆက်ဖြင့် စတင်သော်လည်း ကျား/မ အကွက်တွင် "${g}" ဖြစ်နေပါသည် — မှန်ကန်မှု ရှိ/မရှိ ပြန်လည်စစ်ဆေးပါ (Name prefix suggests female, but gender is "${g}")`;
  }

  return null;
};
