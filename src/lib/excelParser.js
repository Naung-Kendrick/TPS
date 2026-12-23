import ExcelJS from 'exceljs';
import { cleanText } from './hdc/myanmarTextUtils.js';
import { formatDateCellToMyanmar, isExcelFormulaError } from './hdc/fieldValidators.js';

const toMyanmarDigits = (val) => {
  if (val === null || val === undefined || val === '') return '';
  const map = { '0': '၀', '1': '၁', '2': '၂', '3': '၃', '4': '၄', '5': '၅', '6': '၆', '7': '၇', '8': '၈', '9': '၉' };
  return String(val).replace(/[0-9]/g, (d) => map[d]);
};

const flattenRichText = (richText) =>
  Array.isArray(richText) ? richText.map((part) => part?.text ?? '').join('') : '';

const extractExcelJsCellValue = (cell, rowNumber, colIndex, formulaErrors) => {
  if (!cell) return '';
  const rawVal = cell.value;
  if (rawVal === null || rawVal === undefined) return '';

  if (rawVal instanceof Date) {
    return formatDateCellToMyanmar(rawVal);
  }

  if (typeof rawVal === 'object') {
    // Direct cell error object: { error: '#REF!' }
    if ('error' in rawVal && rawVal.error) {
      const errToken = String(rawVal.error).trim();
      formulaErrors.push({ rowNumber, colIndex, cellAddress: cell.address, error: errToken });
      return errToken;
    }

    // Formula cell: { formula, result } or { sharedFormula, result }
    if ('formula' in rawVal || 'sharedFormula' in rawVal) {
      const res = rawVal.result;
      if (res === null || res === undefined) return '';
      if (res instanceof Date) return formatDateCellToMyanmar(res);
      if (typeof res === 'object') {
        if ('error' in res && res.error) {
          const errToken = String(res.error).trim();
          formulaErrors.push({ rowNumber, colIndex, cellAddress: cell.address, error: errToken });
          return errToken;
        }
        if (Array.isArray(res.richText)) {
          return flattenRichText(res.richText);
        }
      }
      if (typeof res === 'string' && isExcelFormulaError(res)) {
        const errToken = cleanText(res);
        formulaErrors.push({ rowNumber, colIndex, cellAddress: cell.address, error: errToken });
        return errToken;
      }
      if (typeof res === 'number') {
        const fmt = String(cell.numFmt || '');
        if (fmt.includes('0455') || fmt.includes('455')) {
          return toMyanmarDigits(res);
        }
      }
      return res;
    }

    // Rich text cell: { richText: [{ text }, ...] }
    if (Array.isArray(rawVal.richText)) {
      return flattenRichText(rawVal.richText);
    }

    // Hyperlink cell: { text, hyperlink }
    if ('hyperlink' in rawVal && 'text' in rawVal) {
      if (rawVal.text && typeof rawVal.text === 'object' && Array.isArray(rawVal.text.richText)) {
        return flattenRichText(rawVal.text.richText);
      }
      return rawVal.text !== null && rawVal.text !== undefined ? String(rawVal.text) : '';
    }
  }

  if (typeof rawVal === 'string' && isExcelFormulaError(rawVal)) {
    const errToken = cleanText(rawVal);
    formulaErrors.push({ rowNumber, colIndex, cellAddress: cell.address, error: errToken });
    return errToken;
  }

  if (typeof rawVal === 'number') {
    const fmt = String(cell.numFmt || '');
    if (fmt.includes('0455') || fmt.includes('455')) {
      return toMyanmarDigits(rawVal);
    }
    return String(rawVal);
  }

  return rawVal;
};

/**
 * Parses an `.xlsx` ArrayBuffer with full HDC metadata extraction:
 *   - sheetNames & hiddenSheets (`hidden` / `veryHidden`)
 *   - merged cell ranges (`firstSheet.model.merges`)
 *   - Excel formula errors (`#REF!`, `#N/A`, `#VALUE!`, etc.)
 *   - Timezone-safe UTC+12h Date conversion to Myanmar `dd.mm.yyyy`
 */
export async function parseExcelArrayBufferWithMeta(arrayBuffer) {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(arrayBuffer);
  } catch (err) {
    throw new Error(
      `Excel ဖိုင် (.xlsx) ကို ဖတ်ရှု၍ မရပါ — ဖိုင်ပျက်စီးနေခြင်း သို့မဟုတ် Password ခံထားခြင်း ဖြစ်နိုင်ပါသည် (${err?.message || 'Unable to parse .xlsx file'})`
    );
  }

  const sheetNames = workbook.worksheets.map((ws) => ws.name);
  const hiddenSheets = workbook.worksheets
    .filter((ws) => ws.state === 'hidden' || ws.state === 'veryHidden')
    .map((ws) => ws.name);

  if (workbook.worksheets.length === 0) {
    return { jsonData: [], sheetNames: [], hiddenSheets: [], merges: [], formulaErrors: [] };
  }

  const firstSheet = workbook.worksheets[0];
  const merges = Array.isArray(firstSheet.model?.merges) ? [...firstSheet.model.merges] : [];
  const formulaErrors = [];

  const rowCount = firstSheet.rowCount || 0;
  let colCount = firstSheet.columnCount || 0;
  if (rowCount >= 1) {
    const headerRow = firstSheet.getRow(1);
    colCount = Math.max(colCount, headerRow.cellCount || 0, headerRow.actualCellCount || 0);
  }

  const jsonData = [];
  for (let r = 1; r <= rowCount; r++) {
    const row = firstSheet.getRow(r);
    const effectiveCols = Math.max(colCount, row.cellCount || 0);
    const outRow = [];
    for (let c = 1; c <= effectiveCols; c++) {
      const cell = row.getCell(c);
      outRow.push(extractExcelJsCellValue(cell, r, c - 1, formulaErrors));
    }
    jsonData.push(outRow);
  }

  return { jsonData, sheetNames, hiddenSheets, merges, formulaErrors };
}

/**
 * Parses an uploaded `.xlsx` File with full HDC structural & formula-error metadata.
 * Legacy binary `.xls` files are strictly rejected for security.
 *
 * @param {File} file
 */
export async function parseExcelWithMeta(file) {
  if (!file) {
    throw new Error('ဖိုင် မတွေ့ရှိပါ (No file provided)');
  }
  const name = String(file.name || '').toLowerCase();
  if (name.endsWith('.xls') && !name.endsWith('.xlsx')) {
    throw new Error('Legacy .xls files are not supported for security reasons. Please save the file as .xlsx or .csv and upload again.');
  }
  const buffer = await file.arrayBuffer();
  return parseExcelArrayBufferWithMeta(buffer);
}

const FORBIDDEN_HEADER_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Backward-compatible AoA parser (rejects multi-sheet, hidden-sheet, and merged-cell workbooks).
 *
 * @param {File} file
 * @returns {Promise<string[][]>}
 */
export async function parseExcelToAoA(file) {
  const { jsonData, sheetNames, hiddenSheets, merges } = await parseExcelWithMeta(file);
  if (sheetNames.length === 0) {
    throw new Error('Excel file has no sheets.');
  }
  if (sheetNames.length > 1) {
    throw new Error(`Excel workbook must contain only 1 sheet (found ${sheetNames.length} sheets). Please keep a single sheet and upload again.`);
  }
  if (hiddenSheets.length > 0) {
    throw new Error(`Hidden Excel sheets are not allowed (${hiddenSheets.join(', ')}). Please remove hidden sheets and upload again.`);
  }
  if (merges.length > 0) {
    throw new Error(`Merged cells are not allowed in Excel uploads (${merges.slice(0, 5).join(', ')}). Please unmerge cells and upload again.`);
  }
  return jsonData
    .filter((row) => row.some((v) => String(v ?? '').trim() !== ''))
    .map((row) => row.map((v) => (v === null || v === undefined ? '' : String(v))));
}

/**
 * Backward-compatible header-keyed object parser matching PapaParse `{ header: true }` output.
 *
 * @param {File} file
 * @returns {Promise<Record<string, string>[]>}
 */
export async function parseExcelToHeaderObjects(file) {
  const matrix = await parseExcelToAoA(file);
  if (!matrix || matrix.length < 2) return [];

  const headers = matrix[0].map((h) => String(h ?? '').trim().replace(/\s+/g, ' '));
  return matrix.slice(1).map((row) => {
    const obj = {};
    headers.forEach((hdr, idx) => {
      if (hdr && !FORBIDDEN_HEADER_KEYS.has(hdr)) {
        Object.defineProperty(obj, hdr, {
          value: row[idx] !== undefined && row[idx] !== null ? String(row[idx]) : '',
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    });
    return obj;
  });
}
