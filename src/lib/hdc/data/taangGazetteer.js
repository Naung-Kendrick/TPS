import {
  cleanText,
  isDistinctLegitimatePair,
  stripLocationSuffix,
  toMyanmarSkeleton,
} from '../myanmarTextUtils.js';

// ============ OFFICIAL TA'ANG LAND ADMINISTRATIVE GAZETTEER ============
// Central reference for whole-file location spelling verification.
// Designed with zero false positives for unlisted remote villages:
//   - Exact matches in official lists pass immediately.
//   - Known typo aliases or tone/vowel-length skeleton collisions against an official
//     name are flagged as Hard Errors even when 100% of rows share the same typo.
//   - Legitimate unlisted village names that do not collide with any official name pass cleanly.

export const OFFICIAL_DISTRICTS = [
  'မန်တုံ ခရိုင်',
  'နမ့်ဆန် ခရိုင်',
  'ကျောက်မဲ ခရိုင်',
  'ကွတ်ခိုင် ခရိုင်',
  'နမ့်ခမ်း ခရိုင်',
  'မူဆယ် ခရိုင်',
  'လားရှိုး ခရိုင်',
  'မိုးကုတ် ခရိုင်',
  'မိုးမိတ် ခရိုင်',
  'သီပေါ ခရိုင်',
  'နောင်ချို ခရိုင်',
  'သိန္နီ ခရိုင်',
];

export const DISTRICT_TYPO_ALIASES = {
  'ရူကော ခရိုင်': 'မန်တုံ ခရိုင်',
  'ရူကော': 'မန်တုံ ခရိုင်',
  'မန်တုန် ခရိုင်': 'မန်တုံ ခရိုင်',
  'မန်တုံး ခရိုင်': 'မန်တုံ ခရိုင်',
  'နမ်ဆန် ခရိုင်': 'နမ့်ဆန် ခရိုင်',
  'နမ့်ဆမ် ခရိုင်': 'နမ့်ဆန် ခရိုင်',
  'ကျောက်မယ် ခရိုင်': 'ကျောက်မဲ ခရိုင်',
  'ကွတ်ခိုင်း ခရိုင်': 'ကွတ်ခိုင် ခရိုင်',
  'နမ်ခမ်း ခရိုင်': 'နမ့်ခမ်း ခရိုင်',
  'နမ့်ခမ် ခရိုင်': 'နမ့်ခမ်း ခရိုင်',
  'မူစယ် ခရိုင်': 'မူဆယ် ခရိုင်',
  'လားရှိူး ခရိုင်': 'လားရှိုး ခရိုင်',
  'မိုးကုပ် ခရိုင်': 'မိုးကုတ် ခရိုင်',
  'သီဘော ခရိုင်': 'သီပေါ ခရိုင်',
  'နောင်ချို့ ခရိုင်': 'နောင်ချို ခရိုင်',
  'သိန်နီ ခရိုင်': 'သိန္နီ ခရိုင်',
};

export const OFFICIAL_TOWNSHIPS = [
  'မန်တုံ မြို့နယ်',
  'နမ္မတူ မြို့နယ်',
  'နမ့်ဆန် မြို့နယ်',
  'ကျောက်မဲ မြို့နယ်',
  'ကွတ်ခိုင် မြို့နယ်',
  'နမ့်ခမ်း မြို့နယ်',
  'မူဆယ် မြို့နယ်',
  'လားရှိုး မြို့နယ်',
  'မိုးကုတ် မြို့နယ်',
  'မိုးမိတ် မြို့နယ်',
  'သီပေါ မြို့နယ်',
  'နောင်ချို မြို့နယ်',
  'သိန္နီ မြို့နယ်',
  'မိုင်းငေါ့ မြို့နယ်',
  'မိုင်းလုံ မြို့နယ်',
  'မိုင်းဝီး မြို့နယ်',
  'မိုင်းဘော် မြို့နယ်',
  'နမ့်ဖတ်ကာ မြို့နယ်',
  'တန့်ယန်း မြို့နယ်',
  'မဘိမ်း မြို့နယ်',
];

export const TOWNSHIP_TYPO_ALIASES = {
  'နမ္မတု မြို့နယ်': 'နမ္မတူ မြို့နယ်',
  'နမ်မတူ မြို့နယ်': 'နမ္မတူ မြို့နယ်',
  'နမ့်မတူ မြို့နယ်': 'နမ္မတူ မြို့နယ်',
  'မန်တုန် မြို့နယ်': 'မန်တုံ မြို့နယ်',
  'မန်တုံး မြို့နယ်': 'မန်တုံ မြို့နယ်',
  'နမ်ဆန် မြို့နယ်': 'နမ့်ဆန် မြို့နယ်',
  'နမ့်ဆမ် မြို့နယ်': 'နမ့်ဆန် မြို့နယ်',
  'ကျောက်မယ် မြို့နယ်': 'ကျောက်မဲ မြို့နယ်',
  'ကွတ်ခိုင်း မြို့နယ်': 'ကွတ်ခိုင် မြို့နယ်',
  'နမ်ခမ်း မြို့နယ်': 'နမ့်ခမ်း မြို့နယ်',
  'နမ့်ခမ် မြို့နယ်': 'နမ့်ခမ်း မြို့နယ်',
  'မူစယ် မြို့နယ်': 'မူဆယ် မြို့နယ်',
  'လားရှိူး မြို့နယ်': 'လားရှိုး မြို့နယ်',
  'မိုးကုပ် မြို့နယ်': 'မိုးကုတ် မြို့နယ်',
  'သီဘော မြို့နယ်': 'သီပေါ မြို့နယ်',
  'နောင်ချို့ မြို့နယ်': 'နောင်ချို မြို့နယ်',
  'သိန်နီ မြို့နယ်': 'သိန္နီ မြို့နယ်',
  'မိုင်းငေါ မြို့နယ်': 'မိုင်းငေါ့ မြို့နယ်',
  'မိုင်းလုံး မြို့နယ်': 'မိုင်းလုံ မြို့နယ်',
  'မိုင်းဝီ မြို့နယ်': 'မိုင်းဝီး မြို့နယ်',
  'မိုင်းဘော မြို့နယ်': 'မိုင်းဘော် မြို့နယ်',
};

// Canonical Ward, Village Group, and Village base names (without trailing ရပ်ကွက်/အုပ်စု/ရွာ)
export const OFFICIAL_LOCATIONS = {
  ward: [
    'အောင်မေတ္တာ',
    'အောင်မင်္ဂလာ',
    'အောင်ချမ်းသာ',
    'အေးချမ်းသာယာ',
    'ဟိုခို',
    'မိုင်းဘော်(၁)',
    'မိုင်းဘော်(၂)',
    'မန်တုံ',
    'နမ္မတူ',
    'ဘော်တွင်း',
    'ပန်ဟိုက်',
    'ပန်လုံ',
    'နမ့်ဆန်',
    'နမ့်ဖတ်ကာ',
    'ကွတ်ခိုင်',
    'ကျောက်မဲ',
    'နမ့်ခမ်း',
  ],
  group: [
    'ဟိုမန်း',
    'ဆိုက်ခေါင်',
    'ကောင်းတပ်',
    'ကောင်းခါး',
    'ကောင်းသာ',
    'မန်စံ',
    'မန်လီ',
    'မန်မိုင်',
    'မန်ပိန်း',
    'မန်ကောင်း',
    'ကုန်းဆာ',
    'အေးချမ်းသာယာ',
    'ပန်လုံ',
    'ပန်လော့',
    'မိုင်းယော်',
    'နားဆိုင်း',
    'လွယ်မွန်း',
    'ဟိုနား',
    'မိုင်းဘော်',
  ],
  village: [
    'ကောင်းတပ်',
    'ကောင်းခါး',
    'ကောင်းသာ',
    'ဆိုက်ခေါင်',
    'ဟိုမန်း',
    'မန်စံ',
    'မန်လီ',
    'မန်မိုင်',
    'မန်ပိန်း',
    'မန်ကောင်း',
    'ကုန်းဆာ',
    'ပန်လုံ',
    'ပန်လော့',
    'မိုင်းယော်',
    'နားဆိုင်း',
    'လွယ်မွန်း',
    'ဟိုနား',
    'အောင်ချမ်းသာ',
    'အေးချမ်းသာယာ',
  ],
};

// Explicit typo aliases for base location names (applies before skeleton matching)
export const LOCATION_BASE_TYPO_ALIASES = {
  'ဟိုမန်': 'ဟိုမန်း',
  'ဆိုက်ခေါင်း': 'ဆိုက်ခေါင်',
  'ကောင်းခါ': 'ကောင်းခါး',
  'မန်စန်': 'မန်စံ',
  'နားဆိုင်': 'နားဆိုင်း',
  'လွယ်မွန်': 'လွယ်မွန်း',
  'မန်တုန်': 'မန်တုံ',
  'နမ္မတု': 'နမ္မတူ',
  'နမ်ဆန်': 'နမ့်ဆန်',
  'ကုန်းသာ': 'ကုန်းဆာ',
  'ဘော်တွင့်': 'ဘော်တွင်း',
};

const SUFFIX_BY_TYPE = {
  ward: 'ရပ်ကွက်',
  group: 'အုပ်စု',
  village: 'ရွာ',
};

const OFFICIAL_DISTRICT_SET = new Set(OFFICIAL_DISTRICTS);
const OFFICIAL_TOWNSHIP_SET = new Set(OFFICIAL_TOWNSHIPS);

const buildSkeletonIndex = (baseList) => {
  const exactSet = new Set(baseList);
  const skelMap = new Map();
  for (const base of baseList) {
    const skel = toMyanmarSkeleton(base);
    if (!skel) continue;
    if (!skelMap.has(skel)) skelMap.set(skel, []);
    skelMap.get(skel).push(base);
  }
  return { exactSet, skelMap };
};

const LOCATION_INDEX = {
  ward: buildSkeletonIndex(OFFICIAL_LOCATIONS.ward),
  group: buildSkeletonIndex(OFFICIAL_LOCATIONS.group),
  village: buildSkeletonIndex(OFFICIAL_LOCATIONS.village),
};

const stripAdminSuffix = (val, suffix) =>
  cleanText(val).replace(new RegExp(`\\s+${suffix}$`), '').trim();

export const checkDistrictGazetteer = (district) => {
  const val = cleanText(district);
  if (!val) return null;
  if (OFFICIAL_DISTRICT_SET.has(val)) return null;

  if (DISTRICT_TYPO_ALIASES[val]) {
    const official = DISTRICT_TYPO_ALIASES[val];
    return `ခရိုင်အမည် "${val}" သည် စံစာရင်းနှင့် မကိုက်ညီပါ — "${official}" ကို ဆိုလိုပါသလား? (District "${val}" does not match official gazetteer; did you mean "${official}"?)`;
  }

  if (val.includes('ရူကော')) {
    return `ခရိုင်အမည် "${val}" သည် စံစာရင်းတွင် မပါဝင်ပါ — "မန်တုံ ခရိုင်" ကို ဆိုလိုပါသလား? (Did you mean "မန်တုံ ခရိုင်"?)`;
  }

  if (!val.endsWith(' ခရိုင်')) return null;

  const base = stripAdminSuffix(val, 'ခရိုင်');
  const baseSkel = toMyanmarSkeleton(base);
  for (const official of OFFICIAL_DISTRICTS) {
    const offBase = stripAdminSuffix(official, 'ခရိုင်');
    if (isDistinctLegitimatePair(base, offBase)) continue;
    if (baseSkel && baseSkel === toMyanmarSkeleton(offBase)) {
      return `ခရိုင်အမည် "${val}" သည် စံစာရင်းနှင့် စာလုံးပေါင်း ကွဲလွဲနေပါသည် — "${official}" ကို ဆိုလိုပါသလား? (Possible district typo "${val}"; official gazetteer spelling is "${official}")`;
    }
  }
  return null;
};

export const checkTownshipGazetteer = (township) => {
  const val = cleanText(township);
  if (!val) return null;
  if (OFFICIAL_TOWNSHIP_SET.has(val)) return null;

  if (TOWNSHIP_TYPO_ALIASES[val]) {
    const official = TOWNSHIP_TYPO_ALIASES[val];
    return `မြို့နယ်အမည် "${val}" သည် စံစာရင်းနှင့် မကိုက်ညီပါ — "${official}" ကို ဆိုလိုပါသလား? (Township "${val}" does not match official gazetteer; did you mean "${official}"?)`;
  }

  if (!val.endsWith(' မြို့နယ်')) return null;

  const base = stripAdminSuffix(val, 'မြို့နယ်');
  const baseSkel = toMyanmarSkeleton(base);
  for (const official of OFFICIAL_TOWNSHIPS) {
    const offBase = stripAdminSuffix(official, 'မြို့နယ်');
    if (isDistinctLegitimatePair(base, offBase)) continue;
    if (baseSkel && baseSkel === toMyanmarSkeleton(offBase)) {
      return `မြို့နယ်အမည် "${val}" သည် စံစာရင်းနှင့် စာလုံးပေါင်း ကွဲလွဲနေပါသည် — "${official}" ကို ဆိုလိုပါသလား? (Possible township typo "${val}"; official gazetteer spelling is "${official}")`;
    }
  }
  return null;
};

export const checkLocationSegmentGazetteer = (segment, segType) => {
  if (!segment || !LOCATION_INDEX[segType]) return null;
  const cleanedSeg = cleanText(segment);
  const suffix = SUFFIX_BY_TYPE[segType];
  if (!cleanedSeg.endsWith(` ${suffix}`)) return null;

  const base = stripLocationSuffix(cleanedSeg);
  if (!base) return null;

  const { exactSet, skelMap } = LOCATION_INDEX[segType];
  if (exactSet.has(base)) return null;

  // 1. Explicit typo alias match (only if target exists in this segment type or general alias)
  const aliasedBase = LOCATION_BASE_TYPO_ALIASES[base];
  if (aliasedBase && aliasedBase !== base) {
    const suggested = `${aliasedBase} ${suffix}`;
    return `တည်နေရာအမည် "${cleanedSeg}" သည် စံတည်နေရာစာရင်း (Gazetteer) နှင့် စာလုံးပေါင်း ကွဲလွဲနေပါသည် — "${suggested}" ကို ဆိုလိုပါသလား? (Possible whole-file location typo "${cleanedSeg}"; official gazetteer spelling is "${suggested}")`;
  }

  // 2. Tone/vowel-length skeleton match against official gazetteer entries of the same type
  const baseSkel = toMyanmarSkeleton(base);
  const candidates = skelMap.get(baseSkel) || [];
  for (const canonicalBase of candidates) {
    if (canonicalBase === base) return null;
    if (isDistinctLegitimatePair(base, canonicalBase)) continue;
    const suggested = `${canonicalBase} ${suffix}`;
    return `တည်နေရာအမည် "${cleanedSeg}" သည် စံတည်နေရာစာရင်း (Gazetteer) နှင့် စာလုံးပေါင်း ကွဲလွဲနေပါသည် — "${suggested}" ကို ဆိုလိုပါသလား? (Possible whole-file location typo "${cleanedSeg}"; official gazetteer spelling is "${suggested}")`;
  }

  return null;
};
