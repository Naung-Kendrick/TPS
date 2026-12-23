import {
  ADULT_LABOR_OCCUPATIONS,
  DEPENDENT_NON_ADULT_OCCUPATIONS,
  FieldLabels,
  MYANMAR_FIELDS,
  STANDARD_CSV_HEADERS,
} from './data/tpsDictionaries.js';
import {
  arabicToMyanmarDigits,
  cleanText,
  getLevenshteinDistance,
  isDistinctLegitimatePair,
  isZawgyi,
  myanmarToArabicDigits,
  resolveHeaderKey,
  stripLocationSuffix,
  toMyanmarSkeleton,
} from './myanmarTextUtils.js';
import {
  calculateExactAgeYears,
  checkGenderNamePrefixWarning,
  detectWardVillageGroupType,
  formatDateCellToMyanmar,
  getCanonicalTaangLandIdKey,
  isExcelFormulaError,
  normalizeDateOfBirth,
  normalizeOccupation,
  normalizePreviousIdForExport,
  parseAndValidateMyanmarDate,
  validateGender,
  validateGenderRelationshipConsistency,
  validateHouseholdNo,
  validateMyanmarText,
  validatePreviousId,
  validateTaangLandId,
  validateTaangLandIdDobMatch,
  validateWardVillageGroup,
} from './fieldValidators.js';
import {
  checkOccupationRow,
  detectIntraFileOccupationTypos,
} from './occupationSpellCheck.js';
import {
  checkDistrictGazetteer,
  checkLocationSegmentGazetteer,
  checkTownshipGazetteer,
} from './data/taangGazetteer.js';

// Re-export modular helpers so existing imports from tpsValidation.js remain 100% compatible
export {
  DICTS,
  STANDARD_CSV_HEADERS,
  ExcelHeaderMap,
  MYANMAR_FIELDS,
  FieldLabels,
  EXCEL_FORMULA_ERROR_REGEX,
} from './data/tpsDictionaries.js';

export {
  isZawgyi,
  normalizeMyanmarUnicode,
  ensureUnicode,
  deepEnsureUnicode,
  normalizeWhitespace,
  normalizeCommaList,
  myanmarToArabicDigits,
  arabicToMyanmarDigits,
  cleanText,
  stripLocationSuffix,
  toMyanmarSkeleton,
  isDistinctLegitimatePair,
  normalizeHeaderText,
  resolveHeaderKey,
} from './myanmarTextUtils.js';

export {
  isExcelFormulaError,
  normalizeHouseholdNo,
  normalizeTaangLandId,
  getCanonicalTaangLandIdKey,
  normalizePreviousId,
  normalizePreviousIdForExport,
  normalizeNationality,
  isAllowedEnglishOccupation,
  normalizeOccupation,
  normalizeDateOfBirth,
  formatDateCellToMyanmar,
  parseAndValidateMyanmarDate,
  validateDateOfBirth,
  validateSubmissionDate,
  calculateExactAgeYears,
  validateMyanmarText,
  autoCorrectDistrict,
  autoCorrectTownship,
  autoCorrectWardVillageGroup,
  formatHouseholdNo,
  validateHouseholdNo,
  validateTaangLandId,
  validateTaangLandIdDobMatch,
  validatePreviousId,
  detectWardVillageGroupType,
  validateGenderRelationshipConsistency,
  validateGender,
  validateWardVillageGroup,
  checkGenderNamePrefixWarning,
} from './fieldValidators.js';

export {
  OFFICIAL_DISTRICTS,
  OFFICIAL_TOWNSHIPS,
  OFFICIAL_LOCATIONS,
  DISTRICT_TYPO_ALIASES,
  TOWNSHIP_TYPO_ALIASES,
  LOCATION_BASE_TYPO_ALIASES,
  checkDistrictGazetteer,
  checkTownshipGazetteer,
  checkLocationSegmentGazetteer,
} from './data/taangGazetteer.js';

// ExcelJS parsing is provided by TPS's `src/lib/excelParser.js` (with HDC meta checks).

// ============ INTERNAL HELPERS ============

const colIndexToLetters = (colIdx) => {
  let n = colIdx + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters || 'A';
};

const encodeMergeRange = (m) => {
  if (typeof m === 'string') return m;
  if (m && m.s && m.e) {
    return `${colIndexToLetters(m.s.c)}${m.s.r + 1}:${colIndexToLetters(m.e.c)}${m.e.r + 1}`;
  }
  return String(m || '');
};

const mapToSortedCounts = (countMap) =>
  Array.from(countMap.entries())
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count);

// ============ CORE VALIDATION ENGINE ============

export const processData = (rawData, meta = {}) => {
  if (!rawData || rawData.length < 2) {
    throw new Error('ဖိုင်ထဲတွင် ဒေတာစာကြောင်းများ မရှိပါ (Excel file is empty or has no data rows)');
  }

  const headers = rawData[0].map((h) => String(h ?? '').trim());
  const rows = rawData.slice(1);

  const matchedKeys = new Set();
  const seenKeyHeaders = new Map();
  const unknownHeaders = [];
  headers.forEach((h) => {
    if (!h) return;
    const key = resolveHeaderKey(h);
    if (key) {
      matchedKeys.add(key);
      if (!seenKeyHeaders.has(key)) seenKeyHeaders.set(key, []);
      seenKeyHeaders.get(key).push(h);
    } else {
      unknownHeaders.push(h);
    }
  });

  const duplicateHeaders = Array.from(seenKeyHeaders.entries())
    .filter(([, list]) => list.length > 1)
    .map(([key, list]) => ({ key, headers: list }));

  const requiredStandardKeys = [
    'household_no',
    'name',
    'date_of_birth',
    'gender',
    'household_relationship',
    'nationality',
    'resident_status',
    'religious',
    'ward_village_group',
    'township',
    'district',
  ];
  const missingStandardHeaders = requiredStandardKeys.filter((k) => !matchedKeys.has(k));

  let currentHouseholdNo = '';
  let currentWard = '';
  let currentTownship = '';
  let currentDistrict = '';

  const errorByRow = new Map();
  const validRowByRow = new Map();
  const warnings = [];
  const pendingRowOccErrors = new Map();
  const allRowsList = [];
  const todayRef = new Date();
  let processedCount = 0;
  let blankFathersNameCount = 0;
  let blankMothersNameCount = 0;
  let missingBothParentsCount = 0;
  let blankOccupationCount = 0;
  let formulaErrorCount = 0;

  // Map any formula errors extracted directly from exceljs cell objects
  const metaFormulaErrorMap = new Map();
  for (const fe of Array.isArray(meta.formulaErrors) ? meta.formulaErrors : []) {
    const key = `${fe.rowNumber}:${fe.colIndex}`;
    metaFormulaErrorMap.set(key, fe);
  }

  const addRowError = (rowNumber, parsedRow, field, value, issue) => {
    validRowByRow.delete(rowNumber);
    if (errorByRow.has(rowNumber)) {
      const existing = errorByRow.get(rowNumber).spellingIssues;
      const alreadyExists = existing.some(
        (e) => e.field === field && e.value === value && e.issue === issue
      );
      if (!alreadyExists) {
        existing.push({ field, value, issue });
      }
    } else {
      errorByRow.set(rowNumber, {
        rowNumber,
        data: parsedRow,
        missingFields: [],
        spellingIssues: [{ field, value, issue }],
        severity: 'error',
      });
    }
  };

  for (const dup of duplicateHeaders) {
    addRowError(
      0,
      { name: '', household_no: '' },
      'Header ကော်လံ ထပ်နေမှု',
      dup.headers.join(' / '),
      `Excel ပထမတန်းတွင် ကော်လံခေါင်းစဉ်များ (${dup.headers.join('၊ ')}) သည် တူညီသော အကွက် "${dup.key}" သို့ ထပ်နေပါသည် — ပိုနေသော ကော်လံကို ဖျက်ပေးပါ (Duplicate mapped headers for "${dup.key}": ${dup.headers.join(', ')})`
    );
  }

  // Flag any Excel formula errors located on the header row (Row 1)
  headers.forEach((h, cIdx) => {
    const metaFe = metaFormulaErrorMap.get(`1:${cIdx}`);
    const errToken = metaFe?.error || (isExcelFormulaError(h) ? cleanText(h) : null);
    if (errToken) {
      formulaErrorCount++;
      const cellRef = metaFe?.cellAddress || `${colIndexToLetters(cIdx)}1`;
      addRowError(
        0,
        { name: '', household_no: '' },
        'Excel ဖော်မြူလာ အမှား (Formula Error)',
        `${cellRef}: ${errToken}`,
        `Excel Header Row (${cellRef}) တွင် Excel ဖော်မြူလာ အမှား "${errToken}" ပါဝင်နေပါသည် — Formula ကို ရှင်းလင်း၍ စံ Header အမည်ဖြင့် ပြန်လည်ဖြည့်သွင်းပါ (Excel formula error "${errToken}" detected in header cell ${cellRef})`
      );
    }
  });

  rows.forEach((row, index) => {
    const rowNum = index + 2;
    const rowData = {};
    const formulaErrorKeys = new Set();
    const rowFormulaErrors = [];

    headers.forEach((header, i) => {
      const key = resolveHeaderKey(header);
      const rawCell = row?.[i];
      const cellStr =
        rawCell instanceof Date
          ? formatDateCellToMyanmar(rawCell)
          : rawCell !== undefined && rawCell !== null
            ? String(rawCell).trim()
            : '';

      const metaFe = metaFormulaErrorMap.get(`${rowNum}:${i}`);
      const errToken = metaFe?.error || (isExcelFormulaError(cellStr) ? cleanText(cellStr) : null);
      if (errToken) {
        const colLabel = (key && FieldLabels[key]) || header || `Column ${colIndexToLetters(i)}`;
        const cellRef = metaFe?.cellAddress || `${colIndexToLetters(i)}${rowNum}`;
        rowFormulaErrors.push({ colLabel, cellRef, errToken });
        if (key) formulaErrorKeys.add(key);
      }

      if (key) {
        rowData[key] = cellStr;
      }
    });

    const hasAnyValue =
      rowFormulaErrors.length > 0 ||
      Object.values(rowData).some(
        (val) => val !== undefined && val !== null && String(val).trim() !== ''
      );
    if (!hasAnyValue) return;

    const rawHn = formulaErrorKeys.has('household_no') ? '' : cleanText(rowData.household_no);
    const rawRel = formulaErrorKeys.has('household_relationship')
      ? ''
      : cleanText(rowData.household_relationship);
    const rawWard = formulaErrorKeys.has('ward_village_group')
      ? ''
      : cleanText(rowData.ward_village_group);
    const rawTownship = formulaErrorKeys.has('township') ? '' : cleanText(rowData.township);
    const rawDistrict = formulaErrorKeys.has('district') ? '' : cleanText(rowData.district);

    const isHeadMissingHn = rawRel === 'ဦးစီး' && rawHn === '';

    if (rawHn !== '') {
      currentHouseholdNo = rawHn;
    } else if (isHeadMissingHn) {
      // Do NOT silently carry forward previous Household No. on a new head row
      currentHouseholdNo = '';
    } else if (processedCount === 0 && rawHn === '' && !formulaErrorKeys.has('household_no')) {
      currentHouseholdNo = 'UNKNOWN-1';
    }

    if (rawWard !== '') currentWard = rawWard;
    if (rawTownship !== '') currentTownship = rawTownship;
    if (rawDistrict !== '') currentDistrict = rawDistrict;

    const cell = (key) =>
      String(rowData[key] || '')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/\u00A0/g, ' ')
        .trim();

    const parsedRow = {
      rowNumber: rowNum,
      household_no: formulaErrorKeys.has('household_no') ? cell('household_no') : currentHouseholdNo,
      name: cell('name'),
      date_of_birth: cell('date_of_birth'),
      gender: cell('gender'),
      fathers_name: cell('fathers_name'),
      mothers_name: cell('mothers_name'),
      household_relationship: cell('household_relationship'),
      occupation: formulaErrorKeys.has('occupation')
        ? cell('occupation')
        : normalizeOccupation(cell('occupation')),
      previous_id_no: cell('previous_id_no'),
      taang_land_id_no: cell('taang_land_id_no'),
      nationality: cell('nationality'),
      resident_status: cell('resident_status'),
      religious: cell('religious'),
      house_no: cell('house_no'),
      ward_village_group: formulaErrorKeys.has('ward_village_group')
        ? cell('ward_village_group')
        : currentWard,
      township: formulaErrorKeys.has('township') ? cell('township') : currentTownship,
      district: formulaErrorKeys.has('district') ? cell('district') : currentDistrict,
      submission_date: cell('submission_date'),
      address: `${cell('house_no')}, ${currentWard}, ${currentTownship}, ${currentDistrict}`,
    };

    processedCount++;
    const rowItem = {
      rowNumber: rowNum,
      data: parsedRow,
      rawHn,
      rawRel,
      dobDate: null,
      ageYears: null,
    };
    allRowsList.push(rowItem);

    const missingFields = [];
    if (!formulaErrorKeys.has('name') && (!parsedRow.name || parsedRow.name.trim() === '')) {
      missingFields.push('အမည်');
    }
    if (
      !formulaErrorKeys.has('household_no') &&
      (!parsedRow.household_no ||
        parsedRow.household_no.trim() === '' ||
        parsedRow.household_no === 'UNKNOWN-1')
    ) {
      missingFields.push('အိမ်ထောင်စုနံပါတ်');
    }
    if (
      !formulaErrorKeys.has('date_of_birth') &&
      (!parsedRow.date_of_birth || parsedRow.date_of_birth.trim() === '')
    ) {
      missingFields.push('မွေးသက္ကရာဇ်');
    }
    if (
      !formulaErrorKeys.has('ward_village_group') &&
      (!parsedRow.ward_village_group || parsedRow.ward_village_group.trim() === '')
    ) {
      missingFields.push('ရပ်ကွက်/ရွာ/အုပ်စု');
    }
    if (
      !formulaErrorKeys.has('township') &&
      (!parsedRow.township || parsedRow.township.trim() === '')
    ) {
      missingFields.push('မြို့နယ်');
    }
    if (
      !formulaErrorKeys.has('district') &&
      (!parsedRow.district || parsedRow.district.trim() === '')
    ) {
      missingFields.push('ခရိုင်');
    }
    if (!formulaErrorKeys.has('gender') && (!parsedRow.gender || parsedRow.gender.trim() === '')) {
      missingFields.push('ကျား/မ');
    }
    if (
      !formulaErrorKeys.has('household_relationship') &&
      (!parsedRow.household_relationship || parsedRow.household_relationship.trim() === '')
    ) {
      missingFields.push('တော်စပ်ပုံ');
    }
    if (!formulaErrorKeys.has('nationality') && !cleanText(parsedRow.nationality)) {
      missingFields.push('လူမျိုး');
    }
    if (!formulaErrorKeys.has('resident_status') && !cleanText(parsedRow.resident_status)) {
      missingFields.push('နေထိုင်ခွင့်အဆင့်');
    }
    if (!formulaErrorKeys.has('religious') && !cleanText(parsedRow.religious)) {
      missingFields.push('ဘာသာ');
    }

    const spellingIssues = [];
    let hasCriticalError = false;

    // ── Excel Formula Error Check (#REF!, #N/A, #VALUE!, #NAME?, #DIV/0!, etc.) ──
    for (const fe of rowFormulaErrors) {
      formulaErrorCount++;
      spellingIssues.push({
        field: 'Excel ဖော်မြူလာ အမှား (Formula Error)',
        value: `${fe.colLabel}: ${fe.errToken}`,
        issue: `ကော်လံ "${fe.colLabel}" (${fe.cellRef}) တွင် Excel ဖော်မြူလာ အမှား "${fe.errToken}" ပါဝင်နေပါသည် — Formula ကို ပြင်ဆင်ပြီး တန်ဖိုးအစစ် (Paste Values) အဖြစ် ပြန်လည်ဖြည့်သွင်းပါ (Excel formula error "${fe.errToken}" detected in ${fe.colLabel} at ${fe.cellRef})`,
      });
      hasCriticalError = true;
    }

    if (isHeadMissingHn) {
      spellingIssues.push({
        field: 'အိမ်ထောင်စုနံပါတ်',
        value: '(ဗလာ)',
        issue:
          'အိမ်ထောင်ဦးစီး (ဦးစီး) အသစ်တိုင်းတွင် အိမ်ထောင်စုနံပါတ် (Household No.) အသစ်ကို မဖြစ်မနေ ဖြည့်သွင်းရပါမည် — အိမ်ထောင်စုနှစ်ခု ပေါင်းစပ်မသွားစေရန် ရှေ့မှနံပါတ်ကို အလိုအလျောက် ဆက်မယူပါ (New household head "ဦးစီး" must explicitly enter a new Household No. to avoid merging two households)',
      });
      hasCriticalError = true;
    }

    // ── Zawgyi / Non-Unicode font check (strict verification, no auto-conversion) ──
    const ZAWGYI_CHECK_FIELDS = [
      { key: 'household_no', label: 'အိမ်ထောင်စုနံပါတ်' },
      { key: 'gender', label: 'ကျား/မ' },
      ...MYANMAR_FIELDS,
      { key: 'previous_id_no', label: 'ယခင်အမှတ်စဉ်' },
      { key: 'house_no', label: 'အိမ်နံပါတ်' },
    ];
    const zawgyiFields = new Set();
    for (const zf of ZAWGYI_CHECK_FIELDS) {
      if (formulaErrorKeys.has(zf.key)) continue;
      const val = parsedRow[zf.key];
      if (val && isZawgyi(val)) {
        zawgyiFields.add(zf.key);
        spellingIssues.push({
          field: zf.label,
          value: val,
          issue:
            'ဇော်ဂျီဖောင့် (Zawgyi) ဖြင့် ရိုက်နှိပ်ထားပါသည် — Pyidaungsu ယူနီကုဒ် (Unicode) ဖြင့်သာ ရိုက်နှိပ်ပါ (Zawgyi detected; Unicode required)',
        });
        hasCriticalError = true;
      }
    }

    Object.keys(rowData).forEach((key) => {
      if (formulaErrorKeys.has(key)) return;
      if (
        key !== 'taang_land_id_no' &&
        key !== 'previous_id_no' &&
        key !== 'house_no' &&
        key !== 'occupation'
      ) {
        const rawVal = rowData[key];
        if (rawVal && /[a-zA-Z0-9]/.test(rawVal)) {
          const label = FieldLabels[key] || key;
          let customMsg =
            'အင်္ဂလိပ်စာလုံး သို့မဟုတ် အင်္ဂလိပ်ဂဏန်းများ လုံးဝမသုံးရပါ - မြန်မာစာနှင့် မြန်မာဂဏန်းများကိုသာ သုံးရပါမည်။';
          if (key === 'date_of_birth') {
            customMsg =
              'မွေးသက္ကရာဇ်တွင် အင်္ဂလိပ်ဂဏန်း သို့မဟုတ် အင်္ဂလိပ်စာလုံးများ လုံးဝမသုံးရပါ - မြန်မာဂဏန်းများကိုသာ သုံးရပါမည် (ဥပမာ - ၁၂.၃.၁၉၉၉)';
          } else if (key === 'submission_date') {
            customMsg =
              'ဖြည့်သွင်းရက်စွဲတွင် အင်္ဂလိပ်ဂဏန်း သို့မဟုတ် အင်္ဂလိပ်စာလုံးများ လုံးဝမသုံးရပါ - မြန်မာဂဏန်းများကိုသာ သုံးရပါမည် (ဥပမာ - ၁၀.၁၀.၂၀၂၆)';
          }
          spellingIssues.push({ field: label, value: rawVal, issue: customMsg });
          hasCriticalError = true;
        }
      }
    });

    if (!isHeadMissingHn && !formulaErrorKeys.has('household_no')) {
      const hnError = validateHouseholdNo(parsedRow.household_no);
      if (hnError) {
        spellingIssues.push({
          field: 'အိမ်ထောင်စုနံပါတ်',
          value: parsedRow.household_no,
          issue: hnError,
        });
        hasCriticalError = true;
      }
    }

    for (const field of MYANMAR_FIELDS) {
      if (zawgyiFields.has(field.key) || formulaErrorKeys.has(field.key)) continue;
      const issue = validateMyanmarText(parsedRow[field.key], field.key);
      if (issue) spellingIssues.push({ field: field.label, value: parsedRow[field.key], issue });
    }

    const dobRes = formulaErrorKeys.has('date_of_birth')
      ? { error: null, date: null }
      : parseAndValidateMyanmarDate(parsedRow.date_of_birth, 'မွေးသက္ကရာဇ်', {
          required: true,
          disallowFuture: true,
        });

    const subDateRes =
      formulaErrorKeys.has('submission_date') || /[a-zA-Z0-9]/.test(parsedRow.submission_date)
        ? { error: null, date: null }
        : parseAndValidateMyanmarDate(parsedRow.submission_date, 'ဖြည့်သွင်းရက်စွဲ', {
            required: false,
            disallowFuture: true,
            minYear: 2020,
          });
    if (subDateRes.error) {
      spellingIssues.push({
        field: 'ဖြည့်သွင်းရက်စွဲ',
        value: parsedRow.submission_date,
        issue: subDateRes.error,
      });
      hasCriticalError = true;
    }

    if (dobRes.error) {
      spellingIssues.push({
        field: 'မွေးသက္ကရာဇ်',
        value: parsedRow.date_of_birth,
        issue: dobRes.error,
      });
    } else if (dobRes.date) {
      rowItem.dobDate = dobRes.date;
      if (subDateRes.date && dobRes.date > subDateRes.date) {
        spellingIssues.push({
          field: 'မွေးသက္ကရာဇ်',
          value: parsedRow.date_of_birth,
          issue: `မွေးသက္ကရာဇ် (${parsedRow.date_of_birth}) သည် ဖြည့်သွင်းရက်စွဲ (${parsedRow.submission_date}) ထက် နောက်ကျနေပါသည် (Date of birth cannot be after submission date)`,
        });
        hasCriticalError = true;
      }
      const ageRefDate =
        subDateRes.date && dobRes.date <= subDateRes.date ? subDateRes.date : todayRef;
      rowItem.ageYears = calculateExactAgeYears(dobRes.date, ageRefDate);
    }

    const occClean = formulaErrorKeys.has('occupation') ? '' : cleanText(parsedRow.occupation);
    const fNameClean = formulaErrorKeys.has('fathers_name') ? '' : cleanText(parsedRow.fathers_name);
    const mNameClean = formulaErrorKeys.has('mothers_name') ? '' : cleanText(parsedRow.mothers_name);
    const hasFatherName = Boolean(fNameClean && fNameClean !== '-');
    const hasMotherName = Boolean(mNameClean && mNameClean !== '-');

    if (!hasFatherName) blankFathersNameCount++;
    if (!hasMotherName) blankMothersNameCount++;

    // At least one of Father's Name or Mother's Name is required (Hard Error if both are blank)
    if (
      !formulaErrorKeys.has('fathers_name') &&
      !formulaErrorKeys.has('mothers_name') &&
      !hasFatherName &&
      !hasMotherName
    ) {
      missingBothParentsCount++;
      missingFields.push('အဖေ သို့မဟုတ် အမေအမည်');
      spellingIssues.push({
        field: 'အဖေ / အမေအမည်',
        value: '(ဗလာ)',
        issue: `အဖေရဲ့အမည် သို့မဟုတ် အမေရဲ့အမည် အနည်းဆုံးတစ်ခု မဖြစ်မနေ ဖြည့်သွင်းရပါမည် (At least Father's Name or Mother's Name is required)`,
      });
      hasCriticalError = true;
    }

    // Blank Occupation (Hard Error)
    if (!formulaErrorKeys.has('occupation') && (!occClean || occClean === '-')) {
      blankOccupationCount++;
      spellingIssues.push({
        field: 'အလုပ်အကိုင် (ဗလာ)',
        value: occClean || '(ဗလာ)',
        issue: `အလုပ်အကိုင် (Occupation) မဖြည့်သွင်းရသေးပါ — မဖြစ်မနေ ဖြည့်သွင်းပေးပါ (Occupation is blank)`,
      });
      hasCriticalError = true;
    }

    // Row-level Age & Family / Occupation Logic Checks (Hard Errors)
    if (rowItem.ageYears !== null) {
      const age = rowItem.ageYears;
      const ageMm = arabicToMyanmarDigits(age);

      // Extreme Age Check (> 110 years old — catches mistyped birth years like 1902 vs 2002)
      if (age > 110) {
        spellingIssues.push({
          field: 'အသက် နှင့် မွေးသက္ကရာဇ်',
          value: `${parsedRow.date_of_birth} (${ageMm} နှစ်)`,
          issue: `အသက် (${ageMm} နှစ်) သည် ၁၁၀ နှစ်ထက် ကျော်လွန်နေပါသည် — မွေးသက္ကရာဇ်ခုနှစ် "${parsedRow.date_of_birth}" ကို မှားရိုက်မိခြင်း ရှိ/မရှိ (ဥပမာ ၁၉၀၂ ↔ ၂၀၀၂) ပြန်လည်စစ်ဆေးပါ (Extreme age ${age} years exceeds 110; verify birth year in "${parsedRow.date_of_birth}")`,
        });
        hasCriticalError = true;
      }

      if (age < 15 && (rawRel === 'ဦးစီး' || rawRel === 'ဇနီး' || rawRel === 'ခင်ပွန်း')) {
        spellingIssues.push({
          field: 'အသက် နှင့် တော်စပ်ပုံ',
          value: `${rawRel} (${ageMm} နှစ်)`,
          issue: `တော်စပ်ပုံ "${rawRel}" ၏ အသက်သည် ${ageMm} နှစ် (၁၅ နှစ်အောက်) ဖြစ်နေပါသည် — မွေးသက္ကရာဇ် သို့မဟုတ် တော်စပ်ပုံကို ပြန်လည်စစ်ဆေးပါ (Underage household head/spouse: ${age} years old)`,
        });
        hasCriticalError = true;
      }

      if ((occClean === 'ကျောင်းသား' || occClean === 'ကျောင်းသူ') && age < 4) {
        spellingIssues.push({
          field: 'အသက် နှင့် အလုပ်အကိုင်',
          value: `${occClean} (${ageMm} နှစ်)`,
          issue: `အလုပ်အကိုင် "${occClean}" ဖြစ်သော်လည်း အသက် ${ageMm} နှစ် (၄ နှစ်အောက်) ဖြစ်နေပါသည် — မွေးသက္ကရာဇ် သို့မဟုတ် အလုပ်အကိုင်ကို ပြန်လည်စစ်ဆေးပါ (Child under 4 years old listed as student: ${age} years old)`,
        });
        hasCriticalError = true;
      }

      if (occClean && occClean !== '-') {
        if (age < 6 && !DEPENDENT_NON_ADULT_OCCUPATIONS.has(occClean)) {
          spellingIssues.push({
            field: 'အသက် နှင့် အလုပ်အကိုင်',
            value: `${occClean} (${ageMm} နှစ်)`,
            issue: `အသက် ${ageMm} နှစ် (၆ နှစ်အောက်) ကလေးငယ်တွင် အလုပ်အကိုင် "${occClean}" ဖြည့်သွင်းထားပါသည် — မှန်ကန်မှု ရှိ/မရှိ ပြန်လည်စစ်ဆေးပါ (Young child age ${age} has non-dependent occupation "${occClean}")`,
          });
          hasCriticalError = true;
        } else if (age < 12 && ADULT_LABOR_OCCUPATIONS.has(occClean)) {
          spellingIssues.push({
            field: 'အသက် နှင့် အလုပ်အကိုင်',
            value: `${occClean} (${ageMm} နှစ်)`,
            issue: `အသက် ${ageMm} နှစ် (၁၂ နှစ်အောက်) ကလေးငယ်တွင် မဖြစ်နိုင်သော လူကြီးအလုပ်အကိုင် "${occClean}" ဖြည့်သွင်းထားပါသည် — မွေးသက္ကရာဇ် သို့မဟုတ် အလုပ်အကိုင်ကို ပြန်လည်စစ်ဆေးပါ (Child under 12 age ${age} has adult-only occupation "${occClean}")`,
          });
          hasCriticalError = true;
        }
      }
    }

    // Offline 3-Layer Occupation Spell-Check (All findings enforced as Hard Errors)
    if (!zawgyiFields.has('occupation') && !formulaErrorKeys.has('occupation')) {
      const occCheck = checkOccupationRow(parsedRow.occupation, parsedRow.gender);
      if (occCheck) {
        if (occCheck.severity === 'error') {
          spellingIssues.push({
            field: occCheck.field,
            value:
              occCheck.field === 'ကျား/မ နှင့် အလုပ်အကိုင်'
                ? `${parsedRow.gender} / ${parsedRow.occupation}`
                : parsedRow.occupation,
            issue: occCheck.issue,
          });
          hasCriticalError = true;
        } else if (occCheck.severity === 'warning') {
          pendingRowOccErrors.set(rowNum, {
            rowNumber: rowNum,
            data: parsedRow,
            field: occCheck.field,
            value: parsedRow.occupation,
            issue: occCheck.issue,
          });
        }
      }
    }

    if (!zawgyiFields.has('gender') && !formulaErrorKeys.has('gender')) {
      const genderError = validateGender(parsedRow.gender);
      if (genderError) {
        spellingIssues.push({ field: 'ကျား/မ', value: parsedRow.gender, issue: genderError });
        hasCriticalError = true;
      } else {
        if (!formulaErrorKeys.has('household_relationship')) {
          const consistencyError = validateGenderRelationshipConsistency(
            parsedRow.gender,
            parsedRow.household_relationship
          );
          if (consistencyError) {
            spellingIssues.push({
              field: 'ကျား/မ နှင့် တော်စပ်ပုံ',
              value: `${parsedRow.gender} / ${parsedRow.household_relationship}`,
              issue: consistencyError,
            });
            hasCriticalError = true;
          }
        }
        if (!formulaErrorKeys.has('name')) {
          const nameGenderWarn = checkGenderNamePrefixWarning(parsedRow.name, parsedRow.gender);
          if (nameGenderWarn) {
            spellingIssues.push({
              field: 'အမည် နှင့် ကျား/မ',
              value: `${parsedRow.name} (${parsedRow.gender})`,
              issue: nameGenderWarn,
            });
            hasCriticalError = true;
          }
        }
      }
    }

    if (!formulaErrorKeys.has('ward_village_group')) {
      const wardError = validateWardVillageGroup(parsedRow.ward_village_group);
      if (wardError) {
        spellingIssues.push({
          field: 'ရပ်ကွက်/ရွာ/အုပ်စု',
          value: parsedRow.ward_village_group,
          issue: wardError,
        });
      }
    }

    if (!formulaErrorKeys.has('district')) {
      const districtGazErr = checkDistrictGazetteer(parsedRow.district);
      if (districtGazErr) {
        spellingIssues.push({
          field: 'ခရိုင်',
          value: parsedRow.district,
          issue: districtGazErr,
        });
        hasCriticalError = true;
      } else if (parsedRow.district && !parsedRow.district.endsWith(' ခရိုင်')) {
        spellingIssues.push({
          field: 'ခရိုင်',
          value: parsedRow.district,
          issue: '" ခရိုင်" ဟူသောစကားလုံးဖြင့် အဆုံးသတ်ရမည်။ ဥပမာ — "မန်တုံ ခရိုင်"',
        });
      }
    }

    if (!formulaErrorKeys.has('township')) {
      const townshipGazErr = checkTownshipGazetteer(parsedRow.township);
      if (townshipGazErr) {
        spellingIssues.push({
          field: 'မြို့နယ်',
          value: parsedRow.township,
          issue: townshipGazErr,
        });
        hasCriticalError = true;
      } else if (parsedRow.township && !parsedRow.township.endsWith(' မြို့နယ်')) {
        spellingIssues.push({
          field: 'မြို့နယ်',
          value: parsedRow.township,
          issue: '" မြို့နယ်" ဟူသောစကားလုံးဖြင့် အဆုံးသတ်ရမည်။ ဥပမာ — "နမ္မတူ မြို့နယ်"',
        });
      }
    }

    if (!formulaErrorKeys.has('previous_id_no')) {
      const prevIdError = validatePreviousId(parsedRow.previous_id_no);
      if (prevIdError) {
        spellingIssues.push({
          field: 'ယခင်အမှတ်စဉ်',
          value: parsedRow.previous_id_no,
          issue: prevIdError,
        });
        hasCriticalError = true;
      }
    }

    if (!formulaErrorKeys.has('taang_land_id_no')) {
      const tlidError = validateTaangLandId(parsedRow.taang_land_id_no);
      if (tlidError) {
        spellingIssues.push({
          field: 'တအာင်းပြည်မြေအမှတ်',
          value: parsedRow.taang_land_id_no,
          issue: tlidError,
        });
        hasCriticalError = true;
      } else if (parsedRow.taang_land_id_no && rowItem.dobDate) {
        const tlidDobError = validateTaangLandIdDobMatch(
          parsedRow.taang_land_id_no,
          rowItem.dobDate,
          parsedRow.date_of_birth
        );
        if (tlidDobError) {
          spellingIssues.push({
            field: 'တအာင်းပြည်မြေအမှတ် နှင့် မွေးသက္ကရာဇ်',
            value: `${parsedRow.taang_land_id_no} / ${parsedRow.date_of_birth}`,
            issue: tlidDobError,
          });
          hasCriticalError = true;
        }
      }
    }

    if (missingFields.length > 0 || hasCriticalError || spellingIssues.length > 0) {
      errorByRow.set(rowNum, {
        rowNumber: rowNum,
        data: parsedRow,
        missingFields,
        spellingIssues,
        severity: 'error',
      });
    } else {
      validRowByRow.set(rowNum, parsedRow);
    }
  });

  if (processedCount === 0) {
    throw new Error('ဒေတာဖြည့်သွင်းထားသော စာကြောင်းများ မတွေ့ရှိပါ (No populated data rows found beneath header row)');
  }

  // ============ CROSS-ROW & FILE-LEVEL INTEGRITY CHECKS ============

  const householdGroups = new Map();
  const seenBlocks = new Map();
  let prevHnBlock = null;

  const tlidMap = new Map();
  const prevIdMap = new Map();
  const personMap = new Map();
  const personMotherFallbackMap = new Map();

  const districtRowsMap = new Map();
  const townshipRowsMap = new Map();
  const locationCountMap = new Map();
  const wardSegments = new Map();
  const groupSegments = new Map();
  const villageSegments = new Map();
  const hnPrefixes = new Map();
  const religionCountMap = new Map();
  const nationalityCountMap = new Map();
  const occupationCountMap = new Map();

  const trackSegment = (map, value, item, hnKey) => {
    if (!value) return;
    if (!map.has(value)) map.set(value, { rows: [], households: new Set() });
    const entry = map.get(value);
    entry.rows.push(item);
    if (hnKey && hnKey !== 'UNKNOWN-1') entry.households.add(hnKey);
  };

  let headCount = 0;
  let maleCount = 0;
  let femaleCount = 0;

  const getCanonicalHouseholdNoKey = (hn) => cleanText(hn).replace(/\s*[-–—]\s*/g, '-');

  for (const item of allRowsList) {
    const { rowNumber, data, rawRel } = item;
    const hnKey = isExcelFormulaError(data.household_no)
      ? ''
      : getCanonicalHouseholdNoKey(data.household_no);

    if (rawRel === 'ဦးစီး') headCount++;
    const gClean = cleanText(data.gender);
    if (gClean === 'က' || gClean === 'ကျား') maleCount++;
    else if (gClean === 'မ') femaleCount++;

    if (hnKey && hnKey !== 'UNKNOWN-1') {
      if (!householdGroups.has(hnKey)) householdGroups.set(hnKey, []);
      householdGroups.get(hnKey).push(item);

      if (hnKey !== prevHnBlock) {
        if (seenBlocks.has(hnKey)) {
          const firstRow = seenBlocks.get(hnKey);
          addRowError(
            rowNumber,
            data,
            'အိမ်ထောင်စုနံပါတ်',
            data.household_no,
            `အိမ်ထောင်စုနံပါတ် "${hnKey}" သည် Row ${firstRow} တွင် ပါဝင်ပြီးနောက် အခြားအိမ်ထောင်စုကြားခံ၍ ထပ်မံပေါ်လာပါသည် — အိမ်ထောင်စုတစ်ခုတည်းကို တစ်ဆက်တည်းထားပါ သို့မဟုတ် နံပါတ်အသစ်ပေးပါ (Non-contiguous duplicate Household No. "${hnKey}", first appeared at Row ${firstRow})`
          );
        } else {
          seenBlocks.set(hnKey, rowNumber);
        }
        prevHnBlock = hnKey;
      }

      const prefixMatch = hnKey.match(/^(.+?)\s*[-–—]\s*[0-9၀-၉]+$/);
      if (prefixMatch) {
        const prefix = prefixMatch[1].trim();
        trackSegment(hnPrefixes, prefix, item, hnKey);
      }
    }

    const canonicalTlid = isExcelFormulaError(data.taang_land_id_no)
      ? null
      : getCanonicalTaangLandIdKey(data.taang_land_id_no);
    if (canonicalTlid) {
      if (!tlidMap.has(canonicalTlid)) tlidMap.set(canonicalTlid, []);
      tlidMap.get(canonicalTlid).push(item);
    }

      const rawPrevId = isExcelFormulaError(data.previous_id_no)
      ? ''
      : cleanText(data.previous_id_no);
    if (
      rawPrevId !== '' &&
      rawPrevId !== '-' &&
      rawPrevId.toLowerCase() !== 'n/a' &&
      rawPrevId.toLowerCase() !== 'na' &&
      rawPrevId !== 'မရှိ'
    ) {
      const displayPrev = normalizePreviousIdForExport(rawPrevId);
      const matchKey = myanmarToArabicDigits(displayPrev).toUpperCase();
      if (matchKey && matchKey !== '-') {
        if (!prevIdMap.has(matchKey)) {
          prevIdMap.set(matchKey, { displayId: displayPrev, rows: [] });
        }
        prevIdMap.get(matchKey).rows.push(item);
      }
    }

    const pName = isExcelFormulaError(data.name) ? '' : cleanText(data.name);
    const pDobRaw = isExcelFormulaError(data.date_of_birth) ? '' : cleanText(data.date_of_birth);
    const pFather = isExcelFormulaError(data.fathers_name) ? '' : cleanText(data.fathers_name);
    const pMother = isExcelFormulaError(data.mothers_name) ? '' : cleanText(data.mothers_name);
    if (pName && pDobRaw) {
      const pDobNorm = normalizeDateOfBirth(pDobRaw);
      if (pFather && pFather !== '-') {
        const personKey = `${pName}||${pDobNorm}||${pFather}`;
        if (!personMap.has(personKey)) personMap.set(personKey, []);
        personMap.get(personKey).push(item);
      }
      if (pMother && pMother !== '-') {
        const motherKey = `${pName}||${pDobNorm}||${pMother}`;
        if (!personMotherFallbackMap.has(motherKey)) personMotherFallbackMap.set(motherKey, []);
        personMotherFallbackMap.get(motherKey).push(item);
      }
    }

    const distVal = isExcelFormulaError(data.district) ? '' : cleanText(data.district);
    if (distVal) {
      if (!districtRowsMap.has(distVal)) districtRowsMap.set(distVal, []);
      districtRowsMap.get(distVal).push(item);
    }
    const twnVal = isExcelFormulaError(data.township) ? '' : cleanText(data.township);
    if (twnVal) {
      if (!townshipRowsMap.has(twnVal)) townshipRowsMap.set(twnVal, []);
      townshipRowsMap.get(twnVal).push(item);
    }
    const locVal = isExcelFormulaError(data.ward_village_group)
      ? ''
      : cleanText(data.ward_village_group);
    if (locVal) {
      locationCountMap.set(locVal, (locationCountMap.get(locVal) || 0) + 1);
      const segments = locVal.split(',').map((s) => cleanText(s)).filter(Boolean);
      for (const seg of segments) {
        const segType = detectWardVillageGroupType(seg);
        if (segType === 'ward') trackSegment(wardSegments, seg, item, hnKey);
        else if (segType === 'group') trackSegment(groupSegments, seg, item, hnKey);
        else if (segType === 'village') trackSegment(villageSegments, seg, item, hnKey);
      }
    }
    const relVal = isExcelFormulaError(data.religious) ? '' : cleanText(data.religious);
    if (relVal) religionCountMap.set(relVal, (religionCountMap.get(relVal) || 0) + 1);
    const natVal = isExcelFormulaError(data.nationality) ? '' : cleanText(data.nationality);
    if (natVal) nationalityCountMap.set(natVal, (nationalityCountMap.get(natVal) || 0) + 1);
    const occSummaryVal = isExcelFormulaError(data.occupation) ? '' : cleanText(data.occupation);
    if (occSummaryVal && occSummaryVal !== '-' && occSummaryVal !== '—') {
      occupationCountMap.set(occSummaryVal, (occupationCountMap.get(occSummaryVal) || 0) + 1);
    }
  }

  // Rule 3C: Detect Excel Auto-Fill Drag Series on Submission Date
  const parsedSubDates = allRowsList.map((item) => {
    const raw = cleanText(item.data.submission_date);
    if (!raw || raw === '-' || isExcelFormulaError(raw)) return null;
    const m = myanmarToArabicDigits(raw).match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
    if (!m) return null;
    const day = parseInt(m[1], 10);
    const month = parseInt(m[2], 10);
    const year = parseInt(m[3], 10);
    const dt = new Date(Date.UTC(year, month - 1, day));
    if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
      return null;
    }
    return { item, day, month, year, ts: dt.getTime() };
  });

  const flagAutoFillRuns = (isStepFn, minRunLen, kindLabelMm, kindLabelEn) => {
    let run = [];
    const flush = () => {
      if (run.length >= minRunLen) {
        const startRow = run[0].item.rowNumber;
        const endRow = run[run.length - 1].item.rowNumber;
        for (let k = 1; k < run.length; k++) {
          const cur = run[k].item;
          addRowError(
            cur.rowNumber,
            cur.data,
            'ဖြည့်သွင်းရက်စွဲ',
            cur.data.submission_date,
            `ဖြည့်သွင်းရက်စွဲ "${cur.data.submission_date}" သည် Excel တွင် ဆွဲချ (Auto-Fill) လုပ်မိ၍ ${kindLabelMm} အလိုအလျောက် တိုးသွားပုံပေါ်ပါသည် (Row ${startRow}–${endRow}) — "Copy Cells" ဖြင့် တူညီသော ရက်စွဲကိုသာ ပြန်ဖြည့်ပါ (Excel Auto-Fill ${kindLabelEn} series detected across Rows ${startRow}–${endRow}; use Copy Cells)`
          );
        }
      }
      run = [];
    };

    for (let i = 0; i < parsedSubDates.length; i++) {
      const cur = parsedSubDates[i];
      if (!cur) {
        flush();
        continue;
      }
      if (run.length === 0) {
        run.push(cur);
      } else {
        const prev = run[run.length - 1];
        if (cur.item.rowNumber === prev.item.rowNumber + 1 && isStepFn(prev, cur)) {
          run.push(cur);
        } else {
          flush();
          run.push(cur);
        }
      }
    }
    flush();
  };

  flagAutoFillRuns(
    (prev, cur) => cur.day === prev.day && cur.month === prev.month && cur.year === prev.year + 1,
    3,
    'ခုနှစ် (+၁ နှစ်စီ)',
    '+1 year'
  );
  flagAutoFillRuns(
    (prev, cur) => cur.ts - prev.ts === 86400000,
    4,
    'ရက်စွဲ (+၁ ရက်စီ)',
    '+1 day'
  );

  const hasValidSmartCard = (row) => {
    const val = cleanText(row?.taang_land_id_no);
    if (!val) return false;
    const lower = val.toLowerCase();
    if (val === '-' || val === '—' || lower === 'n/a' || lower === 'na' || val === 'မရှိ') {
      return false;
    }
    return validateTaangLandId(val) === null;
  };

  let smartCardPeopleCount = 0;
  for (const item of allRowsList) {
    if (hasValidSmartCard(item.data)) smartCardPeopleCount++;
  }

  // Rule 1B: Exactly 1 ဦးစီး per household + Household-level Parent Name & Age Logic Checks
  for (const [hnKey, members] of householdGroups.entries()) {
    const heads = members.filter((m) => m.rawRel === 'ဦးစီး');
    if (heads.length > 1) {
      const rowList = heads.map((h) => h.rowNumber).join(', ');
      for (const h of heads) {
        addRowError(
          h.rowNumber,
          h.data,
          'တော်စပ်ပုံ',
          h.data.household_relationship,
          `အိမ်ထောင်စု "${hnKey}" တွင် အိမ်ထောင်ဦးစီး (ဦးစီး) ${arabicToMyanmarDigits(heads.length)} ဦး ဖြစ်နေပါသည် (Row ${rowList}) — အိမ်ထောင်စုတစ်ခုလျှင် ဦးစီး (၁) ဦးသာ ရှိရပါမည် (Household "${hnKey}" has ${heads.length} heads; only 1 "ဦးစီး" is allowed per household)`
        );
      }
    } else if (heads.length === 0) {
      const firstMember = members[0];
      addRowError(
        firstMember.rowNumber,
        firstMember.data,
        'တော်စပ်ပုံ',
        firstMember.data.household_relationship,
        `အိမ်ထောင်စု "${hnKey}" တွင် အိမ်ထောင်ဦးစီး (ဦးစီး) မပါရှိပါ — အိမ်ထောင်စုတစ်ခုလျှင် ဦးစီး (၁) ဦး မဖြစ်မနေ ရှိရပါမည် (Household "${hnKey}" has 0 heads; exactly 1 "ဦးစီး" is required)`
      );
    }

    const spouses = members.filter((m) => m.rawRel === 'ဇနီး' || m.rawRel === 'ခင်ပွန်း');
    const children = members.filter((m) => m.rawRel === 'သား' || m.rawRel === 'သမီး');
    const grandchildren = members.filter((m) => m.rawRel === 'မြေး');
    const parents = members.filter((m) => m.rawRel === 'ဖခင်' || m.rawRel === 'မိခင်');
    const grandparents = members.filter((m) => m.rawRel === 'အဘိုး' || m.rawRel === 'အဘွား');

    // Intra-Household Parent Name Spelling Consistency Check
    const headAndSpouses = [...heads, ...spouses];
    const maleParent =
      headAndSpouses.find((m) => {
        const g = cleanText(m.data.gender);
        return g === 'က' || g === 'ကျား';
      }) || null;
    const femaleParent = headAndSpouses.find((m) => cleanText(m.data.gender) === 'မ') || null;
    const maleParentName = maleParent ? cleanText(maleParent.data.name) : '';
    const femaleParentName = femaleParent ? cleanText(femaleParent.data.name) : '';

    const isLikelyNameTypo = (a, b) => {
      if (!a || !b || a === b) return false;
      const skelA = toMyanmarSkeleton(a);
      const skelB = toMyanmarSkeleton(b);
      if (skelA && skelA === skelB) return true;
      return Math.min(a.length, b.length) >= 3 && getLevenshteinDistance(a, b) <= 2;
    };

    for (const child of children) {
      const childFather = cleanText(child.data.fathers_name);
      if (
        childFather &&
        childFather !== '-' &&
        maleParent &&
        maleParentName &&
        childFather !== maleParentName &&
        isLikelyNameTypo(childFather, maleParentName)
      ) {
        addRowError(
          child.rowNumber,
          child.data,
          'မိဘအမည် ကိုက်ညီမှု',
          child.data.fathers_name,
          `အဖေရဲ့အမည် "${childFather}" သည် အိမ်ထောင်စု ${maleParent.rawRel} (Row ${maleParent.rowNumber}) အမည် "${maleParentName}" နှင့် စာလုံးပေါင်း ကွဲလွဲနေပုံပေါ်ပါသည် — မှန်ကန်စွာ ပြန်လည်စစ်ဆေးပါ (Father's name "${childFather}" looks like a spelling typo of ${maleParent.rawRel} "${maleParentName}" at Row ${maleParent.rowNumber})`
        );
      }

      const childMother = cleanText(child.data.mothers_name);
      if (
        childMother &&
        childMother !== '-' &&
        femaleParent &&
        femaleParentName &&
        childMother !== femaleParentName &&
        isLikelyNameTypo(childMother, femaleParentName)
      ) {
        addRowError(
          child.rowNumber,
          child.data,
          'မိဘအမည် ကိုက်ညီမှု',
          child.data.mothers_name,
          `အမေရဲ့အမည် "${childMother}" သည် အိမ်ထောင်စု ${femaleParent.rawRel} (Row ${femaleParent.rowNumber}) အမည် "${femaleParentName}" နှင့် စာလုံးပေါင်း ကွဲလွဲနေပုံပေါ်ပါသည် — မှန်ကန်စွာ ပြန်လည်စစ်ဆေးပါ (Mother's name "${childMother}" looks like a spelling typo of ${femaleParent.rawRel} "${femaleParentName}" at Row ${femaleParent.rowNumber})`
        );
      }
    }

    // Child vs. Biological Head Age Inversion Check (only when parent name matches Head;
    // never compares against Spouse to avoid false positives on remarried households)
    for (const child of children) {
      if (child.ageYears === null) continue;
      const childAgeMm = arabicToMyanmarDigits(child.ageYears);
      const childFather = cleanText(child.data.fathers_name);
      const childMother = cleanText(child.data.mothers_name);

      for (const head of heads) {
        if (head.ageYears === null) continue;
        const headName = cleanText(head.data.name);
        if (!headName || headName === '-') continue;

        const matchesHeadAsParent =
          (childFather &&
            childFather !== '-' &&
            (childFather === headName || isLikelyNameTypo(childFather, headName))) ||
          (childMother &&
            childMother !== '-' &&
            (childMother === headName || isLikelyNameTypo(childMother, headName)));

        if (!matchesHeadAsParent) continue;

        if (child.ageYears >= head.ageYears) {
          const headAgeMm = arabicToMyanmarDigits(head.ageYears);
          const msg = `${child.rawRel} (Row ${child.rowNumber}) အသက် (${childAgeMm} နှစ်) သည် မိဘအရင်းဖြစ်သူ ဦးစီး (Row ${head.rowNumber}) အသက် (${headAgeMm} နှစ်) ထက် ကြီးနေသည် သို့မဟုတ် တူညီနေပါသည် — မွေးသက္ကရာဇ် သို့မဟုတ် တော်စပ်ပုံကို ပြန်လည်စစ်ဆေးပါ (Biological child age ${child.ageYears} at Row ${child.rowNumber} >= Head age ${head.ageYears} at Row ${head.rowNumber})`;
          addRowError(
            child.rowNumber,
            child.data,
            'အသက် နှင့် တော်စပ်ပုံ',
            `${child.rawRel} (${childAgeMm} နှစ်)`,
            msg
          );
        }
      }
    }

    // Grandchild vs. Head Age Inversion Check (impossible inversion only: grandchild >= head)
    for (const head of heads) {
      if (head.ageYears === null) continue;
      const headAgeMm = arabicToMyanmarDigits(head.ageYears);
      for (const gc of grandchildren) {
        if (gc.ageYears === null) continue;
        if (gc.ageYears >= head.ageYears) {
          const gcAgeMm = arabicToMyanmarDigits(gc.ageYears);
          const msg = `${gc.rawRel} (Row ${gc.rowNumber}) အသက် (${gcAgeMm} နှစ်) သည် ဦးစီး (Row ${head.rowNumber}) အသက် (${headAgeMm} နှစ်) ထက် ကြီးနေသည် သို့မဟုတ် တူညီနေပါသည် — မွေးသက္ကရာဇ် သို့မဟုတ် တော်စပ်ပုံကို ပြန်လည်စစ်ဆေးပါ (Grandchild age ${gc.ageYears} at Row ${gc.rowNumber} >= Head age ${head.ageYears} at Row ${head.rowNumber})`;
          addRowError(
            gc.rowNumber,
            gc.data,
            'အသက် နှင့် တော်စပ်ပုံ',
            `${gc.rawRel} (${gcAgeMm} နှစ်)`,
            msg
          );
        }
      }
    }

    // Parent / Grandparent vs. Head Age Inversion Check (impossible inversion only: parent/grandparent <= head)
    for (const head of heads) {
      if (head.ageYears === null) continue;
      const headAgeMm = arabicToMyanmarDigits(head.ageYears);
      for (const parent of parents) {
        if (parent.ageYears === null) continue;
        if (parent.ageYears <= head.ageYears) {
          const parentAgeMm = arabicToMyanmarDigits(parent.ageYears);
          const msg = `${parent.rawRel} အသက် (${parentAgeMm} နှစ်) သည် ဦးစီး (Row ${head.rowNumber}) အသက် (${headAgeMm} နှစ်) ထက် ငယ်နေသည် သို့မဟုတ် တူညီနေပါသည် — မွေးသက္ကရာဇ် သို့မဟုတ် တော်စပ်ပုံကို ပြန်လည်စစ်ဆေးပါ (Parent age ${parent.ageYears} <= Head age ${head.ageYears} at Row ${head.rowNumber})`;
          addRowError(
            parent.rowNumber,
            parent.data,
            'အသက် နှင့် တော်စပ်ပုံ',
            `${parent.rawRel} (${parentAgeMm} နှစ်)`,
            msg
          );
        }
      }
      for (const gp of grandparents) {
        if (gp.ageYears === null) continue;
        if (gp.ageYears <= head.ageYears) {
          const gpAgeMm = arabicToMyanmarDigits(gp.ageYears);
          const msg = `${gp.rawRel} အသက် (${gpAgeMm} နှစ်) သည် ဦးစီး (Row ${head.rowNumber}) အသက် (${headAgeMm} နှစ်) ထက် ငယ်နေသည် သို့မဟုတ် တူညီနေပါသည် — မွေးသက္ကရာဇ် သို့မဟုတ် တော်စပ်ပုံကို ပြန်လည်စစ်ဆေးပါ (Grandparent age ${gp.ageYears} <= Head age ${head.ageYears} at Row ${head.rowNumber})`;
          addRowError(
            gp.rowNumber,
            gp.data,
            'အသက် နှင့် တော်စပ်ပုံ',
            `${gp.rawRel} (${gpAgeMm} နှစ်)`,
            msg
          );
        }
      }
    }
  }

  // Rule 1D: Sequence Gap Check (Hard Error)
  const prefixNumbersMap = new Map();
  for (const [hnKey, firstRow] of seenBlocks.entries()) {
    const m = hnKey.match(/^(.+?)\s*[-–—]\s*([0-9၀-၉]+)$/);
    if (!m) continue;
    const prefix = m[1].trim();
    const num = parseInt(myanmarToArabicDigits(m[2]), 10);
    if (Number.isNaN(num)) continue;
    if (!prefixNumbersMap.has(prefix)) prefixNumbersMap.set(prefix, []);
    prefixNumbersMap.get(prefix).push({ num, firstRow });
  }

  const missingSequenceNumbers = [];
  for (const [prefix, entries] of prefixNumbersMap.entries()) {
    if (entries.length < 2) continue;
    let minNum = Infinity;
    let maxNum = -Infinity;
    const present = new Set();
    for (const e of entries) {
      if (e.num < minNum) minNum = e.num;
      if (e.num > maxNum) maxNum = e.num;
      present.add(e.num);
    }
    if (maxNum - minNum > 0 && maxNum - minNum <= 5000) {
      const missingInPrefix = [];
      for (let n = minNum; n <= maxNum; n++) {
        if (!present.has(n)) {
          const formatted = `${prefix}-${arabicToMyanmarDigits(n)}`;
          missingInPrefix.push(formatted);
          missingSequenceNumbers.push(formatted);
        }
      }
      if (missingInPrefix.length > 0) {
        addRowError(
          0,
          { name: '', household_no: `${prefix}-...` },
          'အိမ်ထောင်စုနံပါတ် အစဉ်',
          `${prefix}-...`,
          `အိမ်ထောင်စုနံပါတ် အစဉ်လိုက်တွင် ကျော်သွားသော နံပါတ်များ တွေ့ရှိပါသည်: ${missingInPrefix.join('၊ ')} (Sequence gap detected in "${prefix}-..." household numbers)`
        );
      }
    }
  }

  // Rule 2A: Dedicated Duplicate Ta'ang Land ID No. Finder (Hard Error)
  const duplicateTaangLandIds = [];
  for (const [canonicalId, dupRows] of tlidMap.entries()) {
    if (dupRows.length <= 1) continue;
    duplicateTaangLandIds.push({
      id: canonicalId,
      count: dupRows.length,
      occurrences: dupRows.map((item) => ({
        rowNumber: item.rowNumber,
        householdNo: item.data.household_no || '(ဗလာ)',
        name: item.data.name || '(မဖြည့်ထား)',
        dob: item.data.date_of_birth || '',
        rawValue: item.data.taang_land_id_no || '',
      })),
    });
    const allRowNums = dupRows.map((r) => r.rowNumber);
    for (const item of dupRows) {
      const otherItems = dupRows.filter((r) => r.rowNumber !== item.rowNumber);
      const others = otherItems.map((r) => r.rowNumber).join(', ');
      const otherNames = otherItems
        .map((r) => {
          const n = r.data.name || '(မဖြည့်ထား)';
          const hn = r.data.household_no ? ` / ${r.data.household_no}` : '';
          return `${n}${hn}`;
        })
        .join('၊ ');
      addRowError(
        item.rowNumber,
        item.data,
        "တအာင်းပြည်မြေအမှတ် ထပ်နေမှု (Duplicate Ta'ang Land ID)",
        item.data.taang_land_id_no,
        `Ta'ang Land ID "${canonicalId}" သည် Row ${others} (${otherNames}) နှင့် ထပ်နေပါသည် — တစ်ဦးလျှင် ID နံပါတ်တစ်ခုသာ ရှိရပါမည် (Duplicate Ta'ang Land ID found on rows: ${allRowNums.join(', ')})`
      );
    }
  }
  duplicateTaangLandIds.sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  const duplicateTaangLandIdCount = duplicateTaangLandIds.length;
  const duplicateTaangLandIdRowsCount = duplicateTaangLandIds.reduce((sum, g) => sum + g.count, 0);

  // Rule 2B: Dedicated Duplicate Previous ID No. Finder (Hard Error)
  const duplicatePreviousIds = [];
  for (const [, entry] of prevIdMap.entries()) {
    const dupRows = entry.rows;
    if (dupRows.length <= 1) continue;
    const displayId = entry.displayId;
    duplicatePreviousIds.push({
      id: displayId,
      count: dupRows.length,
      occurrences: dupRows.map((item) => ({
        rowNumber: item.rowNumber,
        householdNo: item.data.household_no || '(ဗလာ)',
        name: item.data.name || '(မဖြည့်ထား)',
        dob: item.data.date_of_birth || '',
        rawValue: item.data.previous_id_no || '',
      })),
    });
    const allRowNums = dupRows.map((r) => r.rowNumber);
    for (const item of dupRows) {
      const others = allRowNums.filter((n) => n !== item.rowNumber).join(', ');
      addRowError(
        item.rowNumber,
        item.data,
        'ယခင်အမှတ်စဉ်',
        item.data.previous_id_no,
        `ယခင်အမှတ်စဉ် "${displayId}" သည် Row ${others} နှင့် ထပ်နေပါသည် (Duplicate Previous ID across rows: ${allRowNums.join(', ')})`
      );
    }
  }
  duplicatePreviousIds.sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  const duplicatePreviousIdCount = duplicatePreviousIds.length;
  const duplicatePreviousIdRowsCount = duplicatePreviousIds.reduce((sum, g) => sum + g.count, 0);

  // Rule 2C: Dedicated Duplicate Person Finder (Name + DOB + Father's Name, with Mother's Name fallback)
  const duplicatePersons = [];
  const flaggedPersonPairs = new Set();
  const makePairKey = (r1, r2) => `${Math.min(r1, r2)}-${Math.max(r1, r2)}`;
  const isBlankFather = (rowItem) => {
    const f = cleanText(rowItem?.data?.fathers_name);
    return !f || f === '-';
  };

  for (const [personKey, dupRows] of personMap.entries()) {
    if (dupRows.length <= 1) continue;
    const allRowNums = dupRows.map((r) => r.rowNumber);
    duplicatePersons.push({
      key: `father::${personKey}`,
      name: dupRows[0].data.name || '(မဖြည့်ထား)',
      dob: dupRows[0].data.date_of_birth || '',
      parentName: dupRows[0].data.fathers_name || '',
      matchType: 'father',
      count: dupRows.length,
      occurrences: dupRows.map((item) => ({
        rowNumber: item.rowNumber,
        householdNo: item.data.household_no || '(ဗလာ)',
        name: item.data.name || '(မဖြည့်ထား)',
        dob: item.data.date_of_birth || '',
        fathersName: item.data.fathers_name || '',
        mothersName: item.data.mothers_name || '',
        relationship: item.data.household_relationship || '',
      })),
    });
    for (let i = 0; i < dupRows.length; i++) {
      for (let j = i + 1; j < dupRows.length; j++) {
        flaggedPersonPairs.add(makePairKey(dupRows[i].rowNumber, dupRows[j].rowNumber));
      }
    }
    for (const item of dupRows) {
      const others = allRowNums.filter((n) => n !== item.rowNumber).join(', ');
      addRowError(
        item.rowNumber,
        item.data,
        'လူပုဂ္ဂိုလ် ထပ်နေမှု',
        `${item.data.name} (${item.data.date_of_birth})`,
        `အမည် "${item.data.name}"၊ မွေးသက္ကရာဇ် "${item.data.date_of_birth}" နှင့် အဖေရဲ့အမည် "${item.data.fathers_name}" တူညီသူ Row ${others} တွင် ထပ်မံတွေ့ရှိပါသည် (Duplicate person across rows: ${allRowNums.join(', ')})`
      );
    }
  }

  for (const [motherKey, dupRows] of personMotherFallbackMap.entries()) {
    if (dupRows.length <= 1) continue;
    if (!dupRows.some((r) => isBlankFather(r))) continue;
    const involvedInFallback = new Map();
    for (const item of dupRows) {
      const unflaggedOthers = dupRows.filter(
        (other) =>
          other.rowNumber !== item.rowNumber &&
          !flaggedPersonPairs.has(makePairKey(item.rowNumber, other.rowNumber)) &&
          (isBlankFather(item) || isBlankFather(other))
      );
      if (unflaggedOthers.length === 0) continue;
      involvedInFallback.set(item.rowNumber, item);
      for (const other of unflaggedOthers) {
        involvedInFallback.set(other.rowNumber, other);
      }
      const otherNums = unflaggedOthers.map((r) => r.rowNumber);
      const involvedNums = [item.rowNumber, ...otherNums].sort((a, b) => a - b);
      addRowError(
        item.rowNumber,
        item.data,
        'လူပုဂ္ဂိုလ် ထပ်နေမှု',
        `${item.data.name} (${item.data.date_of_birth})`,
        `အမည် "${item.data.name}"၊ မွေးသက္ကရာဇ် "${item.data.date_of_birth}" နှင့် အမေရဲ့အမည် "${item.data.mothers_name}" တူညီသူ Row ${otherNums.join(', ')} တွင် ထပ်မံတွေ့ရှိပါသည် — အဖေရဲ့အမည် ဗလာဖြစ်နေသဖြင့် အမေရဲ့အမည်ဖြင့် စစ်ဆေးတွေ့ရှိခြင်းဖြစ်ပါသည် (Duplicate person via Mother's Name fallback across rows: ${involvedNums.join(', ')})`
      );
    }
    if (involvedInFallback.size > 1) {
      const sortedOccs = Array.from(involvedInFallback.values()).sort(
        (a, b) => a.rowNumber - b.rowNumber
      );
      duplicatePersons.push({
        key: `mother::${motherKey}`,
        name: sortedOccs[0].data.name || '(မဖြည့်ထား)',
        dob: sortedOccs[0].data.date_of_birth || '',
        parentName: sortedOccs[0].data.mothers_name || '',
        matchType: 'mother',
        count: sortedOccs.length,
        occurrences: sortedOccs.map((item) => ({
          rowNumber: item.rowNumber,
          householdNo: item.data.household_no || '(ဗလာ)',
          name: item.data.name || '(မဖြည့်ထား)',
          dob: item.data.date_of_birth || '',
          fathersName: item.data.fathers_name || '',
          mothersName: item.data.mothers_name || '',
          relationship: item.data.household_relationship || '',
        })),
      });
    }
  }
  duplicatePersons.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const duplicatePersonCount = duplicatePersons.length;
  const duplicatePersonRowsCount = duplicatePersons.reduce((sum, g) => sum + g.count, 0);

  // Rule 3D: Layer 3 Intra-File Occupation Fuzzy Typo Check + Layer 1/2 Row Errors (Hard Errors)
  const intraFileOccWarnings = detectIntraFileOccupationTypos(allRowsList);
  const intraFileOccFlaggedRows = new Set();
  for (const w of intraFileOccWarnings) {
    intraFileOccFlaggedRows.add(w.rowNumber);
    addRowError(w.rowNumber, w.data, w.field, w.value, w.issue);
  }
  for (const [rNum, w] of pendingRowOccErrors.entries()) {
    if (!intraFileOccFlaggedRows.has(rNum)) {
      addRowError(w.rowNumber, w.data, w.field, w.value, w.issue);
    }
  }

  // Rule 3A: Single District & Single Township per File (Hard Error)
  const formatRowRefs = (items, limit = 10) => {
    const nums = items.map((i) => i.rowNumber);
    return nums.length <= limit
      ? nums.join(', ')
      : `${nums.slice(0, limit).join(', ')}, +${nums.length - limit} more`;
  };

  if (districtRowsMap.size > 1) {
    const sortedDistricts = Array.from(districtRowsMap.entries()).sort(
      (a, b) => b[1].length - a[1].length
    );
    const summaryStr = sortedDistricts
      .map(([val, list]) => `"${val}" (${list.length} rows: Row ${formatRowRefs(list)})`)
      .join('၊ ');
    const primaryDistrict = sortedDistricts[0][0];
    for (const [distVal, list] of sortedDistricts) {
      if (distVal === primaryDistrict) continue;
      for (const item of list) {
        addRowError(
          item.rowNumber,
          item.data,
          'ခရိုင်',
          item.data.district,
          `ဖိုင်တစ်ဖိုင်တည်းတွင် ခရိုင်တစ်ခုထက်ပို၍ ပါဝင်နေပါသည် (${summaryStr}) — ခရိုင်တစ်ခုတည်းသာ ဖြစ်ရပါမည် (Multiple districts in one file: ${summaryStr})`
        );
      }
    }
  }

  if (townshipRowsMap.size > 1) {
    const sortedTownships = Array.from(townshipRowsMap.entries()).sort(
      (a, b) => b[1].length - a[1].length
    );
    const summaryStr = sortedTownships
      .map(([val, list]) => `"${val}" (${list.length} rows: Row ${formatRowRefs(list)})`)
      .join('၊ ');
    const primaryTownship = sortedTownships[0][0];
    for (const [twnVal, list] of sortedTownships) {
      if (twnVal === primaryTownship) continue;
      for (const item of list) {
        addRowError(
          item.rowNumber,
          item.data,
          'မြို့နယ်',
          item.data.township,
          `ဖိုင်တစ်ဖိုင်တည်းတွင် မြို့နယ်တစ်ခုထက်ပို၍ ပါဝင်နေပါသည် (${summaryStr}) — မြို့နယ်တစ်ခုတည်းသာ ဖြစ်ရပါမည် (Multiple townships in one file: ${summaryStr})`
        );
      }
    }
  }

  // Rule 3B: Segment-Level Myanmar Fuzzy Typo Detector
  const sortSegmentEntries = (segMap) =>
    Array.from(segMap.entries()).sort(
      (a, b) =>
        b[1].households.size - a[1].households.size || b[1].rows.length - a[1].rows.length
    );

  const checkSingleEntitySegments = (segMap, fieldLabel, entityLabelMm, entityLabelEn) => {
    if (segMap.size <= 1) return;
    const sorted = sortSegmentEntries(segMap);
    const [dominant, domEntry] = sorted[0];
    const baseDom = stripLocationSuffix(dominant);
    const domHH = domEntry.households.size;
    const domRows = domEntry.rows.length;
    const fullBreakdown = sorted
      .map(([val, e]) => `"${val}" (${e.households.size} အထစ / ${e.rows.length} ကြောင်း)`)
      .join('၊ ');

    for (let i = 1; i < sorted.length; i++) {
      const [minor, minorEntry] = sorted[i];
      const baseMinor = stripLocationSuffix(minor);
      const minorHH = minorEntry.households.size;
      const minorRows = minorEntry.rows.length;

      const isCloseTypo =
        !isDistinctLegitimatePair(baseMinor, baseDom) &&
        (toMyanmarSkeleton(baseMinor) === toMyanmarSkeleton(baseDom) ||
          (Math.min(baseMinor.length, baseDom.length) >= 3 &&
            getLevenshteinDistance(baseMinor, baseDom) <= 2));

      if (isCloseTypo) {
        const msg = `ရပ်ကွက်/အုပ်စုအမည် "${minor}" (${minorHH} အထစ / ${minorRows} ကြောင်း) သည် ဤဖိုင်တွင် အများဆုံးသုံးထားသော "${dominant}" (${domHH} အထစ / ${domRows} ကြောင်း) နှင့် စာလုံးပေါင်း ကွဲလွဲနေပါသည် — အုပ်စု/ရပ်ကွက် သီးခြားမကွဲသွားစေရန် "${dominant}" ဟု ပြင်ဆင်ပါ (Possible spelling typo of "${dominant}")`;
        for (const rowItem of minorEntry.rows) {
          addRowError(rowItem.rowNumber, rowItem.data, fieldLabel, minor, msg);
        }
      } else {
        const anchor = minorEntry.rows[0];
        addRowError(
          anchor.rowNumber,
          anchor.data,
          fieldLabel,
          minor,
          `ဖိုင်အတွင်း ${entityLabelMm} တစ်ခုထက်ပို၍ တွေ့ရှိပါသည်: ${fullBreakdown} (Multiple distinct ${entityLabelEn} values detected)`
        );
      }
    }
  };

  const checkMultiEntityFuzzyTypos = (segMap, fieldLabel, entityLabelMm, entityLabelEn) => {
    if (segMap.size <= 1) return;
    const sorted = sortSegmentEntries(segMap);
    const flaggedMinors = new Set();

    for (let i = 0; i < sorted.length; i++) {
      const [dominant, domEntry] = sorted[i];
      const baseDom = stripLocationSuffix(dominant);
      const domHH = domEntry.households.size;
      const domRows = domEntry.rows.length;

      for (let j = i + 1; j < sorted.length; j++) {
        const [minor, minorEntry] = sorted[j];
        if (flaggedMinors.has(minor)) continue;
        const baseMinor = stripLocationSuffix(minor);
        if (isDistinctLegitimatePair(baseMinor, baseDom)) continue;

        const isSkeletonMatch = toMyanmarSkeleton(baseMinor) === toMyanmarSkeleton(baseDom);
        const isCloseEdit =
          Math.min(baseMinor.length, baseDom.length) >= 3 &&
          getLevenshteinDistance(baseMinor, baseDom) <= 2 &&
          minorEntry.households.size < domEntry.households.size;

        if (isSkeletonMatch || isCloseEdit) {
          flaggedMinors.add(minor);
          const minorHH = minorEntry.households.size;
          const minorRows = minorEntry.rows.length;
          const msg = `${entityLabelMm} "${minor}" (${minorHH} အထစ / ${minorRows} ကြောင်း) သည် ဤဖိုင်တွင် အများဆုံးသုံးထားသော "${dominant}" (${domHH} အထစ / ${domRows} ကြောင်း) နှင့် စာလုံးပေါင်း ကွဲလွဲနေပါသည် — သီးခြားမကွဲသွားစေရန် "${dominant}" ဟု ပြင်ဆင်ပါ (Possible spelling typo of ${entityLabelEn} "${dominant}")`;
          for (const rowItem of minorEntry.rows) {
            addRowError(rowItem.rowNumber, rowItem.data, fieldLabel, minor, msg);
          }
        }
      }
    }
  };

  checkSingleEntitySegments(wardSegments, 'ရပ်ကွက်/ရွာ/အုပ်စု', 'ရပ်ကွက်', 'wards');
  checkSingleEntitySegments(groupSegments, 'ရပ်ကွက်/ရွာ/အုပ်စု', 'အုပ်စု', 'village groups');
  checkMultiEntityFuzzyTypos(villageSegments, 'ရပ်ကွက်/ရွာ/အုပ်စု', 'ကျေးရွာအမည်', 'village');
  checkMultiEntityFuzzyTypos(
    hnPrefixes,
    'အိမ်ထောင်စုနံပါတ်',
    'အိမ်ထောင်စုနံပါတ် ရှေ့ဆက်',
    'Household No. prefix'
  );

  // Rule 3B-ii: Whole-File Gazetteer Check (catches consistent typos across 100% of rows)
  const checkSegmentsAgainstGazetteer = (segMap, segType) => {
    for (const [segValue, entry] of segMap.entries()) {
      const gazErr = checkLocationSegmentGazetteer(segValue, segType);
      if (gazErr) {
        for (const rowItem of entry.rows) {
          addRowError(rowItem.rowNumber, rowItem.data, 'ရပ်ကွက်/ရွာ/အုပ်စု', segValue, gazErr);
        }
      }
    }
  };
  checkSegmentsAgainstGazetteer(wardSegments, 'ward');
  checkSegmentsAgainstGazetteer(groupSegments, 'group');
  checkSegmentsAgainstGazetteer(villageSegments, 'village');

  const segmentMapToSummary = (segMap) =>
    sortSegmentEntries(segMap).map(([value, entry]) => ({
      value,
      count: entry.rows.length,
      households: entry.households.size,
    }));

  const errors = [];
  const validRows = [];
  if (errorByRow.has(0)) {
    errors.push(errorByRow.get(0));
  }
  for (const item of allRowsList) {
    if (errorByRow.has(item.rowNumber)) {
      errors.push(errorByRow.get(item.rowNumber));
    } else if (validRowByRow.has(item.rowNumber)) {
      validRows.push(validRowByRow.get(item.rowNumber));
    }
  }

  const sheetNames = meta.sheetNames || [];
  const hiddenSheets = Array.isArray(meta.hiddenSheets) ? meta.hiddenSheets : [];
  const hasMultipleSheets = sheetNames.length > 1;
  const hasHiddenSheets = hiddenSheets.length > 0;
  const rawMerges = Array.isArray(meta.merges) ? meta.merges : [];
  const mergedCellRanges = rawMerges.map(encodeMergeRange).filter(Boolean);
  const hasMergedCells = mergedCellRanges.length > 0;

  const occupationWarningCount = errors.reduce(
    (acc, err) =>
      acc +
      (err.spellingIssues || []).filter((s) => s.field === 'အလုပ်အကိုင် စာလုံးပေါင်း').length,
    0
  );

  const fileSummary = {
    uniqueHouseholds: householdGroups.size,
    headCount,
    smartCardPeopleCount,
    duplicateTaangLandIds,
    duplicateTaangLandIdCount,
    duplicateTaangLandIdRowsCount,
    duplicatePreviousIds,
    duplicatePreviousIdCount,
    duplicatePreviousIdRowsCount,
    duplicatePersons,
    duplicatePersonCount,
    duplicatePersonRowsCount,
    totalPeople: processedCount,
    maleCount,
    femaleCount,
    blankFathersNameCount,
    blankMothersNameCount,
    missingBothParentsCount,
    blankOccupationCount,
    occupationWarningCount,
    formulaErrorCount,
    uniqueDistricts: mapToSortedCounts(
      new Map(Array.from(districtRowsMap.entries()).map(([k, v]) => [k, v.length]))
    ),
    uniqueTownships: mapToSortedCounts(
      new Map(Array.from(townshipRowsMap.entries()).map(([k, v]) => [k, v.length]))
    ),
    uniqueLocations: mapToSortedCounts(locationCountMap),
    uniqueGroups: segmentMapToSummary(groupSegments),
    uniqueWards: segmentMapToSummary(wardSegments),
    uniqueVillages: segmentMapToSummary(villageSegments),
    uniqueReligions: mapToSortedCounts(religionCountMap),
    uniqueNationalities: mapToSortedCounts(nationalityCountMap),
    uniqueOccupations: mapToSortedCounts(occupationCountMap),
    missingSequenceNumbers,
    mergedCellRanges,
    hiddenSheets,
  };

  return {
    totalRows: processedCount,
    errors,
    warnings,
    validRows,
    duplicateTaangLandIds,
    duplicatePreviousIds,
    duplicatePersons,
    isValid:
      errors.length === 0 &&
      !hasMultipleSheets &&
      !hasHiddenSheets &&
      !hasMergedCells &&
      missingStandardHeaders.length === 0 &&
      duplicateHeaders.length === 0,
    hasMultipleSheets,
    hasHiddenSheets,
    hiddenSheets,
    hasMergedCells,
    mergedCellRanges,
    formulaErrorCount,
    fileSummary,
    headerAnalysis: {
      matchedCount: matchedKeys.size,
      totalStandardCount: STANDARD_CSV_HEADERS.length,
      missingStandardHeaders,
      duplicateHeaders,
      unknownHeaders,
    },
    sheetNames,
  };
};
