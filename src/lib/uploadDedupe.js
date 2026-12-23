import {
  normalizeWhitespace,
  normalizeDateOfBirth,
  normalizeTaangLandId,
  formatHouseholdNo,
} from './householdValidation.js';

const SMART_CARD_PLACEHOLDERS = new Set(['-', '—', '–', 'n/a', 'na', 'null', 'none', 'မရှိ']);

/**
 * Normalize text for duplicate matching: strips zero-width characters,
 * collapses whitespace, and trims.
 */
export const normalizeMatchText = (value) => {
  if (value === null || value === undefined) return '';
  return normalizeWhitespace(String(value));
};

/**
 * Normalize Ta'ang Land ID (Smart Card) for duplicate matching.
 * Returns '' for blanks or placeholder strings so placeholders never collide.
 */
export const normalizeSmartCardForMatch = (value) => {
  const cleaned = normalizeMatchText(normalizeTaangLandId(normalizeMatchText(value)));
  if (!cleaned) return '';
  if (SMART_CARD_PLACEHOLDERS.has(cleaned.toLowerCase())) return '';
  return cleaned;
};

/**
 * Build row-level composite person key:
 *   `${township}||${household_no}||${name}||${date_of_birth}`
 * Supports adding new family members to an existing household without skipping them.
 */
export const buildPersonCompositeKey = (row) => {
  if (!row) return '';
  const township = normalizeMatchText(row.township);
  const householdNo = formatHouseholdNo(normalizeMatchText(row.household_no));
  const name = normalizeMatchText(row.name);
  const dob = normalizeDateOfBirth(normalizeMatchText(row.date_of_birth));
  if (!township || !householdNo || !name || !dob) return '';
  return `${township}||${householdNo}||${name}||${dob}`;
};

/**
 * Expand household_no query values to include both spaced ("A - 1") and
 * compact ("A-1") hyphen forms so older DB records with different hyphen spacing match.
 */
export const buildHouseholdNoLookupValues = (rows) => {
  const set = new Set();
  for (const row of rows || []) {
    const raw = normalizeMatchText(row?.household_no);
    if (!raw) continue;
    const formatted = formatHouseholdNo(raw);
    const compact = formatted.replace(/\s*-\s*/g, '-');
    if (formatted) set.add(formatted);
    if (compact) set.add(compact);
    if (raw) set.add(raw);
  }
  return [...set];
};

/**
 * Collect unique non-placeholder Smart Card IDs from parsed rows.
 */
export const buildSmartCardLookupValues = (rows) => {
  const set = new Set();
  for (const row of rows || []) {
    const id = normalizeSmartCardForMatch(row?.taang_land_id_no);
    if (id) set.add(id);
  }
  return [...set];
};

/**
 * Split an array into fixed-size chunks for safe PostgREST `.in()` queries.
 */
export const chunkArray = (arr, chunkSize = 150) => {
  const chunks = [];
  if (!Array.isArray(arr) || arr.length === 0) return chunks;
  for (let i = 0; i < arr.length; i += chunkSize) {
    chunks.push(arr.slice(i, i + chunkSize));
  }
  return chunks;
};

/**
 * Partition validated upload rows into `newRowsToInsert` and `skippedExistingRows`.
 * Matches against:
 *   1. Existing DB person composite key (`township||household_no||name||date_of_birth`)
 *   2. Existing DB non-empty normalized `taang_land_id_no`
 *   3. In-file duplicates (same composite key or same non-empty Smart Card earlier in the upload)
 */
export const partitionUploadRows = (processedData, existingDbRows) => {
  const dbPersonKeys = new Set();
  const dbSmartCardKeys = new Set();

  for (const dbRow of existingDbRows || []) {
    const pKey = buildPersonCompositeKey(dbRow);
    if (pKey) dbPersonKeys.add(pKey);
    const scKey = normalizeSmartCardForMatch(dbRow?.taang_land_id_no);
    if (scKey) dbSmartCardKeys.add(scKey);
  }

  const seenInFilePersonKeys = new Set();
  const seenInFileSmartCardKeys = new Set();

  const newRowsToInsert = [];
  const skippedExistingRows = [];

  for (let i = 0; i < (processedData || []).length; i++) {
    const row = processedData[i];
    const pKey = buildPersonCompositeKey(row);
    const scKey = normalizeSmartCardForMatch(row?.taang_land_id_no);

    let skipReason = null;
    if (pKey && dbPersonKeys.has(pKey)) {
      skipReason = 'Existing Person';
    } else if (scKey && dbSmartCardKeys.has(scKey)) {
      skipReason = 'Existing Smart Card';
    } else if (pKey && seenInFilePersonKeys.has(pKey)) {
      skipReason = 'Duplicate in File (Person)';
    } else if (scKey && seenInFileSmartCardKeys.has(scKey)) {
      skipReason = 'Duplicate in File (Smart Card)';
    }

    if (skipReason) {
      skippedExistingRows.push({
        ...row,
        _skipReason: skipReason,
        _rowNumber: row._sourceRow ?? (i + 2),
      });
    } else {
      if (pKey) seenInFilePersonKeys.add(pKey);
      if (scKey) seenInFileSmartCardKeys.add(scKey);
      newRowsToInsert.push(row);
    }
  }

  return { newRowsToInsert, skippedExistingRows };
};
