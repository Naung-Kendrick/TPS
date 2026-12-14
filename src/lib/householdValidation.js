/**
 * Shared validation, normalization, Myanmar orthography, Zawgyi detection, and
 * official lookup dictionaries for TPS (aligned with HDC-main/Rule.md while
 * preserving TPS auto-normalization and security baselines).
 */
import { unsanitizeImportedCell } from './exportSanitize.js';

// ── Text & Digit Normalizers ──────────────────────────────────────────────────

export const normalizeWhitespace = (text) => {
  if (text === null || text === undefined) return '';
  let s = String(unsanitizeImportedCell(text));
  s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');
  s = s.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
  s = s.replace(/\s+/g, ' ');
  return s.trim();
};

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
  if (!text) return text;
  return String(text).replace(/[0-9]/g, (ch) => '၀၁၂၃၄၅၆၇၈၉'[parseInt(ch, 10)]);
};

export const toMyanmarDigits = (val) => {
  if (val === null || val === undefined || val === '') return '';
  return arabicToMyanmarDigits(String(val));
};

export const cleanHouseNo = (val) => {
  if (val === null || val === undefined) return '';
  let s = normalizeWhitespace(String(val));
  if (/^\$\s*[0-9၀-၉]/.test(s)) {
    s = s.replace(/^\$\s*/, '');
    s = toMyanmarDigits(s);
  }
  return s;
};

export const PREVIOUS_ID_HEADER_ALIASES = [
  'Previous ID No.',
  'Previous ID No',
  'Previous ID',
  'Previous Id No.',
  'Previous Id No',
  'Previous Id',
];

export const getPreviousIdRawValue = (row) => {
  if (!row || typeof row !== 'object') return '';
  for (const alias of PREVIOUS_ID_HEADER_ALIASES) {
    if (row[alias] !== undefined && row[alias] !== null && String(row[alias]).trim() !== '') {
      return row[alias];
    }
  }
  return '';
};

export const normalizeTaangLandId = (text) => {
  if (text === null || text === undefined) return '';
  let s = String(text);
  s = s.replace(/[\u200B-\u200D\uFEFF\u00A0\s]/g, '');
  if (s === '') return '';
  s = s.replace(/[–—]/g, '-');
  if (/^[Nn][Oo]/.test(s)) {
    s = s.replace(/^[Nn][Oo][-.,;:|\\/_=#~]*/, 'No-');
  } else if (/^\d/.test(s)) {
    s = 'No-' + s;
  }
  return s;
};

export const normalizePreviousId = (text) => {
  if (text === null || text === undefined) return '';
  let s = String(text);
  s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');
  s = s.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
  s = s.replace(/\s*\/\s*/g, '/');
  s = s.replace(/\s*\(\s*/g, '(');
  s = s.replace(/\s*\)\s*/g, ')');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
};

export const normalizeDateOfBirth = (text) => {
  if (text === null || text === undefined) return '';
  let s = String(text).trim();
  if (s === '') return '';

  s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');
  s = s.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, ' ');
  s = s.replace(/\s+/g, '');
  s = s.replace(/[-\/．。။၊,]/g, '.');

  const parts = s.split('.');
  if (parts.length === 3 && parts.every((p) => /^\d+$/.test(myanmarToArabicDigits(p)))) {
    const [d, m, y] = parts;
    const padArabic = (v) => {
      const arabic = myanmarToArabicDigits(v);
      return arabic.length === 1 ? '0' + arabic : arabic;
    };
    const padArabicYear = (v) => {
      let arabic = myanmarToArabicDigits(v);
      if (arabic.length === 2) {
        const yr = parseInt(arabic, 10);
        arabic = String(yr >= 30 ? 1900 + yr : 2000 + yr);
      }
      return arabic;
    };
    return arabicToMyanmarDigits(`${padArabic(d)}.${padArabic(m)}.${padArabicYear(y)}`);
  }

  return arabicToMyanmarDigits(s);
};

export const validateDateOfBirth = (text) => {
  if (text === null || text === undefined) {
    return 'မွေးသက္ကရာဇ် ဖြည့်စွက်ရန် လိုအပ်ပါသည် (Date of Birth is required, format: dd.mm.yyyy)';
  }
  const raw = String(text).trim();
  if (raw === '' || raw === '-') {
    return 'မွေးသက္ကရာဇ် ဖြည့်စွက်ရန် လိုအပ်ပါသည် (Date of Birth is required, format: dd.mm.yyyy)';
  }

  const s = myanmarToArabicDigits(raw);
  const match = s.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (!match) {
    return `မွေးသက္ကရာဇ် "${text}" ပုံစံမမှန်ပါ။ စံပုံစံ - dd.mm.yyyy ဖြစ်ရမည် ဥပမာ - ၁၅.၀၆.၁၉၈၅ (Date of Birth "${text}" is incomplete or wrong format. Required: dd.mm.yyyy)`;
  }

  const day = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const year = parseInt(match[3], 10);
  const currentYear = new Date().getFullYear();

  if (month < 1 || month > 12) return `မွေးသက္ကရာဇ် "${text}" တွင် လအမှားဖြစ်နေသည် (Month must be 01-12)`;
  if (day < 1 || day > 31) return `မွေးသက္ကရာဇ် "${text}" တွင် ရက်အမှားဖြစ်နေသည် (Day must be 01-31)`;
  if (year < 1900 || year > currentYear) {
    return `မွေးသက္ကရာဇ် "${text}" တွင် ခုနှစ်အမှားဖြစ်နေသည် (Year must be 1900-${currentYear})`;
  }

  const dt = new Date(year, month - 1, day);
  if (dt.getFullYear() !== year || dt.getMonth() !== month - 1 || dt.getDate() !== day) {
    const daysInMonth = new Date(year, month, 0).getDate();
    const mmMonthNames = ['ဇန်နဝါရီ', 'ဖေဖော်ဝါရီ', 'မတ်', 'ဧပြီ', 'မေ', 'ဇွန်', 'ဇူလိုင်', 'သြဂုတ်', 'စက်တင်ဘာ', 'အောက်တိုဘာ', 'နိုဝင်ဘာ', 'ဒီဇင်ဘာ'];
    const enMonthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const mmDay = arabicToMyanmarDigits(String(day));
    const mmMax = arabicToMyanmarDigits(String(daysInMonth));
    return `မွေးသက္ကရာဇ် "${text}" — ${mmMonthNames[month - 1]}လတွင် ${mmDay} ရက်မရှိပါ၊ ထိုလတွင် ${mmMax} ရက်သာ ရှိပါသည် (${enMonthNames[month - 1]} only has ${daysInMonth} days, not ${day})`;
  }

  return null;
};

// ── Auto-Correction & Location Helpers ────────────────────────────────────────

export const autoCorrectDistrict = (value) => {
  if (!value || typeof value !== 'string') return value;
  const str = value.trim();
  if (str === '') return str;
  const districtMatch = str.match(/^(.+?)ခရိုင်$/);
  if (districtMatch && !str.includes(' ခရိုင်')) {
    return `${districtMatch[1].trim()} ခရိုင်`;
  }
  return str;
};

export const autoCorrectTownship = (value) => {
  if (!value || typeof value !== 'string') return value;
  const str = value.trim();
  if (str === '') return str;
  const townshipMatch = str.match(/^(.+?)မြို့နယ်$/);
  if (townshipMatch && !str.includes(' မြို့နယ်')) {
    return `${townshipMatch[1].trim()} မြို့နယ်`;
  }
  return str;
};

export const autoCorrectWardVillageGroup = (value) => {
  if (!value || typeof value !== 'string') return value;
  const str = value.trim();
  if (str === '') return str;

  const wardMatch = str.match(/^(.+?)ရပ်ကွက်$/);
  if (wardMatch && !str.includes(' ရပ်ကွက်')) {
    return `${wardMatch[1].trim()} ရပ်ကွက်`;
  }
  const villageMatch = str.match(/^(.+?)ရွာ$/);
  if (villageMatch && !str.includes(' ရွာ') && str !== 'ရွာ') {
    return `${villageMatch[1].trim()} ရွာ`;
  }
  const groupMatch = str.match(/^(.+?)အုပ်စု$/);
  if (groupMatch && !str.includes(' အုပ်စု')) {
    return `${groupMatch[1].trim()} အုပ်စု`;
  }
  return str;
};

export const detectWardVillageGroupType = (value) => {
  if (!value || typeof value !== 'string') return 'unknown';
  const str = value.trim();
  if (str === '') return 'unknown';
  if (str.includes('ရပ်ကွက်')) return 'ward';
  if (str.includes('အုပ်စု')) return 'group';
  if (str.includes('ရွာ')) return 'village';
  return 'unknown';
};

export const getWardVillageGroupTypes = (value) => {
  if (!value || typeof value !== 'string') return ['unknown'];
  const parts = value.split(/[,၊]/).map((p) => p.trim()).filter((p) => p !== '');
  if (parts.length === 0) return ['unknown'];
  const types = parts.map((part) => detectWardVillageGroupType(autoCorrectWardVillageGroup(part)));
  return [...new Set(types.filter((t) => t !== 'unknown'))];
};

export const normalizeHouseholdNo = (value) => {
  if (!value) return value;
  return String(value).replace(/\s*-\s*/g, '-').trim();
};

export const formatHouseholdNo = (value) => {
  if (!value) return value;
  let v = String(value).replace(/\s*-\s*/g, '-');
  v = v.replace(/-/g, ' - ');
  v = v.replace(/  +/g, ' ').trim();
  return v;
};

// ── Official Dictionaries (Rule.md Sections 2, 4.8, 5, 6) ─────────────────────

export const DICTS = {
  genders: ['ကျား', 'မ'],
  religions: [
    'ဗုဒ္ဓဘာသာ',
    'ခရစ်ယာန်',
    'အစ္စလာမ်',
    'ဟိန္ဒူ',
    'နတ်ကိုးကွယ်',
  ],
  // 196 entries from Rule.md Section 5 (`ခမီ` shared across Chin & Rakhine)
  nationalities: [
    'တအာင်း', 'တရုတ်', 'ကုလား', 'ပြည်နယ်ခြားသား', 'မုန်းဝန်း', 'မုန်းဝန်း (ဗမာ)', 'မုန်းဝန်း(ဗမာ)',
    'ခိုလုံလီဆူ', 'ခိုလုံလီရှော', 'ဂေါ်ရခါး', 'နီပေါလ်', 'အိန္ဒိယ', 'ဘင်္ဂါလီ', 'ပါကစ္စတန်', 'ဘင်္ဂလားဒေ့ရှ်', 'ပန်ချာပီ',
    // 1. Kachin
    'ကချင်', 'တရုမ်း', 'ဒလောင်', 'ဂျိန်းဖော', 'ဂေါ်ရီ', 'ခခု', 'ဒူလင်း', 'မရူ (လော်ဝေါ်)', 'မရူ', 'လော်ဝေါ်',
    'ရဝမ်', 'လရှီ (လချိတ်)', 'လရှီ', 'လချိတ်', 'အဇီး (ဇိုင်ဝါး)', 'အဇီး', 'ဇိုင်ဝါး', 'လီဆူ',
    // 2. Kayah
    'ကယား', 'ဇယိမ်း', 'ကယန်း (ပဒေါင်)', 'ကယန်း', 'ပဒေါင်', 'ဂေခို', 'ဂေဘား', 'ပရဲ (ကယော)', 'ပရဲ', 'ကယော',
    'မနုမနော', 'ယင်းတလဲ', 'ယင်းဘော်',
    // 3. Kayin
    'ကရင်', 'ကရင်ဖြူ', 'ပလေကီး (ပလေချီး)', 'ပလေကီး', 'ပလေချီး', 'မွန်ကရင် (စာဖြူ)', 'မွန်ကရင်', 'စာဖြူ',
    'စကောကရင်', 'တလှေပွား', 'ပကူး', 'ဘွဲ', 'မောနေပွား', 'မိုးပွား', 'ရှူး (ပိုးကရင်)', 'ရှူး', 'ပိုးကရင်',
    // 4. Chin
    'ချင်း', 'မယ်တိုင် (ကသည်း)', 'မယ်တိုင်', 'ကသည်း', 'ဆလိုင်း', 'ကလင်တော (လူရှေ)', 'ကလင်တော', 'လူရှေ',
    'ခမီ', 'အဝခမီ', 'ခေါနိုး', 'ခေါင်စို', 'ခေါင်ဆိုင်ချင်း', 'ခွာဆင်းမ်', 'ခွန်လီ (ခေါ်) ဆင်မ်', 'ခွန်လီ', 'ဆင်မ်',
    'ဂန်တဲ့', 'ဂွေးတဲ', 'ငွန်း', 'ဆီစာန်', 'ဆင်တန်', 'ဆိုင်းဇန်', 'ဇာဟောင်', 'ဇိုတုံး', 'ဇိုဖေ', 'ဇို', 'ဇန်ညှပ်',
    'တပေါင်', 'တီးတိန် (တဲဒင်မ်)', 'တီးတိန်', 'တဲဒင်မ်', 'တေဇန်', 'တိုင်ချွန်း', 'သဒို', 'တောရ်', 'ဒင်မ်',
    'ဒိုင် (ယင်ဒူး)', 'ဒိုင်', 'ယင်ဒူး', 'နာဂ', 'တန်ဒူး', 'မာရင်', 'ပနမ်း', 'မကန်း', 'မတူ',
    'မီရမ် (ခေါ်) မရာ', 'မီရမ်', 'မရာ', 'မီအဲ', 'မွင်း', 'လူရှိုင်း (လူရှေ)', 'လူရှိုင်း', 'လေးမြို့', 'လင်တဲ',
    'လောက်ထူ', 'လိုင်', 'လိုင်ဇို', 'ဝါကင်းမ် (မရို)', 'ဝါကင်းမ်', 'မရို', 'ဟွာလ်ငို', 'အနူး', 'အနန်',
    'အူပူ', 'လျင်းတု', 'အရှိုချင်း (မြေပြန့်)', 'အရှိုချင်း', 'ရောင်ထု',
    // 5. Bamar
    'ဗမာ', 'ထားဝယ်', 'မြိတ်', 'ယော', 'ရဘိန်း', 'ကဒူး', 'ကနန်း', 'ဆလုံ', 'ဖွန်း (ဖုန်း)', 'ဖွန်း', 'ဖုန်း',
    // 6. Mon
    'မွန်',
    // 7. Rakhine
    'ရခိုင်', 'ကမန်', 'ဒိုင်းနက်', 'မရမာကြီး', 'မြို', 'သက်',
    // 8. Shan
    'ရှမ်း', 'ယွန်း (လာအို)', 'ယွန်း', 'လာအို', 'ကွီ', 'ဖျင်', 'ယောင်', 'ဓနော', 'ပလေး', 'အင်',
    'စုံ (ဆံ)', 'စုံ', 'ဆံ', 'ခမူ', 'ကော် (အခါအီကော)', 'ကော်', 'အခါအီကော', 'အခါ', 'အီကော',
    'ကိုးကန့်', 'ခန္တီးရှမ်း', 'ဂုံ (ခွန်)', 'ဂုံ', 'ခွန်', 'တောင်ရိုး', 'ဓနု', 'ပလောင်', 'မြောင်ဇီး',
    'ယင်းကျား', 'ယင်းနက်', 'ရှမ်းကလေး', 'ရှမ်းကြီး', 'လားဟူ', 'အင်းသား', 'အိုက်ဆွယ်',
    'ပအိုဝ်း (တောင်သူ)', 'ပအိုဝ်း', 'တောင်သူ', 'တိုင်းလွယ်', 'တိုင်းလျမ်', 'တိုင်းလုံ', 'တိုင်းလေ့',
    'မိုင်းသာ', 'မောရှမ်း', 'ဝ',
  ],
  // 234 official entries from Rule.md Section 6
  relationships: [
    // 1. Core Family & Descendants (16)
    'ဦးစီး', 'ဇနီး', 'ခင်ပွန်း', 'သား', 'သမီး', 'မြေး', 'မြစ်', 'ဖခင်', 'မိခင်', 'အဘိုး', 'အဘွား',
    'အစ်ကို', 'အစ်မ', 'ညီ', 'မောင်', 'ညီမ',
    // 2. Spouses of Descendants & Relatives (12)
    'ချွေးမ', 'သားမက်', 'မြေးချွေးမ', 'မြေးသားမက်', 'မြစ်ချွေးမ', 'မြစ်သားမက်',
    'မြေးချွေးမဝမ်းကွဲ', 'မြေးသားမက်ဝမ်းကွဲ', 'တူချွေးမ', 'တူသားမက်', 'တူချွေးမဝမ်းကွဲ', 'တူသားမက်ဝမ်းကွဲ',
    // 3. In-Laws (16)
    'ယောက္ခထီး', 'ယောက္ခမ', 'ပထွေးယောက္ခထီး', 'မိထွေးယောက္ခမ', 'ယောက်ဖ', 'ခယ်မ', 'မရီး', 'ညီမရီး',
    'ညီ၏ဇနီး', 'ခဲအို', 'မတ်', 'ညီမခင်ပွန်း', 'ယောင်းမ', 'မယားညီအစ်ကို', 'လင်ညီအစ်မ', 'ခမည်းခမက်',
    // 4. Aunts, Uncles, Nieces, Nephews & Cousins (20)
    'ဦးလေး', 'အဒေါ်', 'တူ', 'တူမ', 'ဝမ်းကွဲ', 'အစ်ကိုဝမ်းကွဲ', 'အစ်မဝမ်းကွဲ', 'ညီဝမ်းကွဲ',
    'မောင်ဝမ်းကွဲ', 'ညီမဝမ်းကွဲ', 'အစ်ကို နှစ်ဝမ်းကွဲ', 'အစ်ကို သုံးဝမ်းကွဲ', 'အစ်မ နှစ်ဝမ်းကွဲ',
    'အစ်မ သုံးဝမ်းကွဲ', 'ညီ နှစ်ဝမ်းကွဲ', 'ညီ သုံးဝမ်းကွဲ', 'မောင် နှစ်ဝမ်းကွဲ', 'မောင် သုံးဝမ်းကွဲ',
    'ညီမ နှစ်ဝမ်းကွဲ', 'ညီမ သုံးဝမ်းကွဲ',
    // 5. Adoptive Family (16)
    'မွေးစားဖခင်', 'မွေးစားမိခင်', 'မွေးစားသား', 'မွေးစားသမီး', 'မွေးစားအစ်ကို', 'မွေးစားအစ်မ',
    'မွေးစားညီ', 'မွေးစားမောင်', 'မွေးစားညီမ', 'မွေးစားမြေး', 'မွေးစားချွေးမ', 'မွေးစားသားမက်',
    'မွေးစားတူ', 'မွေးစားတူမ', 'မွေးစားအဘိုး', 'မွေးစားအဘွား',
    // 6. Step-Family (22)
    'ပထွေး', 'မိထွေး', 'မယားပါသား', 'မယားပါသမီး', 'မယားပါမြေး', 'မယားပါချွေးမ', 'မယားပါသားမက်',
    'လင်ပါသား', 'လင်ပါသမီး', 'လင်ပါမြေး', 'လင်ပါချွေးမ', 'လင်ပါသားမက်',
    'ပထွေးပါအစ်ကို', 'ပထွေးပါအစ်မ', 'ပထွေးပါညီ', 'ပထွေးပါမောင်', 'ပထွေးပါညီမ',
    'မိထွေးပါအစ်ကို', 'မိထွေးပါအစ်မ', 'မိထွေးပါညီ', 'မိထွေးပါမောင်', 'မိထွေးပါညီမ',
    // 7. Marriage Order (29)
    'ပ-အိမ်ထောင် ဇနီး', 'ပ-အိမ်ထောင် ခင်ပွန်း', 'ပ-အိမ်ထောင် သား', 'ပ-အိမ်ထောင် သမီး',
    'ပ-အိမ်ထောင် ချွေးမ', 'ပ-အိမ်ထောင် သားမက်', 'ပ-အိမ်ထောင် မြေး',
    'ပ-အိမ်ထောင် မယားပါသား', 'ပ-အိမ်ထောင် မယားပါသမီး', 'ပ-အိမ်ထောင် လင်ပါသား', 'ပ-အိမ်ထောင် လင်ပါသမီး',
    'ဒု-အိမ်ထောင် ဇနီး', 'ဒု-အိမ်ထောင် ခင်ပွန်း', 'ဒု-အိမ်ထောင် သား', 'ဒု-အိမ်ထောင် သမီး',
    'ဒု-အိမ်ထောင် ချွေးမ', 'ဒု-အိမ်ထောင် သားမက်', 'ဒု-အိမ်ထောင် မြေး',
    'ဒု-အိမ်ထောင် မယားပါသား', 'ဒု-အိမ်ထောင် မယားပါသမီး', 'ဒု-အိမ်ထောင် လင်ပါသား', 'ဒု-အိမ်ထောင် လင်ပါသမီး',
    'တ-အိမ်ထောင် ဇနီး', 'တ-အိမ်ထောင် ခင်ပွန်း', 'တ-အိမ်ထောင် သား', 'တ-အိမ်ထောင် သမီး',
    'တ-အိမ်ထောင် ချွေးမ', 'တ-အိမ်ထောင် သားမက်', 'တ-အိမ်ထောင် မြေး',
    // 8. Extended In-Law Relatives (65)
    'ချွေးမ၏ အစ်ကို', 'ချွေးမ၏ မောင်', 'ချွေးမ၏ အစ်မ', 'ချွေးမ၏ ညီမ', 'ချွေးမ၏ ဖခင်', 'ချွေးမ၏ မိခင်',
    'ချွေးမ၏ တူ', 'ချွေးမ၏ တူမ', 'ချွေးမ၏ ဦးလေး', 'ချွေးမ၏ အဒေါ်',
    'သားမက်၏ အစ်ကို', 'သားမက်၏ ညီ', 'သားမက်၏ အစ်မ', 'သားမက်၏ ညီမ', 'သားမက်၏ ဖခင်', 'သားမက်၏ မိခင်',
    'သားမက်၏ တူ', 'သားမက်၏ တူမ', 'သားမက်၏ ဦးလေး', 'သားမက်၏ အဒေါ်',
    'ယောက်ဖ၏ ဇနီး', 'မရီး၏ ခင်ပွန်း', 'ခယ်မ၏ ခင်ပွန်း', 'မတ်၏ ဇနီး', 'ယောင်းမ၏ ခင်ပွန်း',
    'ဇနီး၏ တူ', 'ဇနီး၏ တူမ', 'ခင်ပွန်း၏ တူ', 'ခင်ပွန်း၏ တူမ',
    'ဇနီး၏ ဦးလေး', 'ဇနီး၏ အဒေါ်', 'ခင်ပွန်း၏ ဦးလေး', 'ခင်ပွန်း၏ အဒေါ်',
    'ဇနီး၏ အဘိုး', 'ဇနီး၏ အဘွား', 'ခင်ပွန်း၏ အဘိုး', 'ခင်ပွန်း၏ အဘွား',
    'မရီး၏ မောင်', 'မရီး၏ အစ်ကို', 'မရီး၏ ညီမ', 'မရီး၏ အစ်မ', 'မရီး၏ ဖခင်', 'မရီး၏ မိခင်',
    'ခဲအို၏ ညီ', 'ခဲအို၏ အစ်ကို', 'ခဲအို၏ ညီမ', 'ခဲအို၏ အစ်မ', 'ခဲအို၏ ဖခင်', 'ခဲအို၏ မိခင်',
    'ယောင်းမ၏ အစ်ကို', 'ယောင်းမ၏ မောင်', 'ယောင်းမ၏ ညီမ', 'ယောင်းမ၏ အစ်မ',
    'မြေးချွေးမ၏ အစ်ကို', 'မြေးချွေးမ၏ မောင်', 'မြေးချွေးမ၏ အစ်မ', 'မြေးချွေးမ၏ ညီမ', 'မြေးချွေးမ၏ ဖခင်', 'မြေးချွေးမ၏ မိခင်',
    'မြေးသားမက်၏ အစ်ကို', 'မြေးသားမက်၏ ညီ', 'မြေးသားမက်၏ အစ်မ', 'မြေးသားမက်၏ ညီမ', 'မြေးသားမက်၏ ဖခင်', 'မြေးသားမက်၏ မိခင်',
    // 9. Half-Sibling Relatives (36)
    'မအေတူဖအေကွဲ အစ်ကို', 'မအေတူဖအေကွဲ အစ်မ', 'မအေတူဖအေကွဲ ညီ', 'မအေတူဖအေကွဲ မောင်', 'မအေတူဖအေကွဲ ညီမ',
    'ဖအေတူမအေကွဲ အစ်ကို', 'ဖအေတူမအေကွဲ အစ်မ', 'ဖအေတူမအေကွဲ ညီ', 'ဖအေတူမအေကွဲ မောင်', 'ဖအေတူမအေကွဲ ညီမ',
    'မအေတူဖအေကွဲ တူ', 'မအေတူဖအေကွဲ တူမ', 'ဖအေတူမအေကွဲ တူ', 'ဖအေတူမအေကွဲ တူမ',
    'မအေတူဖအေကွဲ မရီး', 'မအေတူဖအေကွဲ ယောင်းမ', 'မအေတူဖအေကွဲ ခဲအို', 'မအေတူဖအေကွဲ ယောက်ဖ',
    'ဖအေတူမအေကွဲ မရီး', 'ဖအေတူမအေကွဲ ယောင်းမ', 'ဖအေတူမအေကွဲ ခဲအို', 'ဖအေတူမအေကွဲ ယောက်ဖ',
    'မအေတူဖအေကွဲ ဦးလေး', 'မအေတူဖအေကွဲ ဘကြီး', 'မအေတူဖအေကွဲ ဘထွေး', 'မအေတူဖအေကွဲ ဦးရီး',
    'မအေတူဖအေကွဲ အဒေါ်', 'မအေတူဖအေကွဲ ကြီးတော်', 'မအေတူဖအေကွဲ ဒေါ်လေး',
    'ဖအေတူမအေကွဲ ဦးလေး', 'ဖအေတူမအေကွဲ ဘကြီး', 'ဖအေတူမအေကွဲ ဘထွေး', 'ဖအေတူမအေကွဲ ဦးရီး',
    'ဖအေတူမအေကွဲ အဒေါ်', 'ဖအေတူမအေကွဲ ကြီးတော်', 'ဖအေတူမအေကွဲ ဒေါ်လေး',
    // 10. Other (2)
    'အခြားဆွေမျိုး', 'မှီခို',
  ],
};

const RELIGIONS_SET = new Set(DICTS.religions);
const NATIONALITIES_SET = new Set(DICTS.nationalities);
const RELATIONSHIPS_SET = new Set(DICTS.relationships);

const NATIONALITY_ABBREVIATIONS = {
  'တအ': 'တအာင်း',
  'ကရ': 'ကရင်',
};

const RELATIONSHIP_HINTS = {
  'အိမ်ထောင်ဦးစီး': 'ဦးစီး',
  'အဖေ': 'ဖခင်',
  'အမေ': 'မိခင်',
  'အကို': 'အစ်ကို',
  'မမ': 'အစ်မ',
  'ဖိုးဖိုး': 'အဘိုး',
  'ဖွားဖွား': 'အဘွား',
};

// ── Fuzzy Suggestions & Syllable / Zawgyi Checks ──────────────────────────────

const MYANMAR_SYLLABLE_PAT = /[\u1000-\u1021\u1023-\u1027\u1029\u102A\u103F\u1040-\u1049\u104E](\u1039[\u1000-\u1021]|[\u103B-\u103E\u105A-\u105D])*\u103A?[\u1037\u1038]?/g;

const segmentSyllables = (text) => {
  if (!text) return [];
  return text.match(MYANMAR_SYLLABLE_PAT) || [];
};

const getLevenshteinDistance = (a, b) => {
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

const getSpellingSuggestion = (word, dict, maxDist = 2) => {
  if (!word || !dict || dict.length === 0) return null;
  let minDistance = maxDist + 1;
  let closestMatch = null;
  for (const entry of dict) {
    const dist = getLevenshteinDistance(word, entry);
    if (dist > 0 && dist < minDistance) {
      minDistance = dist;
      closestMatch = entry;
    }
  }
  return closestMatch;
};

/**
 * Detects legacy Zawgyi encoding patterns (Rule.md Section 3.1).
 */
export const isZawgyi = (text) => {
  if (!text || typeof text !== 'string') return false;
  if (/[\u1060-\u1097\u1033\u1034]/.test(text)) return true;
  if (/(?:^|[\s,.\-()\/0-9၀-၉])\u1031[\u1000-\u1021]/.test(text)) return true;
  if (/[\u103A\u1038\u1037\u1036\u102B\u102C\u102D\u102E\u102F\u1030\u1032]\u1031[\u1000-\u1021]/.test(text)) return true;
  if (/\u103A[\u102F\u1030]/.test(text)) return true;
  if (/[\u102F\u1030]\u103D/.test(text)) return true;
  if (/\u103E\u103D/.test(text)) return true;
  if (/\u1039[^\u1000-\u1021]|\u1039$/.test(text)) return true;
  if (/[\u1000-\u1021]\u104E/.test(text)) return true;
  return false;
};

const validateDiacriticOrdering = (syllable) => {
  if (!syllable) return null;
  const medials = 'ျြွှ';
  const vowels = 'ါာိီုူေဲ';
  const asat = '်';
  const tones = '့း';

  let maxMedialIdx = -1;
  let minVowelIdx = 999;
  let maxVowelIdx = -1;
  let asatIdx = -1;
  let minToneIdx = 999;

  for (let i = 0; i < syllable.length; i++) {
    const ch = syllable[i];
    if (medials.includes(ch)) maxMedialIdx = Math.max(maxMedialIdx, i);
    if (vowels.includes(ch)) {
      minVowelIdx = Math.min(minVowelIdx, i);
      maxVowelIdx = Math.max(maxVowelIdx, i);
    }
    if (ch === asat) asatIdx = i;
    if (tones.includes(ch)) minToneIdx = Math.min(minToneIdx, i);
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

// Columns exempt from the global [a-zA-Z0-9] prohibition (Rule.md Section 3.3)
const ENGLISH_ALLOWED_FIELDS = new Set(['taang_land_id_no', 'previous_id_no', 'house_no', 'occupation']);

/**
 * Validates Myanmar Unicode orthography, Zawgyi encoding, and script rules.
 */
export const validateMyanmarText = (text, fieldKey = null) => {
  if (!text || typeof text !== 'string') return null;
  const str = text.trim();
  if (str === '' || str === '-') return null;

  if (isZawgyi(str)) {
    return 'Zawgyi encoding detected — strict Myanmar Unicode (Pyidaungsu) is required';
  }

  if (fieldKey && !ENGLISH_ALLOWED_FIELDS.has(fieldKey) && /[a-zA-Z0-9]/.test(str)) {
    return 'English letters and Arabic digits (a-z, A-Z, 0-9) are not allowed in this Myanmar Unicode field';
  }

  // Personal names use lightweight validation (avoid false positives on ethnic names)
  if (fieldKey === 'name' || fieldKey === 'fathers_name' || fieldKey === 'mothers_name') {
    const syllablesCheck = segmentSyllables(str);
    for (const syl of syllablesCheck) {
      const eCount = (syl.match(/\u1031/g) || []).length;
      if (eCount > 1) {
        return `Syllable "${syl}" has duplicate ေ (${eCount} times) — check your input`;
      }
    }
    return null;
  }

  if (!/[\u1000-\u109F]/.test(str)) return null;

  const issues = [];

  // Duplicate diacritic/vowel check (Rule.md Section 3.4)
  if (/([\u102B-\u103E])\1/.test(str)) issues.push('Duplicate diacritic or vowel sign');
  if (/\u1031[^\u1000-\u102A\u1040-\u1049]*\u1031/.test(str)) issues.push('Multiple ေ in sequence');

  // Upper vowel clashes (differing among \u102D \u102E \u1036)
  const upperMatch = str.match(/([\u102D\u102E\u1036])([\u102D\u102E\u1036])/);
  if (upperMatch && upperMatch[1] !== upperMatch[2]) issues.push('Conflicting upper vowel marks');

  // Lower vowel clashes (differing among \u102F \u1030)
  const lowerMatch = str.match(/([\u102F\u1030])([\u102F\u1030])/);
  if (lowerMatch && lowerMatch[1] !== lowerMatch[2]) issues.push('Conflicting lower vowel marks');

  // Dependent vowels attached to independent vowels or ဦ
  if (/[\u1023\u1024\u1025\u1027\u1028\u1029\u102A][\u102B-\u103E]/.test(str) || /ဦ[\u102B-\u1037\u1039-\u103E]/.test(str)) {
    issues.push('Invalid dependent vowel attached to independent vowel');
  }

  // Kinzi consonant duplication
  if (/\u1004\u103A\u1039([\u1000-\u1021])\1/.test(str)) {
    issues.push('Duplicate consonant after kinzi stacking');
  }

  // Invalid virama (\u1039)
  if (/\u1039[^\u1000-\u1021]|\u1039$/.test(str)) {
    issues.push('Invalid stacking virama (္)');
  }

  const syllables = segmentSyllables(str);
  for (const syl of syllables) {
    const eCount = (syl.match(/\u1031/g) || []).length;
    if (eCount > 1) {
      issues.push(`Syllable "${syl}" has duplicate ေ (${eCount} times)`);
      break;
    }
    const orderingError = validateDiacriticOrdering(syl);
    if (orderingError) {
      issues.push(`Orthography Error in syllable "${syl}": ${orderingError}`);
    }
  }

  if (fieldKey && fieldKey !== 'occupation') {
    const myanmarSegments = str.split(/[\s,\-\/\.\(\)0-9၀-၉]+/);
    for (const seg of myanmarSegments) {
      if (/[\u1000-\u109F]/.test(seg) && /[a-zA-Z]/.test(seg)) {
        issues.push('Latin characters mixed with Myanmar');
        break;
      }
    }
  }

  return issues.length > 0 ? issues.join('; ') : null;
};

// ── Field-Level Validators (Rule.md Sections 4, 5, 6) ─────────────────────────

export const validateHouseholdNo = (value, { checkZawgyi = true } = {}) => {
  if (!value || typeof value !== 'string' || value.trim() === '') {
    return 'အိမ်ထောင်စုအမှတ် ဖြည့်စွက်ရန် လိုအပ်ပါသည် (Household No. is required)';
  }
  const str = value.trim();
  if (str === 'UNKNOWN' || str === 'UNKNOWN-1') {
    return 'အိမ်ထောင်စုအမှတ်သည် "UNKNOWN" မဖြစ်ရပါ (Household No. cannot be "UNKNOWN")';
  }
  if (checkZawgyi && isZawgyi(str)) {
    return 'Zawgyi encoding detected in Household No. — use Myanmar Unicode';
  }
  if (/[a-zA-Z0-9]/.test(str)) {
    return 'အိမ်ထောင်စုအမှတ်တွင် အင်္ဂလိပ်စာလုံးနှင့် ဂဏန်းများ မသုံးရပါ။ မြန်မာစာနှင့် မြန်မာဂဏန်း (၀-၉) သာ သုံးပါ (English letters and Arabic digits are not allowed)';
  }
  if (/[/.,၊]/.test(str)) {
    return 'အိမ်ထောင်စုအမှတ်တွင် /, ., , (သို့မဟုတ်) ၊ မသုံးရပါ။ ဟိုက်ဖင် (-) သာ သုံးရပါမည် (Separators like /, ., or , are not allowed. Use hyphen (-) only)';
  }
  if (/(ရပ်ကွက်|ရွာ|အုပ်စု)/.test(str)) {
    return 'အိမ်ထောင်စုအမှတ်တွင် "ရပ်ကွက်", "ရွာ", သို့မဟုတ် "အုပ်စု" စကားလုံးများ ထည့်မရေးရပါ (Do not include ward/village/group words in Household No.)';
  }
  const hhNoRegex = /^[\u1000-\u109F\s]+(?:\s*\([\u1000-\u109F၀-၉\s]+\))?\s*[-–—]\s*[၀-၉]+$/;
  if (!hhNoRegex.test(str)) {
    return 'အိမ်ထောင်စုအမှတ် ပုံစံမမှန်ပါ။ ဥပမာ - ကောင်းတပ်-၁ သို့မဟုတ် မိုင်းဘော်(၁)-၁ ဖြစ်ရမည် (Format must be like ကောင်းတပ်-၁ or မိုင်းဘော်(၁)-၁)';
  }
  return null;
};

export const normalizeGender = (value) => {
  if (!value || typeof value !== 'string') return '';
  const str = normalizeWhitespace(value);
  if (str === 'က') return 'ကျား';
  return str;
};

export const validateGender = (value, { checkZawgyi = true } = {}) => {
  const str = normalizeGender(value);
  if (!str) return 'ကျား/မ ဖြည့်စွက်ရန် လိုအပ်ပါသည် (Gender is required)';
  if (checkZawgyi && isZawgyi(str)) return 'Zawgyi encoding detected in Gender — use ကျား or မ in Myanmar Unicode';
  if (str !== 'ကျား' && str !== 'မ') {
    return `Gender "${str}" သည် "ကျား" သို့မဟုတ် "မ" သာ ဖြစ်ရမည် (Must be ကျား or မ)`;
  }
  return null;
};

export const validateTaangLandId = (value) => {
  if (!value || typeof value !== 'string' || value.trim() === '') return null;
  const str = value.trim();
  const normalized = str.replace(/[\u200B-\u200D\uFEFF\u00A0\s]/g, '').replace(/[–—]/g, '-');
  const numericPart = /^[Nn][Oo]/.test(normalized)
    ? normalized.replace(/^[Nn][Oo][-.,;:|\\/_=#~]*/, '')
    : normalized;

  if (!/^[0-9၀-၉]+$/.test(numericPart)) {
    return "Ta'ang Land ID No. တွင် ဂဏန်းများသာ ပါဝင်ရပါမည် (Ta'ang Land ID No. must contain digits only)";
  }
  if (numericPart.length <= 3) {
    return "Ta'ang Land ID No. ၏ ဂဏန်းအရေအတွက်သည် ၃ လုံးထက် ပိုရပါမည် (Ta'ang Land ID must have more than 3 digits)";
  }
  if (numericPart.length >= 20) {
    return "Ta'ang Land ID No. ၏ ဂဏန်းအရေအတွက်သည် ၂၀ လုံးထက် နည်းရပါမည် (Ta'ang Land ID must have less than 20 digits)";
  }
  return null;
};

const NRC_PATTERN = /^(?:[၁-၉]|၁[၀-၄])\/[\u1000-\u102A\u103B-\u103E]+\([\u1000-\u103E]+\)[၀-၉]{6}$/;
const PREFIX_ID_PATTERN = /^(?:[A-Z]{2,10}|[\u1000-\u102A]{2,10})-(?:[0-9]{4,8}|[၀-၉]{4,8})$/;
const LEGACY_ID_PATTERN = /^([A-Z]{1,2}\/)?[A-Z]{1,4}(\/[A-Z])?[-/ ]?[0-9]{4,6}(\(D\)|\/D)?$/;

export const validatePreviousId = (value, { checkZawgyi = true } = {}) => {
  if (!value || typeof value !== 'string') return null;
  const str = value.trim();
  if (str === '' || str === '-' || str.toUpperCase() === 'N/A' || str.toUpperCase() === 'NA' || str === 'မရှိ') {
    return null;
  }
  if (checkZawgyi && isZawgyi(str)) {
    return 'Zawgyi encoding detected in Previous ID No. — use Myanmar Unicode';
  }
  if (NRC_PATTERN.test(str) || PREFIX_ID_PATTERN.test(str) || LEGACY_ID_PATTERN.test(str)) {
    return null;
  }
  return `Previous ID No. "${str}" format is invalid (expected e.g. ၁၃/နမတ(နိုင်)၀၅၀၉၈၃, NTU-127191, or E/KME-292998)`;
};

export const validateWardVillageGroup = (value, { checkSpelling = true } = {}) => {
  if (!value || typeof value !== 'string' || value.trim() === '') return 'Value is required';
  const str = value.trim();
  if (checkSpelling && /(?:ရက်ကွက်|ရပ်ကွပ်|ကျေးရွာအုပ်စု|ရွာအုပ်စု|ကျေးရွာ)/.test(str)) {
    return 'စာလုံးပေါင်း/အသုံးအနှုန်း မှားယွင်းနေသည် — "ရပ်ကွက်", "ရွာ", "အုပ်စု" ဟုသာ ရေးပါ (Avoid ရက်ကွက်, ရပ်ကွပ်, ကျေးရွာ, ကျေးရွာအုပ်စု, ရွာအုပ်စု)';
  }
  const corrected = autoCorrectWardVillageGroup(str);
  const type = detectWardVillageGroupType(corrected);
  if (type === 'unknown') {
    return 'Must contain "ရပ်ကွက်" (Ward), "ရွာ" (Village), or "အုပ်စု" (Group)';
  }
  return null;
};

export const validateDistrict = (value, { checkSpelling = true } = {}) => {
  if (!value || typeof value !== 'string' || value.trim() === '') return null;
  const str = value.trim();
  if (checkSpelling && str.includes('ရူကော')) {
    return `ခရိုင် (District): "${str}" သည် စံသတ်မှတ်ချက်မဟုတ်ပါ — Did you mean "မန်တုံ ခရိုင်"?`;
  }
  if (!str.endsWith(' ခရိုင်')) {
    return `ခရိုင် (District): "${str}" — " ခရိုင်" ဟူသောစကားလုံးဖြင့် အဆုံးသတ်ရမည်။ ဥပမာ — "မန်တုံ ခရိုင်"`;
  }
  return null;
};

export const validateTownship = (value) => {
  if (!value || typeof value !== 'string' || value.trim() === '') return null;
  const str = value.trim();
  if (!str.endsWith(' မြို့နယ်')) {
    return `မြို့နယ် (Township): "${str}" — " မြို့နယ်" ဟူသောစကားလုံးဖြင့် အဆုံးသတ်ရမည်။ ဥပမာ — "နမ္မတူ မြို့နယ်"`;
  }
  return null;
};

export const validateSubmissionDate = (value, { checkZawgyi = true } = {}) => {
  if (!value || typeof value !== 'string' || value.trim() === '') return null;
  const str = value.trim();
  if (str === '-') return null;
  if (checkZawgyi && isZawgyi(str)) return 'Zawgyi encoding detected in Submission Date — use Myanmar Unicode';
  if (/[a-zA-Z0-9]/.test(str)) {
    return `Submission Date "${str}" must use Myanmar digits (၀-၉) and dots (e.g. ၁၀.၁၀.၂၀၂၆)`;
  }
  return null;
};

export const validateNationalityOrStatus = (value, label = 'Nationality') => {
  if (!value || typeof value !== 'string' || value.trim() === '') return null;
  const str = value.trim();
  if (/[+\-/:=]/.test(str)) {
    return `${label}: "${str}" — ဖခင်၏ လူမျိုးအတိုင်း လူမျိုးတစ်ခုတည်းသာ ဖြည့်သွင်းပါ (Single nationality only; combination symbols +, -, /, :, = are forbidden)`;
  }
  if (NATIONALITIES_SET.has(str)) return null;
  const abbrSugg = NATIONALITY_ABBREVIATIONS[str];
  if (abbrSugg) {
    return `${label}: "${str}" — abbreviations not allowed. Did you mean "${abbrSugg}"?`;
  }
  const sugg = getSpellingSuggestion(str, DICTS.nationalities, 2);
  return sugg
    ? `${label}: "${str}" is not in official list — Did you mean "${sugg}"?`
    : `${label}: "${str}" is not in the official nationality list`;
};

export const validateRelationship = (value) => {
  if (!value || typeof value !== 'string' || value.trim() === '') {
    return 'တော်စပ်ပုံ ဖြည့်စွက်ရန် လိုအပ်ပါသည် (Household Relationship is required)';
  }
  const str = value.trim();
  if (RELATIONSHIPS_SET.has(str)) return null;
  const mappedHint = RELATIONSHIP_HINTS[str];
  if (mappedHint) {
    return `Household Relationship: "${str}" — Did you mean "${mappedHint}"?`;
  }
  const sugg = getSpellingSuggestion(str, DICTS.relationships, 2);
  return sugg
    ? `Household Relationship: "${str}" is not a standard term — Did you mean "${sugg}"?`
    : `Household Relationship: "${str}" is not in the standard 234-term dictionary`;
};

export const validateReligious = (value) => {
  if (!value || typeof value !== 'string' || value.trim() === '') return null;
  const str = value.trim();
  if (RELIGIONS_SET.has(str)) return null;
  const sugg = getSpellingSuggestion(str, DICTS.religions, 2);
  return sugg
    ? `Religious: "${str}" — Did you mean "${sugg}"?`
    : `Religious: "${str}" must be one of: ${DICTS.religions.join(', ')}`;
};

// ── Unified Row Validation Helper ─────────────────────────────────────────────

/**
 * Validates all Rule.md fields on a normalized household member record.
 * Returns array of descriptive issue strings (empty array = valid).
 */
export const collectHouseholdMemberIssues = (
  row,
  { requireLocation = true, checkZawgyi = true, checkSpelling = true } = {}
) => {
  const issues = [];

  const hnError = validateHouseholdNo(row.household_no, { checkZawgyi });
  if (hnError) issues.push(hnError);

  const genderError = validateGender(row.gender, { checkZawgyi });
  if (genderError) issues.push(genderError);

  if (checkZawgyi || checkSpelling) {
    const myanmarFields = [
      { key: 'name', label: 'Name' },
      { key: 'fathers_name', label: "Father's Name" },
      { key: 'mothers_name', label: "Mother's Name" },
      { key: 'household_relationship', label: 'Household Relationship' },
      { key: 'occupation', label: 'Occupation' },
      { key: 'nationality', label: 'Nationality' },
      { key: 'religious', label: 'Religious' },
      { key: 'ward_village_group', label: 'Ward/Village/Group' },
      { key: 'township', label: 'Township' },
      { key: 'district', label: 'District' },
      { key: 'resident_status', label: 'Resident Status' },
      { key: 'house_no', label: 'House NO.' },
    ];
    for (const field of myanmarFields) {
      const issue = validateMyanmarText(row[field.key], field.key);
      if (issue) issues.push(`${field.label}: "${row[field.key]}" (${issue})`);
    }
  }

  const dobError = validateDateOfBirth(row.date_of_birth);
  if (dobError) issues.push(dobError);

  const subDateErr = validateSubmissionDate(row.submission_date, { checkZawgyi });
  if (subDateErr) issues.push(subDateErr);

  if (requireLocation || (row.ward_village_group && row.ward_village_group.trim() !== '')) {
    const wvgErr = validateWardVillageGroup(row.ward_village_group, { checkSpelling });
    if (wvgErr) issues.push(`Ward/Village/Group: ${wvgErr}`);
  }

  const distErr = validateDistrict(row.district, { checkSpelling });
  if (distErr) issues.push(distErr);

  const twnErr = validateTownship(row.township);
  if (twnErr) issues.push(twnErr);

  const prevIdErr = validatePreviousId(row.previous_id_no, { checkZawgyi });
  if (prevIdErr) issues.push(prevIdErr);

  const tlidErr = validateTaangLandId(row.taang_land_id_no);
  if (tlidErr) issues.push(`Ta'ang Land ID No.: ${tlidErr}`);

  if (checkSpelling) {
    const relErr = validateRelationship(row.household_relationship);
    if (relErr) issues.push(relErr);

    const natErr = validateNationalityOrStatus(row.nationality, 'Nationality');
    if (natErr) issues.push(natErr);

    const resErr = validateNationalityOrStatus(row.resident_status, 'Resident Status');
    if (resErr) issues.push(resErr);

    const religionErr = validateReligious(row.religious);
    if (religionErr) issues.push(religionErr);
  }

  return issues;
};
