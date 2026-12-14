import React, { useState, useRef } from 'react';
import Papa from 'papaparse';
import { parseExcelToHeaderObjects } from '../lib/excelParser';
import { supabase } from '../lib/supabase';
import { pushNotification, NOTIF_TYPES } from '../lib/notifications';
import { AlertCircle, X, CheckCircle2, Upload, FileSpreadsheet, Loader2, FileJson, Table, FolderUp } from 'lucide-react';
import {
  normalizeWhitespace,
  normalizeCommaList,
  cleanHouseNo,
  normalizeTaangLandId,
  normalizePreviousId,
  getPreviousIdRawValue,
  normalizeDateOfBirth,
  normalizeGender,
  autoCorrectDistrict,
  autoCorrectTownship,
  autoCorrectWardVillageGroup,
  getWardVillageGroupTypes,
  formatHouseholdNo,
  collectHouseholdMemberIssues,
} from '../lib/householdValidation';

// Audio chime notifications for upload success and validation errors using Web Audio API
const playUploadSuccessSound = () => {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, ctx.currentTime + i * 0.09);
      gain.gain.setValueAtTime(0.18, ctx.currentTime + i * 0.09);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.09 + 0.2);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.09);
      osc.stop(ctx.currentTime + i * 0.09 + 0.2);
    });
  } catch (e) {
    console.warn('Audio playback error:', e);
  }
};

const playUploadFailureSound = () => {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();

    const notes = [174.61, 138.59];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, ctx.currentTime + i * 0.12);
      gain.gain.setValueAtTime(0.2, ctx.currentTime + i * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.12 + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.12);
      osc.stop(ctx.currentTime + i * 0.12 + 0.25);
    });
  } catch (e) {
    console.warn('Audio playback error:', e);
  }
};

// Upload safety limits (fail-closed bounds for single file, multi-file, and folder uploads)
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;       // 15 MB per file
const MAX_TOTAL_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB combined per folder/batch
const MAX_FOLDER_FILES = 100;                    // Max supported data files per folder/batch
const MAX_FOLDER_DEPTH = 10;                     // Max directory recursion depth on drop
const MAX_UPLOAD_ROWS = 50000;                   // Max combined rows per upload

const SUPPORTED_EXTENSIONS = ['.xlsx', '.csv', '.json'];

// Ignore OS / Office temporary or hidden files commonly present inside folders
const isIgnoredSystemFile = (fileName) => {
  const base = (fileName || '').split(/[\\/]/).pop() || '';
  const lower = base.toLowerCase();
  return (
    base.startsWith('~$') ||
    base.startsWith('.') ||
    lower === 'thumbs.db' ||
    lower === 'desktop.ini'
  );
};

// Recursively collect files from a dropped FileSystemEntry (bounded by depth & file count)
const readDirectoryEntries = (dirReader) =>
  new Promise((resolve, reject) => {
    const allEntries = [];
    const readBatch = () => {
      dirReader.readEntries(
        (batch) => {
          if (!batch || batch.length === 0) {
            resolve(allEntries);
          } else {
            allEntries.push(...batch);
            readBatch();
          }
        },
        (err) => reject(err)
      );
    };
    readBatch();
  });

const traverseFileSystemEntry = async (entry, depth = 0, out = [], counter = { scanned: 0 }) => {
  if (!entry || depth > MAX_FOLDER_DEPTH) return out;
  // Hard cap on total scanned entries to prevent DoS from huge system folders
  if (counter.scanned > MAX_FOLDER_FILES * 5) return out;
  counter.scanned += 1;

  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => {
      entry.file(resolve, reject);
    });
    const displayName = (entry.fullPath || file.name || '').replace(/^\/+/, '');
    out.push({ file, displayName });
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    const children = await readDirectoryEntries(reader);
    for (const child of children) {
      await traverseFileSystemEntry(child, depth + 1, out, counter);
      if (counter.scanned > MAX_FOLDER_FILES * 5) break;
    }
  }
  return out;
};

const extractDroppedFileEntries = async (dataTransfer) => {
  const items = Array.from(dataTransfer?.items || []);
  const supportsEntries = items.length > 0 && typeof items[0].webkitGetAsEntry === 'function';

  if (supportsEntries) {
    const collected = [];
    let sawDirectory = false;
    const counter = { scanned: 0 };
    for (const item of items) {
      if (item.kind !== 'file') continue;
      const entry = item.webkitGetAsEntry();
      if (!entry) continue;
      if (entry.isDirectory) sawDirectory = true;
      await traverseFileSystemEntry(entry, 0, collected, counter);
    }
    return { entries: collected, isFolderDrop: sawDirectory || collected.length > 1 };
  }

  const files = Array.from(dataTransfer?.files || []);
  return {
    entries: files.map((file) => ({
      file,
      displayName: file.webkitRelativePath || file.name,
    })),
    isFolderDrop: files.length > 1,
  };
};

// Ensure the Supabase auth session is present and not expired before DB reads/writes.
const ensureActiveSession = async () => {
  const { data: { session } } = await supabase.auth.getSession();
  const isNearExpiry = !session?.expires_at || (session.expires_at * 1000) <= (Date.now() + 60_000);
  if (session && !isNearExpiry) return session;

  const { data: refreshed, error: refreshErr } = await supabase.auth.refreshSession();
  if (refreshErr || !refreshed?.session) {
    return null;
  }
  return refreshed.session;
};

const isAuthError = (err) => {
  if (!err) return false;
  const msg = (err.message || '').toLowerCase();
  return (
    err.status === 401 ||
    err.status === 403 ||
    err.code === 'PGRST301' ||
    err.code === '42501' ||
    msg.includes('unauthorized') ||
    msg.includes('jwt') ||
    msg.includes('permission denied')
  );
};

// Shared: run validation + Supabase upsert for a flat array of parsed rows
const processAndUpload = async (
  formattedData,
  setValidationErrors,
  setShowModal,
  setLoading,
  setSuccessMsg,
  setErrorMsg,
  onUploadSuccess,
  resetInputs,
  setProgress,
  showUploadConfirm,
  user = null,
  fileCount = 1
) => {
  if (formattedData.length > MAX_UPLOAD_ROWS) {
    throw new Error(`Upload exceeds maximum allowed ${MAX_UPLOAD_ROWS.toLocaleString()} rows per upload. Please split into smaller files or folders.`);
  }

  const districtFilter = (user?.access_level && user?.access_level !== 'central' && user?.allowed_districts?.length > 0)
    ? user.allowed_districts : null;
  const townshipFilter = ((user?.access_level === 'township' || user?.access_level === 'sub_township') && user?.allowed_townships?.length > 0)
    ? user.allowed_townships : null;

  const errorsFound = [];

  // Process each row and add ward_village_group_type as array
  const processedData = [];
  
  formattedData.forEach((parsedRow, index) => {
    // Get all types from comma-separated ward_village_group
    const types = getWardVillageGroupTypes(parsedRow.ward_village_group);
    
    // Create record with types array
    const processedRow = {
      ...parsedRow,
      ward_village_group_type: types // Array: ['village', 'group'] or ['ward'] etc.
    };
    processedData.push(processedRow);
    
    // Validate required fields + unified Rule.md checks
    const missingFields = [];
    if (!parsedRow.name || parsedRow.name.trim() === '') missingFields.push('Name');
    if (!parsedRow.household_no || parsedRow.household_no.trim() === '' || parsedRow.household_no === 'UNKNOWN-1') missingFields.push('Household No.');
    if (!parsedRow.date_of_birth || parsedRow.date_of_birth.trim() === '') missingFields.push('Date of Birth');
    if (!parsedRow.ward_village_group || parsedRow.ward_village_group.trim() === '') missingFields.push('Ward/Village/Group');
    if (!parsedRow.township || parsedRow.township.trim() === '') missingFields.push('Township');
    if (!parsedRow.district || parsedRow.district.trim() === '') missingFields.push('District');
    if (!parsedRow.gender || parsedRow.gender.trim() === '') missingFields.push('Gender');
    if (!parsedRow.household_relationship || parsedRow.household_relationship.trim() === '') missingFields.push('Household Relationship');

    const spellingIssues = collectHouseholdMemberIssues(parsedRow, {
      checkZawgyi: false,
      checkSpelling: false,
    });

    // Geographic scope enforcement matching account permissions
    if (townshipFilter && (!parsedRow.township || !townshipFilter.includes(parsedRow.township))) {
      spellingIssues.push(`မြို့နယ်ခွင့်ပြုချက် မရှိပါ (Unauthorized township "${parsedRow.township || '-'}" for your account)`);
    } else if (districtFilter && (!parsedRow.district || !districtFilter.includes(parsedRow.district))) {
      spellingIssues.push(`ခရိုင်ခွင့်ပြုချက် မရှိပါ (Unauthorized district "${parsedRow.district || '-'}" for your account)`);
    }

    if (missingFields.length > 0 || spellingIssues.length > 0) {
      errorsFound.push({
        fileName: parsedRow._sourceFile || null,
        rowNumber: parsedRow._sourceRow ?? (index + 2),
        name: parsedRow.name || 'No Name Provided',
        missingFields: missingFields.length > 0 ? missingFields.join(', ') : null,
        spellingIssues: spellingIssues.length > 0 ? spellingIssues : null,
      });
    }
  });

  if (errorsFound.length > 0) {
    setValidationErrors(errorsFound);
    setShowModal(true);
    setLoading(false);
    setProgress({ current: 0, total: 0, stage: '', unit: 'Row' });
    playUploadFailureSound();
    resetInputs();
    return;
  }

  // ── Confirmation Gate: pause and ask user YES / NO before touching the DB ──
  const confirmed = await showUploadConfirm(processedData.length, fileCount);
  if (!confirmed) {
    setLoading(false);
    setProgress({ current: 0, total: 0, stage: '', unit: 'Row' });
    resetInputs();
    return;
  }

  let successCount = 0;
  let dbErrors = [];

  // Verify/refresh Supabase JWT before inserting so expired sessions never fail silently as anon (401)
  const activeSession = await ensureActiveSession();
  if (!activeSession) {
    setErrorMsg('Your login session has expired. Please refresh or sign in again before uploading.');
    playUploadFailureSound();
    setLoading(false);
    setProgress({ current: 0, total: 0, stage: '', unit: 'Row' });
    resetInputs();
    return;
  }

  // Prepare rows for insertion: strip non-column metadata fields and omit empty submission_date
  const rowsToInsert = [];
  const insertSourceIndex = []; // maps batch index → original row index for error reporting
  for (let i = 0; i < processedData.length; i++) {
    const cleanRow = { ...processedData[i] };
    delete cleanRow.address;
    delete cleanRow._sourceFile;
    delete cleanRow._sourceRow;
    if (!cleanRow.submission_date || String(cleanRow.submission_date).trim() === '') {
      delete cleanRow.submission_date;
    }
    rowsToInsert.push(cleanRow);
    insertSourceIndex.push(i);
  }

  // Insert in batches; on batch failure, retry per-row to attribute errors
  const INSERT_BATCH = 200;
  for (let i = 0; i < rowsToInsert.length; i += INSERT_BATCH) {
    const batch = rowsToInsert.slice(i, i + INSERT_BATCH);

    // Update progress for upload phase
    if (setProgress) {
      setProgress({
        current: Math.min(i + INSERT_BATCH, rowsToInsert.length),
        total: rowsToInsert.length,
        stage: `Uploading to database... ${Math.min(i + INSERT_BATCH, rowsToInsert.length)}/${rowsToInsert.length}`,
        unit: 'Row',
      });
    }

    const { error: batchErr } = await supabase.from('households').insert(batch);
    if (!batchErr) {
      successCount += batch.length;
    } else {
      console.error('[processAndUpload] Batch insert error:', batchErr);
      // If unauthorized / forbidden or session expired, don't retry 200 times
      if (isAuthError(batchErr)) {
        dbErrors.push(`Authentication / Access Error: ${batchErr.message || 'Unauthorized (401). Please sign out and sign in again.'}`);
        break;
      }

      // Batch failed — fall back to per-row inserts so we can identify which row(s) broke
      for (let j = 0; j < batch.length; j++) {
        const { error: rowErr } = await supabase.from('households').insert(batch[j]);
        if (rowErr) {
          const originalIdx = insertSourceIndex[i + j];
          const srcRow = processedData[originalIdx];
          const srcPrefix = srcRow?._sourceFile ? `${srcRow._sourceFile} ` : '';
          dbErrors.push(`${srcPrefix}Row ${srcRow?._sourceRow ?? (originalIdx + 2)}: ${rowErr.message}`);
        } else {
          successCount++;
        }
      }
    }
  }

  const parts = [];
  if (fileCount > 1) parts.push(`${fileCount} files processed`);
  if (successCount > 0) parts.push(`✓ Inserted ${successCount} new records`);
  if (dbErrors.length > 0) parts.push(`${dbErrors.length} DB errors`);
  const msg = parts.join(' | ') || 'No changes made.';

  if (dbErrors.length > 0 && successCount === 0) {
    setSuccessMsg(null);
    setErrorMsg(`${msg} — ${dbErrors[0]}`);
    playUploadFailureSound();
  } else {
    setSuccessMsg(msg);
    if (dbErrors.length > 0) {
      setErrorMsg(`${dbErrors.length} DB error(s): ${dbErrors[0]}`);
    }
    if (successCount > 0) {
      playUploadSuccessSound();
      pushNotification({
        type: NOTIF_TYPES.UPLOAD,
        title: 'Upload Complete',
        message: msg,
      });
    }
  }
  if (onUploadSuccess && successCount > 0) onUploadSuccess();
  setLoading(false);
  setProgress({ current: 0, total: 0, stage: '', unit: 'Row' });
  resetInputs();
};

const CsvUploader = ({ onUploadSuccess, user }) => {
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0, stage: '', unit: 'Row' });
  const [successMsg, setSuccessMsg] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [validationErrors, setValidationErrors] = useState([]); // Modal state
  const [showModal, setShowModal] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef(null);
  const folderInputRef = useRef(null);

  const resetInputs = () => {
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (folderInputRef.current) folderInputRef.current.value = '';
  };

  // ── Upload Confirmation Modal state ──
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [confirmRecordCount, setConfirmRecordCount] = useState(0);
  const [confirmFileCount, setConfirmFileCount] = useState(1);
  const confirmResolverRef = useRef(null); // holds the Promise resolve fn

  // Call this to pause execution and wait for user YES/NO.
  // Returns a Promise<boolean> that resolves when the user clicks a button.
  const showUploadConfirm = (recordCount, fileCount = 1) => {
    setConfirmRecordCount(recordCount);
    setConfirmFileCount(fileCount);
    setShowConfirmModal(true);
    return new Promise((resolve) => {
      confirmResolverRef.current = resolve;
    });
  };

  const handleConfirmYes = () => {
    setShowConfirmModal(false);
    if (confirmResolverRef.current) confirmResolverRef.current(true);
    confirmResolverRef.current = null;
  };

  const handleConfirmNo = () => {
    setShowConfirmModal(false);
    if (confirmResolverRef.current) confirmResolverRef.current(false);
    confirmResolverRef.current = null;
  };

  // Per-file JSON parser — returns formattedData with source file/row metadata
  const parseJsonFile = async (file, displayName) => {
    const text = await file.text();
    const parsed = JSON.parse(text);

    let households = [];
    if (Array.isArray(parsed)) {
      households = parsed;
    } else if (parsed && Array.isArray(parsed.households)) {
      households = parsed.households;
    } else if (parsed && Array.isArray(parsed.data)) {
      households = parsed.data;
    } else if (parsed && Array.isArray(parsed.records)) {
      households = parsed.records;
    } else if (parsed) {
      households = [parsed];
    }

    const norm = (v) => normalizeWhitespace(v || '');
    const formattedData = [];

    for (const hh of households) {
      const hhId = hh.household_id || hh.household_no || 'UNKNOWN';
      const loc = hh.location || {
        house_no: hh.house_no,
        ward_village: hh.ward_village_group || hh.ward_village,
        township: hh.township,
        district: hh.district
      };
      const members = Array.isArray(hh.members) ? hh.members : (Array.isArray(hh.family_members) ? hh.family_members : []);

      if (members.length > 0) {
        for (const m of members) {
          formattedData.push({
            household_no: formatHouseholdNo(norm(hhId)),
            name: norm(m.name),
            date_of_birth: normalizeDateOfBirth(m.dob || m.date_of_birth),
            gender: normalizeGender(m.gender),
            fathers_name: norm(m.fathers_name || m.father_name),
            mothers_name: norm(m.mothers_name || m.mother_name),
            household_relationship: norm(m.relationship || m.household_relationship),
            occupation: norm(m.occupation),
            previous_id_no: normalizePreviousId(m.previous_id_no || m.nrc || ''),
            taang_land_id_no: normalizeTaangLandId(m.taang_land_id_no || ''),
            nationality: norm(m.nationality),
            resident_status: norm(m.resident_status),
            religious: norm(m.religious),
            house_no: norm(cleanHouseNo(loc.house_no || m.house_no)),
            ward_village_group: normalizeCommaList(norm(loc.ward_village || loc.ward_village_group || m.ward_village_group)),
            township: autoCorrectTownship(norm(loc.township || m.township)),
            district: autoCorrectDistrict(norm(loc.district || m.district)),
            submission_date: normalizeWhitespace(m.submission_date),
            address: norm(`${cleanHouseNo(loc.house_no || m.house_no) || ''}, ${loc.ward_village || m.ward_village_group || ''}, ${loc.township || m.township || ''}, ${loc.district || m.district || ''}`),
            _sourceFile: displayName,
            _sourceRow: formattedData.length + 2,
          });
        }
      } else if (hh.name && (hh.household_no || hh.household_id)) {
        formattedData.push({
          household_no: formatHouseholdNo(norm(hh.household_no || hh.household_id)),
          name: norm(hh.name),
          date_of_birth: normalizeDateOfBirth(hh.dob || hh.date_of_birth),
          gender: normalizeGender(hh.gender),
          fathers_name: norm(hh.fathers_name || hh.father_name),
          mothers_name: norm(hh.mothers_name || hh.mother_name),
          household_relationship: norm(hh.relationship || hh.household_relationship),
          occupation: norm(hh.occupation),
          previous_id_no: normalizePreviousId(hh.previous_id_no || hh.nrc || ''),
          taang_land_id_no: normalizeTaangLandId(hh.taang_land_id_no || ''),
          nationality: norm(hh.nationality),
          resident_status: norm(hh.resident_status),
          religious: norm(hh.religious),
          house_no: norm(cleanHouseNo(loc.house_no || hh.house_no)),
          ward_village_group: normalizeCommaList(norm(loc.ward_village || loc.ward_village_group || hh.ward_village_group)),
          township: autoCorrectTownship(norm(loc.township || hh.township)),
          district: autoCorrectDistrict(norm(loc.district || hh.district)),
          submission_date: normalizeWhitespace(hh.submission_date),
          address: norm(`${cleanHouseNo(loc.house_no || hh.house_no) || ''}, ${loc.ward_village || hh.ward_village_group || ''}, ${loc.township || hh.township || ''}, ${loc.district || hh.district || ''}`),
          _sourceFile: displayName,
          _sourceRow: formattedData.length + 2,
        });
      }
    }

    if (formattedData.length === 0) {
      throw new Error('JSON file has no member records.');
    }

    return formattedData;
  };

  // Shared tabular row parser (CSV or Excel) — forward-fill state is strictly isolated per file.
  const parseTabularRows = async (rows, displayName, showRowProgress = true) => {
    const activeRows = (rows || []).filter(row => {
      if (!row) return false;
      return Object.values(row).some(val => val !== undefined && val !== null && String(val).trim() !== '');
    });

    const totalRows = activeRows.length;
    if (totalRows === 0) {
      throw new Error('File has no data rows or is formatted incorrectly.');
    }

    let currentHouseholdNo = '';
    let currentWard = '';
    let currentTownship = '';
    let currentDistrict = '';

    const formattedData = [];
    const BATCH_SIZE = 50;

    if (showRowProgress) {
      setProgress({ current: 0, total: totalRows, stage: 'Reading and validating rows...', unit: 'Row' });
    }

    for (let i = 0; i < totalRows; i += BATCH_SIZE) {
      const batch = activeRows.slice(i, i + BATCH_SIZE);

      const batchResults = batch.map((row, batchIndex) => {
        const index = i + batchIndex;
        const rawHn       = normalizeWhitespace(row['Household No.']);
        const rawWard     = normalizeWhitespace(row['Ward / Village / Group']);
        const rawTownship = normalizeWhitespace(row['Township']);
        const rawDistrict = normalizeWhitespace(row['District']);

        if (rawHn !== '') currentHouseholdNo = formatHouseholdNo(rawHn);
        else if (index === 0 && rawHn === '') currentHouseholdNo = 'UNKNOWN-1';

        if (rawWard !== '')     currentWard     = rawWard;
        if (rawTownship !== '') currentTownship = autoCorrectTownship(rawTownship);
        if (rawDistrict !== '') currentDistrict = autoCorrectDistrict(rawDistrict);

        const cell = (key) => normalizeWhitespace(row[key]);

        let wardValue = normalizeCommaList(currentWard);
        wardValue = wardValue
          .split(', ')
          .map(seg => autoCorrectWardVillageGroup(seg))
          .join(', ');

        const wardTypes = getWardVillageGroupTypes(wardValue);

        return {
          household_no: currentHouseholdNo,
          name: cell('Name'),
          date_of_birth: normalizeDateOfBirth(cell('Date of birth')),
          gender: normalizeGender(cell('Gender')),
          fathers_name: cell("Father's Name"),
          mothers_name: cell("Mother's Name"),
          household_relationship: cell('Household Relationship'),
          occupation: cell('Occupation'),
          previous_id_no: normalizePreviousId(normalizeWhitespace(getPreviousIdRawValue(row))),
          taang_land_id_no: normalizeTaangLandId(cell("Ta'ang Land ID No.")),
          nationality: cell('Nationality'),
          resident_status: cell('Resident Status'),
          religious: cell('Religious'),
          house_no: cleanHouseNo(cell('House NO.')),
          ward_village_group: wardValue,
          ward_village_group_type: wardTypes,
          township: currentTownship,
          district: currentDistrict,
          submission_date: cell('Submission Date'),
          address: `${cleanHouseNo(cell('House NO.'))}, ${wardValue}, ${currentTownship}, ${currentDistrict}`,
          _sourceFile: displayName,
          _sourceRow: index + 2, // Excel row offset
        };
      });

      formattedData.push(...batchResults);

      if (showRowProgress) {
        const processed = Math.min(i + BATCH_SIZE, totalRows);
        setProgress({ current: processed, total: totalRows, stage: `Processing rows... ${processed}/${totalRows}`, unit: 'Row' });
      }

      if (i + BATCH_SIZE < totalRows) {
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }

    return formattedData;
  };

  // CSV file parser — Promise wrapper around PapaParse UTF-8 streaming parser
  const parseCsvFile = (file, displayName, showRowProgress = true) =>
    new Promise((resolve, reject) => {
      Papa.parse(file, {
        header: true,
        skipEmptyLines: 'greedy',
        encoding: 'UTF-8',
        transformHeader: (header) => header.trim().replace(/\s+/g, ' '),
        complete: async (results) => {
          try {
            const rows = await parseTabularRows(results.data, displayName, showRowProgress);
            resolve(rows);
          } catch (err) {
            reject(err);
          }
        },
        error: (err) => {
          reject(new Error(`Error reading CSV file: ${err.message}`));
        },
      });
    });

  // Excel file parser — reads .xlsx via ExcelJS (blocks .xls and multi-sheet workbooks)
  const parseExcelFile = async (file, displayName, showRowProgress = true) => {
    const rows = await parseExcelToHeaderObjects(file);
    if (rows.length === 0) throw new Error('Excel file has no data rows.');
    return parseTabularRows(rows, displayName, showRowProgress);
  };

  // Unified entry point for single file, multi-file, and folder uploads (picker or drag-and-drop)
  const processSelectedEntries = async (rawEntries, { isFolderMode = false } = {}) => {
    if (!rawEntries || rawEntries.length === 0) return;

    // 1. Ignore OS / Office hidden & lock files (e.g., ~$file.xlsx, .DS_Store, Thumbs.db)
    const visibleEntries = rawEntries.filter(({ displayName, file }) => !isIgnoredSystemFile(displayName || file?.name));
    if (visibleEntries.length === 0) {
      alert('No supported .xlsx, .csv, or .json files were found.');
      resetInputs();
      return;
    }

    // 2. Fail closed if any legacy .xls file is present
    const legacyXlsEntries = visibleEntries.filter(({ file }) => file.name.toLowerCase().endsWith('.xls'));
    if (legacyXlsEntries.length > 0) {
      const sampleNames = legacyXlsEntries.slice(0, 5).map((e) => e.displayName).join(', ');
      const extra = legacyXlsEntries.length > 5 ? ` (+${legacyXlsEntries.length - 5} more)` : '';
      alert(`Legacy .xls files are not supported for security reasons (${sampleNames}${extra}). Please save them as .xlsx or .csv and upload again.`);
      resetInputs();
      return;
    }

    // 3. Filter supported extensions (.xlsx, .csv, .json)
    const supportedEntries = visibleEntries.filter(({ file }) => {
      const lower = file.name.toLowerCase();
      return SUPPORTED_EXTENSIONS.some((ext) => lower.endsWith(ext));
    });

    if (supportedEntries.length === 0) {
      alert(
        isFolderMode
          ? 'No supported .xlsx, .csv, or .json files were found in the selected folder.'
          : 'Unsupported file type. Please upload a .csv, .xlsx, or .json file.'
      );
      resetInputs();
      return;
    }

    // 4. Enforce security bounds: file count, per-file size, and combined folder size
    if (supportedEntries.length > MAX_FOLDER_FILES) {
      alert(`Too many files selected (${supportedEntries.length}). Maximum allowed per upload is ${MAX_FOLDER_FILES} files. Please split into smaller folders.`);
      resetInputs();
      return;
    }

    let totalBytes = 0;
    for (const { file, displayName } of supportedEntries) {
      if (file.size > MAX_UPLOAD_BYTES) {
        alert(`File "${displayName}" is too large (maximum allowed size is 15 MB per file). Please split it into smaller batches.`);
        resetInputs();
        return;
      }
      totalBytes += file.size;
    }
    if (totalBytes > MAX_TOTAL_UPLOAD_BYTES) {
      alert('Combined folder size exceeds the 50 MB safety limit. Please split into smaller folders.');
      resetInputs();
      return;
    }

    // Sort deterministically by relative path / filename so row order & error reports are predictable
    supportedEntries.sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { numeric: true, sensitivity: 'base' }));

    const isMultiFile = supportedEntries.length > 1;
    setLoading(true);
    setProgress({ current: 0, total: isMultiFile ? supportedEntries.length : 0, stage: isMultiFile ? `Reading ${supportedEntries.length} files...` : '', unit: isMultiFile ? 'File' : 'Row' });
    setSuccessMsg(null);
    setErrorMsg(null);
    setValidationErrors([]);

    const combinedRows = [];
    const fileParseErrors = [];

    try {
      for (let idx = 0; idx < supportedEntries.length; idx++) {
        const { file, displayName } = supportedEntries[idx];
        const lower = file.name.toLowerCase();

        if (isMultiFile) {
          setProgress({
            current: idx + 1,
            total: supportedEntries.length,
            stage: `Reading file ${idx + 1}/${supportedEntries.length}: ${displayName}`,
            unit: 'File',
          });
        }

        try {
          let fileRows = [];
          if (lower.endsWith('.json')) {
            fileRows = await parseJsonFile(file, isMultiFile ? displayName : null);
          } else if (lower.endsWith('.xlsx')) {
            fileRows = await parseExcelFile(file, isMultiFile ? displayName : null, !isMultiFile);
          } else if (lower.endsWith('.csv')) {
            fileRows = await parseCsvFile(file, isMultiFile ? displayName : null, !isMultiFile);
          }

          if (combinedRows.length + fileRows.length > MAX_UPLOAD_ROWS) {
            throw new Error(`Combined upload exceeds maximum allowed ${MAX_UPLOAD_ROWS.toLocaleString()} rows per upload. Please split into smaller files or folders.`);
          }
          combinedRows.push(...fileRows);
        } catch (fileErr) {
          if (!isMultiFile) {
            throw fileErr;
          }
          fileParseErrors.push({
            fileName: displayName,
            rowNumber: '-',
            name: 'File Read Error',
            missingFields: null,
            spellingIssues: [fileErr.message || 'Failed to parse file.'],
          });
        }
      }

      // If any file in a multi-file/folder batch failed to parse, block the entire upload and show all errors
      if (fileParseErrors.length > 0) {
        setValidationErrors(fileParseErrors);
        setShowModal(true);
        setLoading(false);
        setProgress({ current: 0, total: 0, stage: '', unit: 'Row' });
        playUploadFailureSound();
        resetInputs();
        return;
      }

      if (combinedRows.length === 0) {
        throw new Error('No valid data rows were found in the selected file(s).');
      }

      await processAndUpload(
        combinedRows,
        setValidationErrors,
        setShowModal,
        setLoading,
        setSuccessMsg,
        setErrorMsg,
        onUploadSuccess,
        resetInputs,
        setProgress,
        showUploadConfirm,
        user,
        supportedEntries.length
      );
    } catch (err) {
      console.error('Upload error:', err);
      playUploadFailureSound();
      alert(err.message || 'An error occurred during upload.');
      setLoading(false);
      setProgress({ current: 0, total: 0, stage: '', unit: 'Row' });
      resetInputs();
    }
  };

  const handleFileUpload = (event) => {
    const files = Array.from(event.target.files || []);
    if (files.length === 0) return;
    const entries = files.map((file) => ({
      file,
      displayName: file.webkitRelativePath || file.name,
    }));
    processSelectedEntries(entries, { isFolderMode: files.length > 1 });
  };

  const handleFolderUpload = (event) => {
    const files = Array.from(event.target.files || []);
    if (files.length === 0) return;
    const entries = files.map((file) => ({
      file,
      displayName: file.webkitRelativePath || file.name,
    }));
    processSelectedEntries(entries, { isFolderMode: true });
  };

  const handleDragOver = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!loading && !isDragging) setIsDragging(true);
  };

  const handleDragLeave = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!event.currentTarget.contains(event.relatedTarget)) {
      setIsDragging(false);
    }
  };

  const handleDrop = async (event) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
    if (loading) return;

    try {
      const { entries, isFolderDrop } = await extractDroppedFileEntries(event.dataTransfer);
      if (entries.length > 0) {
        await processSelectedEntries(entries, { isFolderMode: isFolderDrop });
      }
    } catch (err) {
      console.error('Drop error:', err);
      alert(err.message || 'Failed to read dropped files or folder.');
      resetInputs();
    }
  };

  const closeErrorModal = () => {
    setShowModal(false);
    setValidationErrors([]);
  };

  const hasFileNamesInErrors = validationErrors.some((err) => Boolean(err.fileName));

  return (
    <div className="bg-white border border-gray-200">
      <div className="px-6 xl:px-8 py-4 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-xs font-semibold text-gray-900 flex items-center gap-2 uppercase letter-spacing-0.05">
          <Upload size={14} className="text-gray-900" /> 
          Bulk Household File Import (Excel / CSV / JSON)
        </h3>
        <button
          type="button"
          disabled={loading}
          onClick={() => folderInputRef.current?.click()}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider border border-[#1A1A1A] bg-white text-[#1A1A1A] hover:bg-[#1A1A1A] hover:text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          style={{ borderRadius: '0px', cursor: loading ? 'not-allowed' : 'pointer' }}
        >
          <FolderUp size={14} />
          Upload Folder
        </button>
        <input
          type="file"
          className="hidden"
          webkitdirectory=""
          directory=""
          multiple
          onChange={handleFolderUpload}
          disabled={loading}
          ref={folderInputRef}
        />
      </div>
      <div className="p-6 xl:p-8">
        <div className="flex flex-col gap-4">

        <label
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`flex flex-col items-center justify-center w-full h-32 border border-dashed cursor-pointer transition-colors ${
            isDragging
              ? 'border-[#1A1A1A] bg-[#F3F4F6]'
              : 'border-[#E5E7EB] bg-[#FAFAFA] hover:bg-[#F3F4F6]'
          }`}
          style={{ borderRadius: '0px' }}
        >
          <div className="flex flex-col items-center justify-center pt-5 pb-6 px-4 text-center">
            <div className="flex gap-2 mb-2">
              <Table size={28} className="text-[#737373]" />
              <FileSpreadsheet size={28} className="text-[#737373]" />
              <FileJson size={28} className="text-[#737373]" />
              <FolderUp size={28} className="text-[#737373]" />
            </div>
            <p className="text-sm text-[#737373] font-medium">
              <span className="hidden sm:inline">
                {isDragging ? 'Drop files or folder to upload' : 'Click to upload files or drag and drop files / folder'}
              </span>
              <span className="inline sm:hidden">Tap to upload files</span>
            </p>
            <p className="text-xs text-[#737373]">.XLSX, .CSV, or .JSON — single file, multiple files, or folder</p>
          </div>
          <input
            type="file"
            accept=".csv,.json,.xlsx"
            multiple
            className="hidden"
            onChange={handleFileUpload}
            disabled={loading}
            ref={fileInputRef}
          />
        </label>

        {loading && (
          <div className="flex flex-col gap-3 p-4" style={{ borderRadius: '0px', backgroundColor: '#EEF2F5', border: '1px solid #B0BEC5', color: '#4A6572' }}>
            <div className="flex items-center gap-3 font-medium">
              <Loader2 className="animate-spin" size={20} style={{ color: '#4A6572' }} />
              {progress.total > 0 ? (
                <span>{progress.stage}</span>
              ) : (
                <span>Processing and validating your file(s)...</span>
              )}
            </div>
            {progress.total > 0 && (
              <div className="w-full">
                <div className="flex justify-between text-sm mb-1" style={{ color: '#4A6572' }}>
                  <span>{progress.unit || 'Row'} {progress.current} of {progress.total}</span>
                  <span>{Math.round((progress.current / progress.total) * 100)}%</span>
                </div>
                <div className="w-full h-2 bg-gray-300 rounded-full overflow-hidden">
                  <div
                    className="h-full transition-all duration-300 ease-out"
                    style={{
                      width: `${(progress.current / progress.total) * 100}%`,
                      backgroundColor: '#1D4ED8'
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {successMsg && !loading && (
          <div className="tps-success-enter flex items-center gap-3 font-medium p-4" style={{ borderRadius: '0px', backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE', color: '#1E40AF' }}>
            <CheckCircle2 size={20} style={{ color: '#1D4ED8', flexShrink: 0 }} />
            {successMsg}
          </div>
        )}

        {errorMsg && !loading && (
          <div className="flex items-center gap-3 font-medium p-4 text-sm" style={{ borderRadius: '0px', backgroundColor: '#FDF2F2', border: '1px solid #FECACA', color: '#B71C1C' }}>
            <AlertCircle size={20} style={{ color: '#B71C1C', flexShrink: 0 }} />
            <span>{errorMsg}</span>
          </div>
        )}

      </div>
    </div>

      {/* ERROR MODAL */}
      {showModal && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-4xl max-h-[90vh] flex flex-col border border-[#E5E7EB]" style={{ borderRadius: '0px' }}>

            {/* Modal Header */}
            <div className="flex items-center justify-between p-6 border-b border-[#E5E7EB]" style={{ backgroundColor: '#FDF2F2' }}>
              <div className="flex items-center gap-3" style={{ color: '#B71C1C' }}>
                <AlertCircle size={24} />
                <h3 className="text-xl font-bold">Validation Failed: Upload Blocked</h3>
              </div>
              <button onClick={closeErrorModal} className="text-[#737373] hover:text-[#1A1A1A] transition-colors">
                <X size={24} />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto flex-1">
              <p className="text-[#737373] mb-4 font-medium">
                We found <span className="text-[#1A1A1A] font-bold">{validationErrors.length}</span> errors in your uploaded {hasFileNamesInErrors ? 'files' : 'file'}. You must fix these issues before uploading to the database.
              </p>

              <div className="tps-responsive-table">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-[#FAFAFA] border-b border-[#E5E7EB] sticky top-0">
                    <tr>
                      {hasFileNamesInErrors && (
                        <th className="px-4 py-3 text-sm font-semibold text-[#737373] w-1/4">File</th>
                      )}
                      <th className="px-4 py-3 text-sm font-semibold text-[#737373] w-20">Row</th>
                      <th className="px-4 py-3 text-sm font-semibold text-[#737373] w-1/5">Name</th>
                      <th className="px-4 py-3 text-sm font-semibold text-[#737373]">Issue(s)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5E7EB] bg-white">
                    {validationErrors.map((err, idx) => (
                      <tr key={idx} className="hover:bg-[#F3F4F6] transition-colors">
                        {hasFileNamesInErrors && (
                          <td className="px-4 py-3 text-xs font-mono text-[#4B5563] align-top break-all">{err.fileName || '-'}</td>
                        )}
                        <td className="px-4 py-3 text-sm font-bold text-[#1A1A1A] align-top">
                          {err.rowNumber === '-' ? '-' : `#${err.rowNumber}`}
                        </td>
                        <td className="px-4 py-3 text-sm font-medium text-[#1A1A1A] align-top">{err.name}</td>
                        <td className="px-4 py-3 text-sm">
                          {err.missingFields && (
                            <div className="mb-2">
                              <span className="text-xs font-semibold uppercase tracking-wide" style={{ color: '#B71C1C' }}>Missing Fields:</span>
                              <div className="mt-1 flex flex-wrap gap-1">
                                {err.missingFields.split(', ').map((field, i) => (
                                  <span key={i} className="inline-block px-2 py-0.5 text-xs font-medium" style={{ borderRadius: '0px', backgroundColor: '#FDF2F2', color: '#B71C1C', border: '1px solid #FECACA' }}>
                                    {field}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                          {err.spellingIssues && (
                            <div>
                              <span className="text-xs font-semibold uppercase tracking-wide" style={{ color: '#B71C1C' }}>⚠ Data Validation Errors:</span>
                              <div className="mt-1 space-y-1">
                                {err.spellingIssues.map((issue, i) => (
                                  <div key={i} className="px-2 py-1 text-xs font-medium" style={{ borderRadius: '0px', backgroundColor: '#FDF2F2', color: '#7F1D1D', border: '1px solid #FECACA' }}>
                                    {issue}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-6 border-t border-[#E5E7EB] bg-[#FAFAFA] flex justify-end">
              <button
                onClick={closeErrorModal}
                className="hover:bg-[#737373] transition-colors"
                style={{
                  padding: '10px 24px',
                  backgroundColor: '#1A1A1A',
                  color: '#FFFFFF',
                  fontSize: '12px',
                  fontWeight: '700',
                  border: '1px solid #1A1A1A',
                  borderRadius: '0px',
                  cursor: 'pointer',
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em'
                }}
              >
                CANCEL UPLOAD & FIX EXCEL
              </button>
            </div>

          </div>
        </div>
      )}

      {/* UPLOAD CONFIRMATION MODAL */}
      {showConfirmModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
          <div className="bg-white w-full flex flex-col border border-[#E5E7EB]" style={{ borderRadius: '0px', maxWidth: '380px' }}>

            {/* Header */}
            <div className="flex items-center gap-2 px-4 py-3 border-b border-[#E5E7EB]" style={{ backgroundColor: '#FAFAFA' }}>
              <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#1A1A1A" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}><path d="M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10z"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>
              <span className="text-xs font-bold uppercase" style={{ color: '#1A1A1A', letterSpacing: '0.08em' }}>Confirm Database Save</span>
            </div>

            {/* Body */}
            <div className="px-4 py-4">
              {/* Compact count row */}
              <div
                className="flex items-center justify-between px-4 py-3 mb-3"
                style={{ backgroundColor: '#FAFAFA', border: '1px solid #E5E7EB' }}
              >
                <span className="text-xs font-semibold uppercase" style={{ color: '#737373', letterSpacing: '0.08em' }}>
                  Records to Save
                </span>
                <span
                  className="font-black"
                  style={{ fontSize: '1.5rem', color: '#1A1A1A', letterSpacing: '-0.02em', lineHeight: 1, fontFamily: 'JetBrains Mono, monospace' }}
                >
                  {confirmRecordCount.toLocaleString()}
                </span>
              </div>

              {confirmFileCount > 1 && (
                <div
                  className="flex items-center justify-between px-4 py-2 mb-3"
                  style={{ backgroundColor: '#FAFAFA', border: '1px solid #E5E7EB' }}
                >
                  <span className="text-xs font-semibold uppercase" style={{ color: '#737373', letterSpacing: '0.08em' }}>
                    Files Ready
                  </span>
                  <span
                    className="font-bold text-sm"
                    style={{ color: '#1A1A1A', fontFamily: 'JetBrains Mono, monospace' }}
                  >
                    {confirmFileCount.toLocaleString()}
                  </span>
                </div>
              )}

              <p className="text-xs" style={{ color: '#737373' }}>
                All validation checks passed. Confirm saving{' '}
                <span className="font-bold" style={{ color: '#1A1A1A' }}>
                  {confirmRecordCount.toLocaleString()} record{confirmRecordCount !== 1 ? 's' : ''}
                </span>
                {confirmFileCount > 1 ? (
                  <>
                    {' '}from{' '}
                    <span className="font-bold" style={{ color: '#1A1A1A' }}>
                      {confirmFileCount.toLocaleString()} files
                    </span>
                  </>
                ) : null}{' '}
                to the database?
              </p>
            </div>

            {/* Footer — NO / YES side by side */}
            <div className="px-4 pb-4 flex gap-2">
              <button
                onClick={handleConfirmNo}
                className="hover:bg-[#F3F4F6] transition-colors"
                style={{
                  flex: 1,
                  padding: '9px 0',
                  backgroundColor: '#FFFFFF',
                  color: '#1A1A1A',
                  fontSize: '11px',
                  fontWeight: '700',
                  border: '1px solid #E5E7EB',
                  borderRadius: '0px',
                  cursor: 'pointer',
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  whiteSpace: 'nowrap',
                }}
              >
                ✕ No, Cancel
              </button>
              <button
                onClick={handleConfirmYes}
                className="hover:bg-[#737373] transition-colors"
                style={{
                  flex: 1.6,
                  padding: '9px 0',
                  backgroundColor: '#1A1A1A',
                  color: '#FFFFFF',
                  fontSize: '11px',
                  fontWeight: '700',
                  border: '1px solid #1A1A1A',
                  borderRadius: '0px',
                  cursor: 'pointer',
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  whiteSpace: 'nowrap',
                }}
              >
                ✓ Yes, Save to Database
              </button>
            </div>

          </div>
        </div>
      )}

    </div>
  );
};

export default CsvUploader;

