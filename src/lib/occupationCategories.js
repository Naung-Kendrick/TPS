// ISCO-style major-category grouping for occupations (display & print only).
// Raw `occupation` values in PostgreSQL/Supabase are never modified.

export const CATEGORY_BLANK = 'မဖော်ပြထား';
export const CATEGORY_REVIEW = 'စိစစ်ရန် (အလုပ်အကိုင်မဟုတ်/မပြည့်စုံ)';
export const CATEGORY_CASUAL = 'ကျပန်း/နေ့စား/ကုန်တင်ချ';
export const CATEGORY_DEPENDENT = 'မှီခို/ပင်စင်စား';
export const CATEGORY_RELIGIOUS = 'သာသနာ့/ဘာသာရေး';
export const CATEGORY_HEALTH = 'ကျန်းမာရေး';
export const CATEGORY_STUDENT = 'ကျောင်းသား/သူ';
export const CATEGORY_EDUCATION = 'ပညာရေး';
export const CATEGORY_TRANSPORT = 'ပို့ဆောင်ရေး/ယာဉ်လုပ်ငန်း';
export const CATEGORY_TRADES = 'လက်မှု/ဆောက်လုပ်/စက်မှု/ပြုပြင်ရေး';
export const CATEGORY_SERVICES = 'ဝန်ဆောင်မှု/အလှပြင်/အခြားပညာရှင်';
export const CATEGORY_STAFF = 'ဌာန/ကုမ္ပဏီ/NGO ဝန်ထမ်း';
export const CATEGORY_AGRICULTURE = 'စိုက်ပျိုး/မွေးမြူရေး';
export const CATEGORY_COMMERCE = 'ကုန်သွယ်/ရောင်းဝယ်';
export const CATEGORY_OTHER = 'အခြား';

const NON_OCCUPATION_EXACT = new Set([
  'သား',
  'သမီး',
  'ဇနီး',
  'ဦးစီး',
  'ကိုးကန့်',
  'မ',
  'တေ',
  'တောင်',
]);

const EDUCATION_EXACT = new Set([
  'ဆရာ',
  'ဆရာမ',
]);

const CASUAL_EXACT = new Set([
  'ကုန်တင်ကုန်ချ',
  'ကုန်တင်ချ',
  'ကျပန်း',
  'နေ့စား',
  'အလုပ်သမား',
]);

const DEPENDENT_KEYWORDS = [
  'မှီခို',
  'ပင်စင်',
  'အငြိမ်းစား',
  'ငြိမ်း',
  'အိမ်ရှင်မ',
  'ကလေး',
  'မသန်စွမ်း',
  'အလုပ်မရှိ',
  'dependent',
  'housewife',
  'retired',
  'pension',
  'unemployed',
];

const RELIGIOUS_KEYWORDS = [
  'သာသနာ',
  'ဓမ္မ',
  'အမှုဓမ္မ',
  'အမှုတော်',
  'ဘုန်းကြီး',
  'သီလရှင်',
  'သင်းအုပ်',
  'ပန်းဒကာ',
  'ရဟန်း',
];

// Do NOT include bare 'ဆေး' here (so ဆေးသုတ်, ဆေးဆိုင်, ဆေးကုမ္ပဏီဝန်ထမ်း stay in their sectors)
const HEALTH_KEYWORDS = [
  'ဆရာဝန်',
  'သူနာပြု',
  'ကျန်းမာရေး',
  'သားဖွား',
  'ဓာတ်ခွဲ',
  'တိုင်းရင်းဆေး',
  'doctor',
  'nurse',
  'medic',
  'pharmacist',
  'dentist',
  'health',
];

const STUDENT_KEYWORDS = [
  'ကျောင်းသား',
  'ကျောင်းသူ',
  'ကျောင်သား',
  'ကျောင်သူ',
  'ကျောင်းသာ',
  'ကျော်ငးသူ',
  'ကျော်ငးသား',
  'ကျာင်းသူ',
  'ကျေင်းသူ',
  'တက္ကသိုလ်',
  'ပညာသင်',
  'student',
];

// Do NOT include bare 'ဆရာ' here (standalone ဆရာ/ဆရာမ handled by EDUCATION_EXACT)
const EDUCATION_KEYWORDS = [
  'ကျောင်းဆရာ',
  'စာသင်ဆရာ',
  'စာပေဆရာ',
  'မူကြိုဆရာ',
  'ကျူရှင်ဆရာ',
  'ကထိက',
  'ကျောင်းအုပ်',
  'ပညာရေး',
  'ပညာရေ',
  'ပညာေ',
  'ကွန်ပျူတာနည်းပြ',
  'ကျောင်းစောင့်',
  'teacher',
  'lecturer',
  'professor',
  'tutor',
];

const TRANSPORT_KEYWORDS = [
  'ယာဉ်မောင်း',
  'ယာဉ်မောင်',
  'ယာဉ်လုပ်ငန်း',
  'ကားမောင်း',
  'ကယ်ရီ',
  'စပယ်ယာ',
  'ဒရိုင်ဘာ',
  'ကားဂိတ်စာရေး',
  'ဂိတ်စာရေး',
  'သင်္ဘောသား',
  'driver',
  'delivery',
  'transport',
  'logistics',
];

const TRADES_KEYWORDS = [
  'ပန်းရံ',
  'လက်သမား',
  'ပန်းပဲ',
  'ပန်းတိမ်',
  'သံပန်း',
  'စက်ချုပ်',
  'စက်ချု',
  'အပ်ချုပ်',
  'ဝပ်ရှော့',
  'စက်ပြင်',
  'ဆိုင်ကယ်ပြင်',
  'စက်ဘီးပြင်',
  'ဖုန်းပြင်',
  'ဖုန်းပြုပြင်',
  'နာရီပြင်',
  'နာရီပြုပြင်',
  'ကားဘော်ဒီ',
  'ကားဆေးဘော်ဒီ',
  'ကားအလှဆင်',
  'ဆောက်လုပ်',
  'ဆောက်ရေး',
  'ဆောင်လုပ်ရေး',
  'ဝါယာရိန်း',
  'ဝရိန်',
  'ဆေးသုတ်',
  'အလူမီနီယံ',
  'အုတ်ရိုက်',
  'တွင်းခုံ',
  'လမ်းလုပ်သား',
  'ဓာတ်ငွေ့ပိုက်လိုင်း',
  'ပိုက်လိုင်း',
  'စက်မောင်း',
  'စက်မှု',
  'ဆန်စက်',
  'ကျောက်တူး',
  'သတ္တု',
  'ပုံနှိပ်',
  'လျှပ်စစ်ပစ္စည်းပြင်',
  'လျှပ်စစ်ပစ္စည်းပြုပြင်',
  'လျှပ်စစ်ပြုပြင်',
  'ရေဆေးခုံ',
  'mechanic',
  'tailor',
  'carpenter',
  'construction',
  'factory',
  'electrician',
];

const SERVICES_KEYWORDS = [
  'ဆံသ',
  'ဆံပင်ညှပ်',
  'အလှပြင်',
  'စားဖိုမှူး',
  'ဟိုတယ်',
  'တည်းခိုခန်း',
  'စကားပြန်',
  'ဒီဇိုင်နာ',
  'ဓာတ်ပုံ',
  'သတင်းထောက်',
  'အနုပညာ',
  'အားကစားနည်းပြ',
  'ကျူခုံ',
];

// Short ASCII acronyms checked with word-safe boundaries to avoid false matches (e.g. 'ep' in 'shopkeeper')
const STAFF_SHORT_ASCII_TOKENS = ['ngo', 'ingo', 'cso', 'tsyu', 'ep'];

const STAFF_KEYWORDS = [
  'ကုမ္ပဏီ',
  'ဝန်ထမ်း',
  'ဝန်ထမ်',
  'ဌာန',
  'စည်ပင်',
  'လျှပ်စစ်',
  'အရာရှိ',
  'စာရေး',
  'စာရင်းကိုင်',
  'ဘဏ်',
  'အင်ဂျင်နီယာ',
  'အုပ်ချုပ်ရေးမှူး',
  'ရပ်ကွက်မှူး',
  'သမအမှုဆောင်',
  'မြို့နယ်သမ',
  'သစ်တော',
  'ပစ္စည်းထိမ်း',
  'ဥပဒေ',
  'software',
  'developer',
  'accountant',
  'manager',
  'staff',
  'office',
  'engineer',
];

// Do NOT include bare 'ယာ' here
const AGRICULTURE_KEYWORDS = [
  'တောင်သူ',
  'တောင်ယာ',
  'လယ်ယာ',
  'လယ်',
  'လက်ဖက်',
  'ခြံလုပ်ငန်း',
  'ခြံစိုက်',
  'စိုက်ပျိုး',
  'စိုက်က်ပျိုး',
  'မွေးမြူ',
  'ဥယျာဉ်',
  'ရော်ဘာ',
  'ပြောင်း',
  'နို့လုပ်ငန်း',
  'ဝက်ကန်ထရိုက်',
  'farmer',
  'agriculture',
];

const COMMERCE_KEYWORDS = [
  'ရောင်းဝယ်',
  'ရောင်ဝယ်',
  'ဈေးရောင်း',
  'ဈေးသည်',
  'ကုန်သည်',
  'ဆေးဆိုင်',
  'အပေါင်ဆိုင်',
  'ဆိုင်',
  'ရောင်း',
  'ဝယ်',
  'ကုန်စုံ',
  'ပွဲစား',
  'လုပ်ငန်းရှင်',
  'merchant',
  'shop',
  'business',
  'sales',
];

const SPELLING_REPLACEMENTS = [
  // Visual-order leading ေ fixes
  [/ေကျာင်း/g, 'ကျောင်း'],
  [/ေရာင်း/g, 'ရောင်း'],
  [/ေတာင်/g, 'တောင်'],
  // Observed spelling variants
  [/ဓါတ်/g, 'ဓာတ်'],
  [/အုပ်ချူပ်/g, 'အုပ်ချုပ်'],
  [/ကျူပ်|ချူပ်/g, 'ချုပ်'],
  [/ပျိူး/g, 'ပျိုး'],
  [/မြူး/g, 'မြူ'],
  [/ဝန်းထမ်း|ဝန်ခမ်း/g, 'ဝန်ထမ်း'],
  [/ကုမ္မဏီ|ကုပ္မဏီ/g, 'ကုမ္ပဏီ'],
  [/သံဗန်း/g, 'သံပန်း'],
  [/ပန်းထိမ်/g, 'ပန်းတိမ်'],
  [/ပန်ရံ/g, 'ပန်းရံ'],
  [/ဝပ်လျော့/g, 'ဝပ်ရှော့'],
  [/ဆိုက်ကယ်/g, 'ဆိုင်ကယ်'],
  [/စဉ်ပင်/g, 'စည်ပင်'],
  [/စပါယ်ယာ/g, 'စပယ်ယာ'],
  [/ကျောက်တုး/g, 'ကျောက်တူး'],
  [/ပင်စင်း/g, 'ပင်စင်'],
  [/မှိခို/g, 'မှီခို'],
  [/ပိုက်လှိုင်း/g, 'ပိုက်လိုင်း'],
  [/အမှု့/g, 'အမှု'],
  [/အမူတော်/g, 'အမှုတော်'],
];

const hasAnyKeyword = (text, keywords) => keywords.some((kw) => text.includes(kw));

const hasWordSafeAsciiToken = (raw, norm, tokens) => {
  if (tokens.includes(norm)) return true;
  if (typeof raw !== 'string') return false;
  // Collapse dots inside dotted acronyms (e.g. 'N.G.O' -> 'ngo') while keeping word boundaries
  const boundaryText = raw
    .toLowerCase()
    .replace(/[\u200b\u200c\u200d\ufeff]/g, '')
    .replace(/(?<=[a-z])\.(?=[a-z])/g, '');
  return tokens.some((tok) => new RegExp(`(?:^|[^a-z])${tok}(?:$|[^a-z])`).test(boundaryText));
};

/**
 * Normalize raw occupation text for keyword classification.
 */
export const normalizeOccupationText = (raw) => {
  if (typeof raw !== 'string') return '';
  let text = raw
    .trim()
    .toLowerCase()
    .replace(/[\s.'"`,\-/()\u200b\u200c\u200d\ufeff\u1040]+/g, '');

  if (!text) return '';

  for (const [pattern, replacement] of SPELLING_REPLACEMENTS) {
    text = text.replace(pattern, replacement);
  }
  return text;
};

/**
 * Map a raw occupation string to an ISCO-style major display category
 * using strict ordered rules (specific before generic).
 */
export const mapOccupationToCategory = (raw) => {
  const norm = normalizeOccupationText(raw);

  // 1. Empty / blank
  if (!norm) return CATEGORY_BLANK;

  // 2. Exact-match non-occupation / corrupt entries
  if (NON_OCCUPATION_EXACT.has(norm) || norm.length <= 1) {
    return CATEGORY_REVIEW;
  }

  // 3. Exact-match standalone terms
  if (EDUCATION_EXACT.has(norm)) return CATEGORY_EDUCATION;
  if (CASUAL_EXACT.has(norm)) return CATEGORY_CASUAL;

  // 4. Dependents / retired (must run BEFORE sector rules)
  if (hasAnyKeyword(norm, DEPENDENT_KEYWORDS)) return CATEGORY_DEPENDENT;

  // 5. Religious (must run BEFORE staff / education)
  if (hasAnyKeyword(norm, RELIGIOUS_KEYWORDS)) return CATEGORY_RELIGIOUS;

  // 6. Health
  if (hasAnyKeyword(norm, HEALTH_KEYWORDS)) return CATEGORY_HEALTH;

  // 7. Students
  if (hasAnyKeyword(norm, STUDENT_KEYWORDS)) return CATEGORY_STUDENT;

  // 8. Education
  if (hasAnyKeyword(norm, EDUCATION_KEYWORDS)) return CATEGORY_EDUCATION;

  // 9. Transport (must run BEFORE agriculture and trade)
  if (hasAnyKeyword(norm, TRANSPORT_KEYWORDS)) return CATEGORY_TRANSPORT;

  // 10. Craft / construction / industrial / repair (must run BEFORE trade)
  if (hasAnyKeyword(norm, TRADES_KEYWORDS)) return CATEGORY_TRADES;

  // 11. Personal services / beauty / other professionals (must run BEFORE trade)
  if (hasAnyKeyword(norm, SERVICES_KEYWORDS)) return CATEGORY_SERVICES;

  // 12. Government / company / NGO staff
  if (
    hasWordSafeAsciiToken(raw, norm, STAFF_SHORT_ASCII_TOKENS) ||
    hasAnyKeyword(norm, STAFF_KEYWORDS)
  ) {
    return CATEGORY_STAFF;
  }

  // 13. Agriculture & livestock
  if (hasAnyKeyword(norm, AGRICULTURE_KEYWORDS)) return CATEGORY_AGRICULTURE;

  // 14. Trade / commerce
  if (hasAnyKeyword(norm, COMMERCE_KEYWORDS)) return CATEGORY_COMMERCE;

  // 15. Fallback
  return CATEGORY_OTHER;
};

/**
 * Aggregate raw occupation counts into ISCO-style major categories,
 * preserving exact raw strings and counts in `details`.
 * Returns [{ label, count, details: [{ label, count }] }] sorted descending by count.
 */
export const groupOccupationsByCategory = (allOccupations, occCounts) => {
  const countsMap = occCounts && typeof occCounts === 'object' ? occCounts : {};
  const keys = Array.isArray(allOccupations) && allOccupations.length > 0
    ? [...new Set(allOccupations)]
    : Object.keys(countsMap);

  const grouped = new Map();

  for (const raw of keys) {
    const count = Number(countsMap[raw] || 0);
    const category = mapOccupationToCategory(raw);
    let bucket = grouped.get(category);
    if (!bucket) {
      bucket = { label: category, count: 0, details: [] };
      grouped.set(category, bucket);
    }
    bucket.count += count;
    bucket.details.push({ label: raw, count });
  }

  return Array.from(grouped.values())
    .map((bucket) => ({
      ...bucket,
      details: bucket.details.sort((a, b) => b.count - a.count || String(a.label).localeCompare(String(b.label))),
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
};
