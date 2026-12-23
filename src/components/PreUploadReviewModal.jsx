import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Pencil,
  Check,
  FileSpreadsheet,
  MapPin,
  Users,
  BookOpen,
  RotateCcw,
  CopyX,
  Search,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
  normalizeWhitespace,
  normalizeCommaList,
  autoCorrectWardVillageGroup,
  detectWardVillageGroupType,
  getWardVillageGroupTypes,
  DICTS,
} from '../lib/householdValidation';

const BLANK_SENTINEL = '__BLANK__';
const BLANK_LABEL = '(Blank / Empty)';

const myanmarFontStyle = {
  fontFamily: "Inter, 'Pyidaungsu', sans-serif",
};

const TABS = [
  { key: 'ward_village_group', label: 'Ward / Village / Group', icon: MapPin },
  { key: 'nationality', label: 'Nationality', icon: Users },
  { key: 'religious', label: 'Religion', icon: BookOpen },
];

const splitTokens = (val) =>
  String(val || '')
    .split(/[,၊]/)
    .map((t) => t.trim())
    .filter(Boolean);

const normalizeWvgInput = (raw) => {
  const cleaned = normalizeCommaList(normalizeWhitespace(raw || ''));
  if (!cleaned) return '';
  return cleaned
    .split(', ')
    .map((part) => autoCorrectWardVillageGroup(part.trim()))
    .filter(Boolean)
    .join(', ');
};

const replaceWvgTokenInRow = (wvgString, oldToken, newTokens) => {
  const parts = splitTokens(wvgString);
  const next = [];
  const seen = new Set();
  for (const part of parts) {
    const replacements = part === oldToken ? newTokens : [part];
    for (const r of replacements) {
      if (r && !seen.has(r)) {
        seen.add(r);
        next.push(r);
      }
    }
  }
  return next.join(', ');
};

const PreUploadReviewModal = ({
  isOpen,
  initialRows,
  skippedRows = [],
  totalInFile = 0,
  fileCount = 1,
  fileLabel = '',
  onCancel,
  onConfirm,
}) => {
  const [rows, setRows] = useState([]);
  const [activeTab, setActiveTab] = useState('ward_village_group');
  const [existingByTownship, setExistingByTownship] = useState(null); // Map<string, Set<string>>
  const [loadingDbLocations, setLoadingDbLocations] = useState(false);
  const [dbCheckFailed, setDbCheckFailed] = useState(false);
  const [renameCount, setRenameCount] = useState(0);
  const [skippedSearch, setSkippedSearch] = useState('');
  const [showAllSkipped, setShowAllSkipped] = useState(false);

  // Inline rename state
  const [editingKey, setEditingKey] = useState(null); // `${tab}:${valueOrSentinel}`
  const [renameValue, setRenameValue] = useState('');
  const [renameError, setRenameError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const nextNew = Array.isArray(initialRows) ? initialRows.map((r) => ({ ...r })) : [];
    setRows(nextNew);
    setActiveTab(nextNew.length === 0 && skippedRows.length > 0 ? 'skipped' : 'ward_village_group');
    setEditingKey(null);
    setRenameValue('');
    setRenameError('');
    setRenameCount(0);
    setSkippedSearch('');
    setShowAllSkipped(false);
    setDbCheckFailed(false);
    setExistingByTownship(null);
  }, [isOpen, initialRows, skippedRows.length]);

  // Unique (district, township) pairs in uploaded rows (capped at 20 pairs)
  const geoPairs = useMemo(() => {
    const map = new Map();
    for (const r of rows) {
      const d = (r.district || '').trim();
      const t = (r.township || '').trim();
      if (d && t) {
        map.set(`${d}\u0001${t}`, { district: d, township: t });
      }
    }
    return [...map.values()].slice(0, 20);
  }, [rows]);

  const geoPairsKey = useMemo(
    () => geoPairs.map((p) => `${p.district}\u0001${p.township}`).join('|'),
    [geoPairs]
  );

  // Fetch existing location tokens from live DB via stats_locations for each township
  useEffect(() => {
    if (!isOpen || geoPairs.length === 0) return;
    let cancelled = false;
    (async () => {
      setLoadingDbLocations(true);
      setDbCheckFailed(false);
      const nextMap = new Map();
      let anyError = false;
      try {
        await Promise.all(
          geoPairs.map(async ({ district, township }) => {
            const { data, error } = await supabase.rpc('stats_locations', {
              p_district: district,
              p_township: township,
            });
            if (error) {
              anyError = true;
              return;
            }
            const set = nextMap.get(township) || new Set();
            (data || []).forEach((loc) => {
              if (loc?.name) set.add(loc.name.trim());
            });
            nextMap.set(township, set);
          })
        );
        if (!cancelled) {
          setExistingByTownship(nextMap);
          setDbCheckFailed(anyError);
        }
      } catch {
        if (!cancelled) {
          setDbCheckFailed(true);
        }
      } finally {
        if (!cancelled) setLoadingDbLocations(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, geoPairsKey]);

  // All existing DB location names across the uploaded townships (for autocomplete)
  const existingDbLocationList = useMemo(() => {
    if (!existingByTownship) return [];
    const all = new Set();
    existingByTownship.forEach((set) => set.forEach((name) => all.add(name)));
    return [...all].sort();
  }, [existingByTownship]);

  // Compute compact summary for Ward/Village/Group tokens
  const wvgSummary = useMemo(() => {
    const map = new Map(); // token -> { value, kind, count, townships: Set, isNew: bool }
    let blankCount = 0;

    for (const r of rows) {
      const tokens = splitTokens(r.ward_village_group);
      if (tokens.length === 0) {
        blankCount += 1;
        continue;
      }
      const uniqueInRow = new Set(tokens);
      const township = (r.township || '').trim();
      for (const tok of uniqueInRow) {
        let entry = map.get(tok);
        if (!entry) {
          entry = {
            value: tok,
            kind: detectWardVillageGroupType(tok),
            count: 0,
            missingInDb: false,
            checkedDb: false,
          };
          map.set(tok, entry);
        }
        entry.count += 1;
        if (existingByTownship && existingByTownship.has(township)) {
          entry.checkedDb = true;
          if (!existingByTownship.get(township).has(tok)) {
            entry.missingInDb = true;
          }
        }
      }
    }

    const items = [...map.values()].sort((a, b) => {
      if (a.missingInDb !== b.missingInDb) return a.missingInDb ? -1 : 1;
      if (b.count !== a.count) return b.count - a.count;
      return a.value.localeCompare(b.value);
    });

    const newCount = items.filter((i) => i.checkedDb && i.missingInDb).length;
    return { items, blankCount, newCount };
  }, [rows, existingByTownship]);

  const buildSimpleSummary = (field) => {
    const map = new Map();
    let blankCount = 0;
    for (const r of rows) {
      const val = normalizeWhitespace(r[field] || '');
      if (!val) {
        blankCount += 1;
        continue;
      }
      map.set(val, (map.get(val) || 0) + 1);
    }
    const items = [...map.entries()]
      .map(([value, count]) => ({ value, count, isBlank: false }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));

    if (blankCount > 0) {
      items.unshift({ value: BLANK_SENTINEL, label: BLANK_LABEL, count: blankCount, isBlank: true });
    }
    return { items, blankCount };
  };

  const nationalitySummary = useMemo(() => buildSimpleSummary('nationality'), [rows]);
  const religionSummary = useMemo(() => buildSimpleSummary('religious'), [rows]);

  const startRename = (tab, item) => {
    const key = `${tab}:${item.value}`;
    setEditingKey(key);
    setRenameValue(item.isBlank ? '' : item.value);
    setRenameError('');
  };

  const cancelRename = () => {
    setEditingKey(null);
    setRenameValue('');
    setRenameError('');
  };

  const applyRename = (tab, oldValue) => {
    setRenameError('');

    if (tab === 'ward_village_group') {
      const normalized = normalizeWvgInput(renameValue);
      if (!normalized) {
        setRenameError('Enter a valid location name.');
        return;
      }
      if (normalized.length > 200) {
        setRenameError('Maximum 200 characters allowed.');
        return;
      }
      const newTokens = splitTokens(normalized);
      if (newTokens.length === 0) {
        setRenameError('Enter at least one valid location token.');
        return;
      }
      const invalid = newTokens.filter((t) => detectWardVillageGroupType(t) === 'unknown');
      if (invalid.length > 0) {
        setRenameError(`Must include ရပ်ကွက်, ရွာ, or အုပ်စု (${invalid.join(', ')}).`);
        return;
      }
      if (normalized === oldValue) {
        setRenameError('New value is identical to the current value.');
        return;
      }

      let changed = 0;
      const updated = rows.map((row) => {
        const tokens = splitTokens(row.ward_village_group);
        if (!tokens.includes(oldValue)) return row;
        changed += 1;
        const nextWvg = replaceWvgTokenInRow(row.ward_village_group, oldValue, newTokens);
        const nextTypes = getWardVillageGroupTypes(nextWvg);
        const nextAddress = [row.house_no, nextWvg, row.township, row.district]
          .map((v) => String(v || '').trim())
          .filter(Boolean)
          .join(', ');
        return {
          ...row,
          ward_village_group: nextWvg,
          ward_village_group_type: nextTypes,
          address: nextAddress,
        };
      });
      setRows(updated);
      if (changed > 0) setRenameCount((c) => c + 1);
      cancelRename();
      return;
    }

    // Nationality or Religion rename (supports filling blank values)
    const cleaned = normalizeWhitespace(renameValue || '');
    if (oldValue === BLANK_SENTINEL && !cleaned) {
      setRenameError('Enter a value to fill blank entries.');
      return;
    }
    if (cleaned.length > 200) {
      setRenameError('Maximum 200 characters allowed.');
      return;
    }
    if (oldValue !== BLANK_SENTINEL && cleaned === oldValue) {
      setRenameError('New value is identical to the current value.');
      return;
    }

    let changed = 0;
    const updated = rows.map((row) => {
      const current = normalizeWhitespace(row[tab] || '');
      const matches = oldValue === BLANK_SENTINEL ? !current : current === oldValue;
      if (!matches) return row;
      changed += 1;
      return { ...row, [tab]: cleaned };
    });
    setRows(updated);
    if (changed > 0) setRenameCount((c) => c + 1);
    cancelRename();
  };

  const handleResetRenames = () => {
    setRows(Array.isArray(initialRows) ? initialRows.map((r) => ({ ...r })) : []);
    setRenameCount(0);
    cancelRename();
  };

  const datalistOptions = useMemo(() => {
    if (activeTab === 'ward_village_group') return existingDbLocationList;
    if (activeTab === 'nationality') {
      return [...new Set([...DICTS.nationalities, ...nationalitySummary.items.filter((i) => !i.isBlank).map((i) => i.value)])];
    }
    if (activeTab === 'religious') {
      const hdcReligions = ['ဗုဒ္ဓ', 'ခရစ်ယာန်', 'အစ္စလာမ်', 'ဟိန္ဒူ', 'နတ်'];
      return [...new Set([...hdcReligions, ...religionSummary.items.filter((i) => !i.isBlank).map((i) => i.value)])];
    }
    return [];
  }, [activeTab, existingDbLocationList, nationalitySummary, religionSummary]);

  const effectiveTotalInFile = totalInFile > 0 ? totalInFile : rows.length + skippedRows.length;

  const filteredSkippedRows = useMemo(() => {
    const q = skippedSearch.trim().toLowerCase();
    if (!q) return skippedRows;
    return skippedRows.filter((r) =>
      String(r.name || '').toLowerCase().includes(q) ||
      String(r.household_no || '').toLowerCase().includes(q) ||
      String(r.date_of_birth || '').toLowerCase().includes(q) ||
      String(r._skipReason || '').toLowerCase().includes(q) ||
      String(r._sourceFile || '').toLowerCase().includes(q)
    );
  }, [skippedRows, skippedSearch]);

  const visibleSkippedRows = useMemo(
    () => (showAllSkipped ? filteredSkippedRows : filteredSkippedRows.slice(0, 200)),
    [filteredSkippedRows, showAllSkipped]
  );

  const hasSkippedFileNames = useMemo(
    () => skippedRows.some((r) => Boolean(r._sourceFile)),
    [skippedRows]
  );

  if (!isOpen) return null;

  const activeItems =
    activeTab === 'ward_village_group'
      ? wvgSummary.items
      : activeTab === 'nationality'
        ? nationalitySummary.items
        : religionSummary.items;

  return (
    <div
      className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pre-upload-review-title"
    >
      <div className="bg-white w-full max-w-4xl max-h-[92vh] flex flex-col border border-gray-900 shadow-2xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-gray-200 flex items-start justify-between gap-4 bg-white">
          <div>
            <div className="flex items-center gap-2">
              <FileSpreadsheet size={16} className="text-gray-900" />
              <h3 id="pre-upload-review-title" className="text-sm font-bold uppercase tracking-wider text-gray-900">
                Pre-Upload Review &amp; Typo Check
              </h3>
            </div>
            <p className="text-[11px] text-gray-500 mt-1" style={myanmarFontStyle}>
              Review unique locations, nationalities, and religions before saving to the database. Rename mistyped entries inline.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancel upload review"
            className="p-1.5 text-gray-500 hover:text-gray-900 hover:bg-gray-100"
          >
            <X size={16} />
          </button>
        </div>

        {/* 3-Stat Skip / Insert Summary Strip */}
        <div className="px-5 py-3 border-b border-gray-200 bg-white grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div className="px-3.5 py-2.5 border border-gray-200 bg-gray-50 flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-gray-600">
              Total in File
            </span>
            <span className="font-mono font-bold text-base text-gray-900 tabular-nums">
              {effectiveTotalInFile.toLocaleString()}
            </span>
          </div>
          <div className="px-3.5 py-2.5 border border-amber-200 bg-amber-50/70 flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-amber-900">
              Already in DB (Will Skip)
            </span>
            <span className="px-2 py-0.5 text-sm font-mono font-bold tabular-nums bg-amber-100 text-amber-950 border border-amber-300">
              {skippedRows.length.toLocaleString()}
            </span>
          </div>
          <div
            className={`px-3.5 py-2.5 border flex items-center justify-between gap-2 ${
              rows.length > 0
                ? 'border-emerald-200 bg-emerald-50/70'
                : 'border-gray-200 bg-gray-50'
            }`}
          >
            <span
              className={`text-[10px] font-bold uppercase tracking-wider ${
                rows.length > 0 ? 'text-emerald-900' : 'text-gray-500'
              }`}
            >
              New to Insert
            </span>
            <span
              className={`px-2 py-0.5 text-sm font-mono font-bold tabular-nums border ${
                rows.length > 0
                  ? 'bg-emerald-100 text-emerald-950 border-emerald-300'
                  : 'bg-gray-100 text-gray-600 border-gray-300'
              }`}
            >
              {rows.length.toLocaleString()}
            </span>
          </div>
        </div>

        {/* Metadata Strip */}
        <div className="px-5 py-2.5 border-b border-gray-200 bg-gray-50 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-gray-500 font-semibold">
              {fileCount > 1 ? 'Files' : 'Source File'}
            </div>
            <div className="font-medium text-gray-900 truncate mt-0.5" title={fileLabel}>
              {fileCount > 1 ? `${fileCount} files` : fileLabel || 'Uploaded file'}
            </div>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wider text-gray-500 font-semibold">Location Status (New Rows)</div>
            <div className="mt-0.5" style={myanmarFontStyle}>
              {rows.length === 0 ? (
                <span className="text-gray-500">No new rows to check</span>
              ) : loadingDbLocations ? (
                <span className="inline-flex items-center gap-1 text-gray-600">
                  <Loader2 size={12} className="animate-spin" /> Checking DB...
                </span>
              ) : dbCheckFailed ? (
                <span className="text-amber-700 font-medium">DB check unavailable</span>
              ) : wvgSummary.newCount > 0 ? (
                <span className="text-amber-800 font-semibold">
                  {wvgSummary.newCount} new / possible typo{wvgSummary.newCount !== 1 ? 's' : ''}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                  <CheckCircle2 size={13} /> All match DB
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center justify-between sm:justify-end gap-2">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-gray-500 font-semibold">Blanks (New Rows)</div>
              <div className="font-mono text-xs text-gray-700 mt-0.5">
                Nat: {nationalitySummary.blankCount} · Rel: {religionSummary.blankCount}
              </div>
            </div>
            {renameCount > 0 && (
              <button
                type="button"
                onClick={handleResetRenames}
                title="Undo all in-memory renames"
                className="p-1.5 border border-gray-300 bg-white text-gray-700 hover:border-gray-900"
              >
                <RotateCcw size={13} />
              </button>
            )}
          </div>
        </div>

        {/* Tabs */}
        <div className="px-5 pt-3 border-b border-gray-200 flex items-center gap-1 overflow-x-auto bg-white">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.key;
            const badge =
              t.key === 'ward_village_group'
                ? wvgSummary.newCount > 0
                  ? { text: `${wvgSummary.newCount} new`, tone: 'amber' }
                  : null
                : t.key === 'nationality'
                  ? nationalitySummary.blankCount > 0
                    ? { text: `${nationalitySummary.blankCount} blank`, tone: 'amber' }
                    : null
                  : religionSummary.blankCount > 0
                    ? { text: `${religionSummary.blankCount} blank`, tone: 'amber' }
                    : null;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => {
                  setActiveTab(t.key);
                  cancelRename();
                }}
                className={`flex items-center gap-1.5 px-3.5 py-2.5 text-[11px] font-semibold uppercase tracking-wider border-b-2 whitespace-nowrap transition-colors ${
                  active
                    ? 'border-gray-900 text-gray-900'
                    : 'border-transparent text-gray-500 hover:text-gray-900'
                }`}
              >
                <Icon size={13} />
                {t.label}
                {badge && (
                  <span className="ml-1 px-1.5 py-0.5 text-[9px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                    {badge.text}
                  </span>
                )}
              </button>
            );
          })}
          {skippedRows.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setActiveTab('skipped');
                cancelRename();
              }}
              className={`flex items-center gap-1.5 px-3.5 py-2.5 text-[11px] font-semibold uppercase tracking-wider border-b-2 whitespace-nowrap transition-colors ${
                activeTab === 'skipped'
                  ? 'border-amber-700 text-amber-950'
                  : 'border-transparent text-gray-500 hover:text-gray-900'
              }`}
            >
              <CopyX size={13} />
              Duplicates / Skipped
              <span className="ml-1 px-1.5 py-0.5 text-[9px] font-bold font-mono bg-amber-100 text-amber-900 border border-amber-300">
                {skippedRows.length.toLocaleString()}
              </span>
            </button>
          )}
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex-1 space-y-3">
          {activeTab === 'skipped' ? (
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <p className="text-xs text-gray-600" style={myanmarFontStyle}>
                  These <strong className="font-mono text-gray-900">{skippedRows.length.toLocaleString()}</strong> row
                  {skippedRows.length !== 1 ? 's' : ''} matched existing database records (or earlier rows in this file) and will be skipped automatically.
                </p>
                <div className="relative w-full sm:w-64 shrink-0">
                  <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    type="text"
                    value={skippedSearch}
                    onChange={(e) => setSkippedSearch(e.target.value)}
                    placeholder="Filter skipped rows..."
                    className="w-full h-8 pl-8 pr-2.5 text-xs border border-gray-300 focus:border-gray-900 outline-none"
                    style={myanmarFontStyle}
                  />
                </div>
              </div>

              <div className="border border-gray-200 overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead className="bg-gray-50 border-b border-gray-200">
                    <tr>
                      <th className="px-3.5 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500 w-24">
                        Excel Row #
                      </th>
                      <th className="px-3.5 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                        Household No.
                      </th>
                      <th className="px-3.5 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                        Name
                      </th>
                      <th className="px-3.5 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500 w-28">
                        DOB
                      </th>
                      <th className="px-3.5 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500 w-44">
                        Match Reason
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 text-xs">
                    {visibleSkippedRows.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-gray-500">
                          No skipped rows match your search filter.
                        </td>
                      </tr>
                    ) : (
                      visibleSkippedRows.map((row, idx) => {
                        const isSmartCard = String(row._skipReason || '').includes('Smart Card');
                        return (
                          <tr key={`${row._sourceFile || ''}-${row._rowNumber || idx}-${idx}`} className="bg-white hover:bg-gray-50">
                            <td className="px-3.5 py-2 font-mono text-[11px] text-gray-700 align-top">
                              <div>#{row._rowNumber ?? row._sourceRow ?? idx + 2}</div>
                              {hasSkippedFileNames && row._sourceFile && (
                                <div className="text-[10px] text-gray-400 truncate max-w-[120px]" title={row._sourceFile}>
                                  {row._sourceFile}
                                </div>
                              )}
                            </td>
                            <td className="px-3.5 py-2 text-gray-900 font-medium align-top" style={myanmarFontStyle}>
                              {row.household_no || '—'}
                            </td>
                            <td className="px-3.5 py-2 text-gray-900 align-top" style={myanmarFontStyle}>
                              {row.name || '—'}
                            </td>
                            <td className="px-3.5 py-2 text-gray-700 font-mono text-[11px] align-top whitespace-nowrap" style={myanmarFontStyle}>
                              {row.date_of_birth || '—'}
                            </td>
                            <td className="px-3.5 py-2 align-top">
                              <span
                                className={`inline-block px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider border ${
                                  isSmartCard
                                    ? 'bg-blue-50 text-blue-900 border-blue-200'
                                    : 'bg-amber-50 text-amber-900 border-amber-200'
                                }`}
                              >
                                {row._skipReason || 'Existing Person'}
                              </span>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {filteredSkippedRows.length > 200 && !showAllSkipped && (
                <div className="flex items-center justify-between text-xs text-gray-600 pt-1">
                  <span>
                    Showing first 200 of {filteredSkippedRows.length.toLocaleString()} skipped rows.
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowAllSkipped(true)}
                    className="px-3 py-1 border border-gray-300 bg-white text-gray-900 text-[11px] font-semibold uppercase tracking-wider hover:border-gray-900"
                  >
                    Show All ({filteredSkippedRows.length.toLocaleString()})
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
          {renameCount > 0 && (
            <div className="px-3 py-2 border border-blue-200 bg-blue-50 text-blue-900 text-xs flex items-center justify-between">
              <span>
                <strong>{renameCount}</strong> rename{renameCount !== 1 ? 's' : ''} applied in memory to new rows (skipped rows untouched).
              </span>
              <button
                type="button"
                onClick={handleResetRenames}
                className="text-[11px] underline font-medium hover:text-blue-950"
              >
                Reset all
              </button>
            </div>
          )}

          {activeTab === 'ward_village_group' && wvgSummary.newCount > 0 && (
            <div className="flex items-start gap-2 px-3 py-2.5 border border-amber-300 bg-amber-50 text-amber-950 text-xs" style={myanmarFontStyle}>
              <AlertTriangle size={14} className="shrink-0 mt-0.5 text-amber-700" />
              <span>
                Locations highlighted in amber do not yet exist in the database for their township. Verify spelling or click <strong>Rename</strong> to match an existing entry before uploading.
              </span>
            </div>
          )}

          <datalist id="pre-upload-rename-suggestions">
            {datalistOptions.map((opt) => (
              <option key={opt} value={opt} />
            ))}
          </datalist>

          <div className="border border-gray-200 overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-gray-50 border-b border-gray-200">
                <tr>
                  <th className="px-4 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                    Value
                  </th>
                  {activeTab === 'ward_village_group' && (
                    <th className="px-3 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500 w-44">
                      DB Check
                    </th>
                  )}
                  <th className="px-3 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500 text-right w-24">
                    Rows
                  </th>
                  <th className="px-4 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500 text-right w-40">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {activeItems.length === 0 ? (
                  <tr>
                    <td colSpan={activeTab === 'ward_village_group' ? 4 : 3} className="px-4 py-8 text-center text-xs text-gray-500">
                      No values found in uploaded rows.
                    </td>
                  </tr>
                ) : (
                  activeItems.map((item) => {
                    const rowKey = `${activeTab}:${item.value}`;
                    const isEditing = editingKey === rowKey;
                    const isNewLocation = activeTab === 'ward_village_group' && item.checkedDb && item.missingInDb;
                    return (
                      <tr
                        key={rowKey}
                        className={isNewLocation ? 'bg-amber-50/50' : item.isBlank ? 'bg-amber-50/30' : 'bg-white'}
                      >
                        <td className="px-4 py-2.5 text-xs text-gray-900" style={myanmarFontStyle}>
                          {isEditing ? (
                            <div className="space-y-1">
                              <input
                                type="text"
                                value={renameValue}
                                list="pre-upload-rename-suggestions"
                                onChange={(e) => {
                                  setRenameValue(e.target.value);
                                  setRenameError('');
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') applyRename(activeTab, item.value);
                                  if (e.key === 'Escape') cancelRename();
                                }}
                                maxLength={200}
                                placeholder="Enter corrected value..."
                                className="w-full h-8 px-2.5 text-xs border border-gray-900 outline-none bg-white"
                                style={myanmarFontStyle}
                                autoFocus
                              />
                              {renameError && <p className="text-[11px] text-red-600">{renameError}</p>}
                            </div>
                          ) : item.isBlank ? (
                            <span className="inline-flex items-center px-2 py-0.5 bg-amber-100 text-amber-900 border border-amber-300 text-[11px] font-medium">
                              {BLANK_LABEL}
                            </span>
                          ) : (
                            <div className="flex items-center gap-2 flex-wrap">
                              <span>{item.value}</span>
                              {activeTab === 'ward_village_group' && item.kind && (
                                <span className="text-[9px] uppercase tracking-wider px-1.5 py-0.5 bg-gray-100 border border-gray-200 text-gray-600">
                                  {item.kind}
                                </span>
                              )}
                            </div>
                          )}
                        </td>

                        {activeTab === 'ward_village_group' && (
                          <td className="px-3 py-2.5 text-[10px] uppercase tracking-wider">
                            {loadingDbLocations ? (
                              <span className="text-gray-400">Checking...</span>
                            ) : isNewLocation ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-amber-100 text-amber-900 border border-amber-300 font-semibold">
                                <AlertTriangle size={10} /> New / Possible Typo
                              </span>
                            ) : item.checkedDb ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-200 font-medium">
                                <CheckCircle2 size={10} /> Exists
                              </span>
                            ) : (
                              <span className="text-gray-400">Unchecked</span>
                            )}
                          </td>
                        )}

                        <td className="px-3 py-2.5 text-xs text-right font-mono tabular-nums text-gray-800">
                          {item.count.toLocaleString()}
                        </td>

                        <td className="px-4 py-2.5 text-right">
                          {isEditing ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => applyRename(activeTab, item.value)}
                                className="h-7 px-2.5 bg-gray-900 text-white text-[10px] font-semibold uppercase tracking-wider hover:bg-gray-800 inline-flex items-center gap-1"
                              >
                                <Check size={11} /> Apply
                              </button>
                              <button
                                type="button"
                                onClick={cancelRename}
                                className="h-7 px-2 bg-white border border-gray-300 text-gray-700 text-[10px] uppercase hover:border-gray-900"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => startRename(activeTab, item)}
                              className="h-7 px-2.5 bg-white border border-gray-300 text-gray-800 text-[10px] font-semibold uppercase tracking-wider hover:border-gray-900 hover:bg-gray-900 hover:text-white transition-colors inline-flex items-center gap-1"
                            >
                              <Pencil size={10} /> {item.isBlank ? 'Fill' : 'Rename'}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-gray-200 bg-gray-50 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="text-[11px] text-gray-600">
            {rows.length > 0 ? (
              skippedRows.length > 0 ? (
                <>
                  Ready to insert{' '}
                  <strong className="text-gray-900 font-mono">{rows.length.toLocaleString()}</strong> new record
                  {rows.length !== 1 ? 's' : ''} (
                  <strong className="text-amber-900 font-mono">{skippedRows.length.toLocaleString()}</strong> existing record
                  {skippedRows.length !== 1 ? 's' : ''} will be skipped).
                </>
              ) : (
                <>
                  Ready to insert{' '}
                  <strong className="text-gray-900 font-mono">{rows.length.toLocaleString()}</strong> new record
                  {rows.length !== 1 ? 's' : ''} as a tracked upload batch.
                </>
              )
            ) : (
              <span className="text-amber-900 font-medium">
                All records in this file already exist in the database (0 new records to upload).
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 justify-end">
            <button
              type="button"
              onClick={onCancel}
              className="h-9 px-4 bg-white border border-gray-300 text-gray-900 text-[11px] font-semibold uppercase tracking-wider hover:bg-gray-100"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onConfirm(rows)}
              disabled={Boolean(editingKey) || rows.length === 0}
              className="h-9 px-5 bg-gray-900 text-white text-[11px] font-semibold uppercase tracking-wider hover:bg-gray-800 transition-colors disabled:opacity-40"
            >
              Confirm &amp; Upload New Only ({rows.length.toLocaleString()})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default PreUploadReviewModal;
