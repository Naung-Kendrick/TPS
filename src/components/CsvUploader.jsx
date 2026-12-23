import React, { useState, useRef } from 'react';
import Papa from 'papaparse';
import { parseExcelWithMeta } from '../lib/excelParser';
import { processData } from '../lib/hdc/tpsValidation';
import { cleanText, KEY_TO_CANONICAL_HEADER } from '../lib/hdc/myanmarTextUtils';
import {
  normalizeOccupation,
  normalizePreviousIdForExport,
  normalizeTaangLandId as hdcNormalizeTaangLandId,
  normalizeDateOfBirth as hdcNormalizeDateOfBirth,
} from '../lib/hdc/fieldValidators';
import { supabase, fetchAllRows } from '../lib/supabase';
import { invalidateHouseholdReadCaches } from '../lib/offlineCache';
import {
  buildHouseholdNoLookupValues,
  buildSmartCardLookupValues,
  chunkArray,
  partitionUploadRows,
} from '../lib/uploadDedupe';
import PreUploadReviewModal from './PreUploadReviewModal';
import UploadBatchHistory from './UploadBatchHistory';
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

const buildUploadBatchLabel = (entries) => {
  if (!entries || entries.length === 0) return 'household_upload';
  if (entries.length === 1) {
    return String(entries[0].displayName || entries[0].file?.name || 'household_upload').trim().slice(0, 255);
  }
  const firstRel = String(entries[0].displayName || '');
  const topFolder = firstRel.includes('/') ? firstRel.split('/')[0] : '';
  const raw = topFolder
    ? `${topFolder} (${entries.length} files)`
    : `${entries.length} files: ${entries.slice(0, 3).map((e) => e.displayName).join(', ')}`;
  return raw.trim().slice(0, 255);
};

// Chunked, RLS-scoped duplicate lookup selecting only minimal matching columns.
// Uses fetchAllRows() so chunks with >1,000 members never truncate at PostgREST's default cap.
const fetchExistingMatchingHouseholds = async (processedData, setProgress) => {
  const uniqueTownships = [...new Set(processedData.map((r) => String(r.township || '').trim()).filter(Boolean))];
  const householdNoChunks = chunkArray(buildHouseholdNoLookupValues(processedData), 150);
  const smartCardChunks = chunkArray(buildSmartCardLookupValues(processedData), 150);
  const totalSteps = householdNoChunks.length + smartCardChunks.length;

  const existingRows = [];
  let completedSteps = 0;

  if (uniqueTownships.length > 0) {
    for (const chunk of householdNoChunks) {
      completedSteps += 1;
      if (setProgress && totalSteps > 0) {
        setProgress({
          current: completedSteps,
          total: totalSteps,
          stage: `Checking existing database records... (${completedSteps}/${totalSteps})`,
          unit: 'Batch',
        });
      }
      const rows = await fetchAllRows(() =>
        supabase
          .from('households')
          .select('id, township, household_no, name, date_of_birth, taang_land_id_no')
          .in('township', uniqueTownships)
          .in('household_no', chunk)
          .order('id')
      );
      existingRows.push(...rows);
    }
  }

  for (const chunk of smartCardChunks) {
    completedSteps += 1;
    if (setProgress && totalSteps > 0) {
      setProgress({
        current: completedSteps,
        total: totalSteps,
        stage: `Checking existing Smart Card IDs... (${completedSteps}/${totalSteps})`,
        unit: 'Batch',
      });
    }
    const rows = await fetchAllRows(() =>
      supabase
        .from('households')
        .select('id, township, household_no, name, date_of_birth, taang_land_id_no')
        .in('taang_land_id_no', chunk)
        .order('id')
    );
    existingRows.push(...rows);
  }

  return existingRows;
};

// Shared: run validation + DB duplicate check + pre-upload review + batch-tracked insert of new rows only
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
  showUploadReview,
  user = null,
  fileCount = 1,
  fileLabel = 'household_upload',
  onBatchHistoryChange = null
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
    
    // Validate required fields + unified Rule.md checks (HDC-verified .xlsx/.csv rows already passed full HDC verification)
    const missingFields = [];
    let spellingIssues = [];

    if (!parsedRow._hdcVerified) {
      if (!parsedRow.name || parsedRow.name.trim() === '') missingFields.push('Name');
      if (!parsedRow.household_no || parsedRow.household_no.trim() === '' || parsedRow.household_no === 'UNKNOWN-1') missingFields.push('Household No.');
      if (!parsedRow.date_of_birth || parsedRow.date_of_birth.trim() === '') missingFields.push('Date of Birth');
      if (!parsedRow.ward_village_group || parsedRow.ward_village_group.trim() === '') missingFields.push('Ward/Village/Group');
      if (!parsedRow.township || parsedRow.township.trim() === '') missingFields.push('Township');
      if (!parsedRow.district || parsedRow.district.trim() === '') missingFields.push('District');
      if (!parsedRow.gender || parsedRow.gender.trim() === '') missingFields.push('Gender');
      if (!parsedRow.household_relationship || parsedRow.household_relationship.trim() === '') missingFields.push('Household Relationship');

      spellingIssues = collectHouseholdMemberIssues(parsedRow, {
        checkZawgyi: false,
        checkSpelling: false,
      });
    }

    // Geographic scope enforcement matching account permissions (always enforced for all file types)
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

  // Verify/refresh Supabase JWT before querying DB for existing duplicates (fail closed if expired)
  const preCheckSession = await ensureActiveSession();
  if (!preCheckSession) {
    setErrorMsg('Your login session has expired. Please refresh or sign in again before uploading.');
    playUploadFailureSound();
    setLoading(false);
    setProgress({ current: 0, total: 0, stage: '', unit: 'Row' });
    resetInputs();
    return;
  }

  // ── Database Duplicate Check ("Skip Existing / Insert New Only") ──
  let existingDbRows = [];
  try {
    existingDbRows = await fetchExistingMatchingHouseholds(processedData, setProgress);
  } catch (dedupeErr) {
    console.error('[processAndUpload] Duplicate check failed:', dedupeErr);
    setErrorMsg(
      isAuthError(dedupeErr)
        ? 'Authentication / Access Error while checking existing records. Please sign out and sign in again.'
        : `Could not verify existing database records (${dedupeErr?.message || 'Unknown error'}). Upload cancelled to prevent duplicate inserts.`
    );
    playUploadFailureSound();
    setLoading(false);
    setProgress({ current: 0, total: 0, stage: '', unit: 'Row' });
    resetInputs();
    return;
  }

  const { newRowsToInsert, skippedExistingRows } = partitionUploadRows(processedData, existingDbRows);
  const skippedCount = skippedExistingRows.length;

  // ── Pre-Upload Review & Quick Rename Gate: pause before touching the DB ──
  const reviewedRows = await showUploadReview({
    newRows: newRowsToInsert,
    skippedRows: skippedExistingRows,
    totalInFile: processedData.length,
    fileCount,
    fileLabel,
  });
  if (!reviewedRows || reviewedRows.length === 0) {
    setLoading(false);
    setProgress({ current: 0, total: 0, stage: '', unit: 'Row' });
    resetInputs();
    return;
  }

  let successCount = 0;
  let dbErrors = [];

  // Re-verify Supabase JWT after review modal in case user took several minutes reviewing
  const activeSession = await ensureActiveSession();
  if (!activeSession) {
    setErrorMsg('Your login session has expired. Please refresh or sign in again before uploading.');
    playUploadFailureSound();
    setLoading(false);
    setProgress({ current: 0, total: 0, stage: '', unit: 'Row' });
    resetInputs();
    return;
  }

  // Create tracked upload_batches record BEFORE inserting rows (fail closed if batch creation fails)
  const uniqueDistricts = [...new Set(reviewedRows.map((r) => (r.district || '').trim()).filter(Boolean))];
  const uniqueTownships = [...new Set(reviewedRows.map((r) => (r.township || '').trim()).filter(Boolean))];
  const safeFileName = (String(fileLabel || 'household_upload').trim() || 'household_upload').slice(0, 255);
  const batchDistrict = uniqueDistricts.length === 1 ? uniqueDistricts[0] : null;
  const batchTownship = uniqueTownships.length === 1 ? uniqueTownships[0] : null;
  const uploadedByName = user?.username || user?.profile?.username || user?.email || 'Officer';

  const { data: batchRow, error: batchCreateErr } = await supabase
    .from('upload_batches')
    .insert([{
      file_name: safeFileName,
      district: batchDistrict,
      township: batchTownship,
      row_count: 0,
      uploaded_by: activeSession.user?.id || user?.id,
      uploaded_by_name: uploadedByName,
    }])
    .select('id')
    .single();

  if (batchCreateErr || !batchRow?.id) {
    console.error('[processAndUpload] Failed to create upload_batches record:', batchCreateErr);
    setErrorMsg(`Could not create upload batch record: ${batchCreateErr?.message || 'Unknown error'}. No records were uploaded.`);
    playUploadFailureSound();
    setLoading(false);
    setProgress({ current: 0, total: 0, stage: '', unit: 'Row' });
    resetInputs();
    return;
  }

  const uploadBatchId = batchRow.id;

  // Prepare rows for insertion: strip non-column metadata fields, attach upload_batch_id, omit empty submission_date
  const rowsToInsert = [];
  const insertSourceIndex = []; // maps batch index → original row index for error reporting
  for (let i = 0; i < reviewedRows.length; i++) {
    const cleanRow = { ...reviewedRows[i], upload_batch_id: uploadBatchId };
    delete cleanRow.address;
    delete cleanRow._sourceFile;
    delete cleanRow._sourceRow;
    delete cleanRow._hdcVerified;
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
          const srcRow = reviewedRows[originalIdx];
          const srcPrefix = srcRow?._sourceFile ? `${srcRow._sourceFile} ` : '';
          dbErrors.push(`${srcPrefix}Row ${srcRow?._sourceRow ?? (originalIdx + 2)}: ${rowErr.message}`);
        } else {
          successCount++;
        }
      }
    }
  }

  // Finalize upload batch record: update row_count, or mark empty 0-row batch rolled_back via RPC
  // (upload_batches intentionally has no DELETE grant for authenticated roles to keep audit history immutable)
  if (successCount > 0) {
    const { error: batchUpdateErr } = await supabase
      .from('upload_batches')
      .update({ row_count: successCount })
      .eq('id', uploadBatchId);
    if (batchUpdateErr) {
      console.warn('[processAndUpload] Failed to update upload_batches.row_count:', batchUpdateErr);
    }
    await invalidateHouseholdReadCaches();
  } else {
    try {
      await supabase.rpc('rollback_upload_batch', {
        p_batch_id: uploadBatchId,
        p_reason: 'Empty upload batch: 0 rows inserted',
        p_dry_run: false,
      });
    } catch (cleanupErr) {
      console.warn('[processAndUpload] Failed to retire empty upload batch:', cleanupErr);
    }
  }
  if (onBatchHistoryChange) onBatchHistoryChange();

  const parts = [];
  if (fileCount > 1) parts.push(`${fileCount} files processed`);
  if (successCount > 0) parts.push(`Uploaded ${successCount.toLocaleString()} new record${successCount !== 1 ? 's' : ''}`);
  if (skippedCount > 0) parts.push(`Skipped ${skippedCount.toLocaleString()} existing record${skippedCount !== 1 ? 's' : ''}`);
  if (dbErrors.length > 0) parts.push(`${dbErrors.length} DB error${dbErrors.length !== 1 ? 's' : ''}`);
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

  // ── Pre-Upload Review & Quick Rename Modal state ──
  const [showReviewModal, setShowReviewModal] = useState(false);
  const [reviewRows, setReviewRows] = useState([]);
  const [reviewSkippedRows, setReviewSkippedRows] = useState([]);
  const [reviewTotalInFile, setReviewTotalInFile] = useState(0);
  const [reviewFileCount, setReviewFileCount] = useState(1);
  const [reviewFileLabel, setReviewFileLabel] = useState('');
  const [batchRefreshTick, setBatchRefreshTick] = useState(0);
  const reviewResolverRef = useRef(null);

  const showUploadReview = ({
    newRows = [],
    skippedRows = [],
    totalInFile = 0,
    fileCount = 1,
    fileLabel = 'household_upload',
  }) => {
    setReviewRows(newRows);
    setReviewSkippedRows(skippedRows);
    setReviewTotalInFile(totalInFile);
    setReviewFileCount(fileCount);
    setReviewFileLabel(fileLabel);
    setShowReviewModal(true);
    return new Promise((resolve) => {
      reviewResolverRef.current = resolve;
    });
  };

  const handleReviewConfirm = (updatedRows) => {
    setShowReviewModal(false);
    setReviewRows([]);
    setReviewSkippedRows([]);
    setReviewTotalInFile(0);
    if (reviewResolverRef.current) reviewResolverRef.current(updatedRows);
    reviewResolverRef.current = null;
  };

  const handleReviewCancel = () => {
    setShowReviewModal(false);
    setReviewRows([]);
    setReviewSkippedRows([]);
    setReviewTotalInFile(0);
    if (reviewResolverRef.current) reviewResolverRef.current(null);
    reviewResolverRef.current = null;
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

  // Shared HDC tabular verification engine (Excel .xlsx & CSV)
  // Enforces all HDC Rule.md checks: single visible sheet, no hidden sheets, no merged cells,
  // no Excel formula errors, required/duplicate headers, strict Unicode/Zawgyi, dictionaries,
  // ID/DOB cross-validation, cross-row head/sequence/duplicate checks, age/gender logic,
  // 3-layer occupation spell-check, and Official Ta'ang Gazetteer.
  const verifyTabularWithHdc = (rawMatrix, meta, displayName) => {
    const res = processData(rawMatrix, meta);
    const hdcErrors = [];

    if (res.hasMultipleSheets) {
      hdcErrors.push({
        fileName: displayName,
        rowNumber: '-',
        name: 'Workbook Structure',
        missingFields: null,
        spellingIssues: [
          `Excel ဖိုင်တွင် Sheet တစ်ခုတည်းသာ ပါဝင်ရမည် — Sheet (${res.sheetNames.length}) ခု တွေ့ရှိပါသည်: ${res.sheetNames.join(', ')} (Workbook must contain only 1 sheet)`,
        ],
      });
    }

    if (res.hasHiddenSheets) {
      hdcErrors.push({
        fileName: displayName,
        rowNumber: '-',
        name: 'Workbook Structure',
        missingFields: null,
        spellingIssues: [
          `ဖျောက်ထားသော Hidden Sheet များ လုံးဝမပါရ — တွေ့ရှိသော Hidden Sheet: ${res.hiddenSheets.join(', ')} (Hidden sheets are not allowed)`,
        ],
      });
    }

    if (res.hasMergedCells) {
      const sample = res.mergedCellRanges.slice(0, 8).join(', ');
      const extra = res.mergedCellRanges.length > 8 ? ` (+${res.mergedCellRanges.length - 8} more)` : '';
      hdcErrors.push({
        fileName: displayName,
        rowNumber: '-',
        name: 'Merged Cells',
        missingFields: null,
        spellingIssues: [
          `Excel တွင် Merge Cells များ လုံးဝမပါရ — တွေ့ရှိသောနေရာများ: ${sample}${extra} (Please unmerge all cells)`,
        ],
      });
    }

    if (res.headerAnalysis?.missingStandardHeaders?.length > 0) {
      const missingNames = res.headerAnalysis.missingStandardHeaders.map((k) => KEY_TO_CANONICAL_HEADER[k] || k);
      hdcErrors.push({
        fileName: displayName,
        rowNumber: 1,
        name: 'Header Row',
        missingFields: missingNames.join(', '),
        spellingIssues: ['လိုအပ်သော စံခေါင်းစဉ် (Required standard column headers) များ မပြည့်စုံပါ'],
      });
    }

    if (res.headerAnalysis?.duplicateHeaders?.length > 0) {
      const dupDesc = res.headerAnalysis.duplicateHeaders
        .map((d) => `${KEY_TO_CANONICAL_HEADER[d.key] || d.key} (${d.headers.join(' / ')})`)
        .join(', ');
      hdcErrors.push({
        fileName: displayName,
        rowNumber: 1,
        name: 'Header Row',
        missingFields: null,
        spellingIssues: [`တူညီသော ခေါင်းစဉ် (Duplicate column headers) ထပ်နေပါသည်: ${dupDesc}`],
      });
    }

    for (const err of res.errors || []) {
      const issues = (err.spellingIssues || []).map((s) =>
        s.field ? `${s.field}${s.value ? ` ("${s.value}")` : ''}: ${s.issue}` : s.issue
      );
      hdcErrors.push({
        fileName: displayName,
        rowNumber: err.rowNumber === 0 ? '-' : err.rowNumber,
        name: err.data?.name || (err.rowNumber === 0 ? 'File Integrity Check' : 'No Name Provided'),
        missingFields: err.missingFields && err.missingFields.length > 0 ? err.missingFields.join(', ') : null,
        spellingIssues: issues.length > 0 ? issues : null,
      });
    }

    if (!res.isValid || hdcErrors.length > 0) {
      return { rows: [], errors: hdcErrors };
    }

    const mappedRows = (res.validRows || []).map((row) => {
      const wardValue = normalizeCommaList(cleanText(row.ward_village_group)).replace(
        /ရပ်ကွက်\s*\(\s*([၀-၉]+(?:\s*[-/]\s*[\u1000-\u1021၀-၉]+)?)\s*\)/g,
        (_, inner) => `ရပ်ကွက်(${inner.replace(/\s+/g, '')})`
      );
      const wardTypes = getWardVillageGroupTypes(wardValue);
      const rawTlid = cleanText(row.taang_land_id_no);
      const rawTlidLower = rawTlid.toLowerCase();
      const normalizedTlid =
        !rawTlid || rawTlid === '-' || rawTlid === '—' || rawTlidLower === 'n/a' || rawTlidLower === 'na' || rawTlid === 'မရှိ'
          ? ''
          : hdcNormalizeTaangLandId(rawTlid);
      const rawSub = cleanText(row.submission_date);
      const normalizedSub = !rawSub || rawSub === '-' ? '' : hdcNormalizeDateOfBirth(rawSub);
      const cleanedHouseNo = cleanHouseNo(cleanText(row.house_no));
      const townshipVal = cleanText(row.township);
      const districtVal = cleanText(row.district);

      return {
        household_no: formatHouseholdNo(cleanText(row.household_no)),
        name: cleanText(row.name),
        date_of_birth: hdcNormalizeDateOfBirth(cleanText(row.date_of_birth)),
        gender: normalizeGender(cleanText(row.gender)),
        fathers_name: cleanText(row.fathers_name),
        mothers_name: cleanText(row.mothers_name),
        household_relationship: cleanText(row.household_relationship),
        occupation: normalizeOccupation(cleanText(row.occupation)),
        previous_id_no: normalizePreviousIdForExport(cleanText(row.previous_id_no)),
        taang_land_id_no: normalizedTlid,
        nationality: cleanText(row.nationality),
        resident_status: cleanText(row.resident_status),
        religious: cleanText(row.religious),
        house_no: cleanedHouseNo,
        ward_village_group: wardValue,
        ward_village_group_type: wardTypes,
        township: townshipVal,
        district: districtVal,
        submission_date: normalizedSub,
        address: `${cleanedHouseNo}, ${wardValue}, ${townshipVal}, ${districtVal}`,
        _sourceFile: displayName,
        _sourceRow: row.rowNumber,
        _hdcVerified: true,
      };
    });

    return { rows: mappedRows, errors: [] };
  };

  // CSV file parser — parses UTF-8 matrix via PapaParse and runs full HDC verification
  const parseCsvFile = (file, displayName, showRowProgress = true) =>
    new Promise((resolve, reject) => {
      if (showRowProgress) {
        setProgress({ current: 0, total: 1, stage: 'Reading and verifying CSV with HDC rules...', unit: 'File' });
      }
      Papa.parse(file, {
        header: false,
        skipEmptyLines: false,
        encoding: 'UTF-8',
        complete: (results) => {
          try {
            const verified = verifyTabularWithHdc(
              results.data || [],
              { sheetNames: ['CSV'], hiddenSheets: [], merges: [], formulaErrors: [] },
              displayName
            );
            resolve(verified);
          } catch (err) {
            reject(err);
          }
        },
        error: (err) => {
          reject(new Error(`Error reading CSV file: ${err.message}`));
        },
      });
    });

  // Excel file parser — reads .xlsx via ExcelJS with full HDC structural & formula-error checks
  const parseExcelFile = async (file, displayName, showRowProgress = true) => {
    if (showRowProgress) {
      setProgress({ current: 0, total: 1, stage: 'Reading and verifying Excel (.xlsx) with HDC rules...', unit: 'File' });
    }
    const { jsonData, sheetNames, hiddenSheets, merges, formulaErrors } = await parseExcelWithMeta(file);
    return verifyTabularWithHdc(
      jsonData,
      { sheetNames, hiddenSheets, merges, formulaErrors },
      displayName
    );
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
            const verified = await parseExcelFile(file, isMultiFile ? displayName : null, !isMultiFile);
            if (verified.errors.length > 0) {
              fileParseErrors.push(...verified.errors);
              continue;
            }
            fileRows = verified.rows;
          } else if (lower.endsWith('.csv')) {
            const verified = await parseCsvFile(file, isMultiFile ? displayName : null, !isMultiFile);
            if (verified.errors.length > 0) {
              fileParseErrors.push(...verified.errors);
              continue;
            }
            fileRows = verified.rows;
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
        showUploadReview,
        user,
        supportedEntries.length,
        buildUploadBatchLabel(supportedEntries),
        () => setBatchRefreshTick((n) => n + 1)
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
    <div>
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

      {/* PRE-UPLOAD REVIEW & QUICK RENAME MODAL */}
      <PreUploadReviewModal
        isOpen={showReviewModal}
        initialRows={reviewRows}
        skippedRows={reviewSkippedRows}
        totalInFile={reviewTotalInFile}
        fileCount={reviewFileCount}
        fileLabel={reviewFileLabel}
        onCancel={handleReviewCancel}
        onConfirm={handleReviewConfirm}
      />

    </div>

    <UploadBatchHistory
      user={user}
      refreshTick={batchRefreshTick}
      onRollbackSuccess={() => {
        if (onUploadSuccess) onUploadSuccess();
      }}
    />
    </div>
  );
};

export default CsvUploader;

