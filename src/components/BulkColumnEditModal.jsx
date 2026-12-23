import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  X,
  Search,
  Loader2,
  AlertTriangle,
  Check,
  ChevronRight,
  ChevronLeft,
  ArrowRight,
  Replace,
  ShieldCheck,
  Eye,
} from 'lucide-react';
import { supabase, verifyOfficerPassword } from '../lib/supabase';
import { invalidateHouseholdReadCaches } from '../lib/offlineCache';
import {
  normalizeWhitespace,
  normalizeCommaList,
  autoCorrectWardVillageGroup,
  detectWardVillageGroupType,
  DICTS,
} from '../lib/householdValidation';

export const BULK_EDIT_ROLES = ['system', 'master', 'admin', 'regional', 'ops'];

export function canUserBulkEdit(user) {
  return Boolean(
    user &&
    BULK_EDIT_ROLES.includes(user.role) &&
    !['viewer', 'sub_township'].includes(user.access_level) &&
    user.is_active !== false
  );
}

const COLUMNS = [
  { key: 'ward_village_group', label: 'Ward / Village / Group', mm: 'ရပ်ကွက် / ကျေးရွာ / အုပ်စု' },
  { key: 'nationality', label: 'Nationality', mm: 'လူမျိုး' },
  { key: 'religious', label: 'Religion', mm: 'ကိုးကွယ်သည့်ဘာသာ' },
  { key: 'occupation', label: 'Occupation', mm: 'အလုပ်အကိုင်' },
  { key: 'resident_status', label: 'Resident Status', mm: 'နေထိုင်မှုအဆင့်အတန်း' },
];

const RESIDENT_STATUS_OPTIONS = ['တအာင်း', 'ပြည်နယ်ခြားသား'];
const BLANK_SENTINEL = '__BLANK__';
const BLANK_LABEL = '(Blank / Empty)';

const STEPS = [
  { id: 1, label: 'Target' },
  { id: 2, label: 'Pick Value' },
  { id: 3, label: 'Preview' },
  { id: 4, label: 'Confirm' },
];

const myanmarFontStyle = {
  fontFamily: "Inter, 'Pyidaungsu', sans-serif",
};

const normalizeWvgValue = (raw) => {
  const cleaned = normalizeCommaList(normalizeWhitespace(raw || ''));
  if (!cleaned) return '';
  return cleaned
    .split(', ')
    .map((part) => autoCorrectWardVillageGroup(part.trim()))
    .filter(Boolean)
    .join(', ');
};

const validateWvgValue = (raw) => {
  const normalized = normalizeWvgValue(raw);
  if (!normalized) {
    return { valid: false, normalized: '', error: 'Replacement value is required for Ward / Village / Group.' };
  }
  if (normalized.length > 200) {
    return { valid: false, normalized, error: 'Replacement value must be 200 characters or fewer.' };
  }
  const parts = normalized.split(/[,၊]/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) {
    return { valid: false, normalized, error: 'Enter at least one valid location token.' };
  }
  const invalidParts = parts.filter((p) => detectWardVillageGroupType(p) === 'unknown');
  if (invalidParts.length > 0) {
    return {
      valid: false,
      normalized,
      error: `Each token must include ရပ်ကွက်, ရွာ, or အုပ်စု (invalid: ${invalidParts.join(', ')}).`,
    };
  }
  return { valid: true, normalized, error: '' };
};

const BulkColumnEditModal = ({
  isOpen,
  user,
  initialDistrict = '',
  initialTownship = '',
  initialLocationFilter = '',
  onClose,
  onSuccess,
}) => {
  const allowed = canUserBulkEdit(user);
  const isCentral = user?.access_level === 'central';

  const districtFilter = useMemo(
    () => (user?.access_level !== 'central' && user?.allowed_districts?.length > 0 ? user.allowed_districts : null),
    [user?.access_level, user?.allowed_districts]
  );

  const townshipFilter = useMemo(
    () =>
      (user?.access_level === 'township' || user?.access_level === 'sub_township') && user?.allowed_townships?.length > 0
        ? user.allowed_townships
        : null,
    [user?.access_level, user?.allowed_townships]
  );

  const [step, setStep] = useState(1);

  // Step 1: target state
  const [districts, setDistricts] = useState([]);
  const [townships, setTownships] = useState([]);
  const [locations, setLocations] = useState([]);
  const [loadingGeo, setLoadingGeo] = useState(false);

  const [district, setDistrict] = useState('');
  const [township, setTownship] = useState('');
  const [locationFilter, setLocationFilter] = useState('');
  const [column, setColumn] = useState('ward_village_group');

  // Step 2: preview values
  const [valueRows, setValueRows] = useState([]);
  const [loadingValues, setLoadingValues] = useState(false);
  const [valueSearch, setValueSearch] = useState('');
  const [kindFilter, setKindFilter] = useState('all');
  const [selectedRow, setSelectedRow] = useState(null);

  // Step 3: replacement & dry-run
  const [newValue, setNewValue] = useState('');
  const [previewResult, setPreviewResult] = useState(null);
  const [previewing, setPreviewing] = useState(false);

  // Step 4: audited confirmation
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState('');
  const [applying, setApplying] = useState(false);

  // Feedback
  const [error, setError] = useState('');

  const resetDownstreamFromStep = (targetStep) => {
    setError('');
    setPinError('');
    if (targetStep <= 1) {
      setValueRows([]);
      setValueSearch('');
      setKindFilter('all');
    }
    if (targetStep <= 2) {
      setSelectedRow(null);
      setNewValue('');
    }
    if (targetStep <= 3) {
      setPreviewResult(null);
      setReason('');
      setPin('');
    }
  };

  // Initialize modal state whenever opened
  useEffect(() => {
    if (!isOpen || !allowed) return;
    setStep(1);
    setDistrict(initialDistrict || (districtFilter?.length === 1 ? districtFilter[0] : ''));
    setTownship(initialTownship || (townshipFilter?.length === 1 ? townshipFilter[0] : ''));
    setLocationFilter(initialLocationFilter || '');
    setColumn('ward_village_group');
    setValueRows([]);
    setValueSearch('');
    setKindFilter('all');
    setSelectedRow(null);
    setNewValue('');
    setPreviewResult(null);
    setReason('');
    setPin('');
    setPinError('');
    setError('');
  }, [isOpen, allowed, initialDistrict, initialTownship, initialLocationFilter, districtFilter, townshipFilter]);

  // Load allowed districts on open
  useEffect(() => {
    if (!isOpen || !allowed) return;
    let cancelled = false;
    (async () => {
      setLoadingGeo(true);
      try {
        const { data, error: rpcErr } = await supabase.rpc('report_districts');
        if (rpcErr) throw rpcErr;
        let list = (data || []).map((d) => d.district).filter(Boolean);
        if (districtFilter) list = list.filter((d) => districtFilter.includes(d));
        if (!cancelled) {
          setDistricts(list);
          if (!isCentral && list.length === 1) {
            setDistrict((prev) => prev || list[0]);
          }
        }
      } catch (err) {
        if (!cancelled) setError(err?.message || 'Failed to load districts.');
      } finally {
        if (!cancelled) setLoadingGeo(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, allowed, districtFilter, isCentral]);

  // Load townships whenever district changes
  useEffect(() => {
    if (!isOpen || !allowed) return;
    if (!district) {
      setTownships([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const { data, error: rpcErr } = await supabase.rpc('report_townships', { p_district: district });
        if (rpcErr) throw rpcErr;
        let list = (data || []).map((t) => t.township).filter(Boolean);
        if (townshipFilter) list = list.filter((t) => townshipFilter.includes(t));
        if (!cancelled) {
          setTownships(list);
          setTownship((prev) => {
            if (prev && list.includes(prev)) return prev;
            if (!isCentral && list.length === 1) return list[0];
            return '';
          });
        }
      } catch (err) {
        if (!cancelled) {
          setTownships([]);
          setError(err?.message || 'Failed to load townships.');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, allowed, district, townshipFilter, isCentral]);

  // Load optional location tokens when district + township are selected
  useEffect(() => {
    if (!isOpen || !allowed) return;
    if (!district || !township) {
      setLocations([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const { data, error: rpcErr } = await supabase.rpc('stats_locations', {
          p_district: district,
          p_township: township,
        });
        if (rpcErr) throw rpcErr;
        if (!cancelled) {
          const list = data || [];
          setLocations(list);
          setLocationFilter((prev) => (prev && list.some((l) => l.name === prev) ? prev : ''));
        }
      } catch {
        if (!cancelled) setLocations([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, allowed, district, township]);

  // Escape key handler (disabled during active write)
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !applying) {
        setPin('');
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, applying, onClose]);

  const handleClose = useCallback(() => {
    if (applying) return;
    setPin('');
    setPinError('');
    onClose();
  }, [applying, onClose]);

  const columnMeta = useMemo(() => COLUMNS.find((c) => c.key === column) || COLUMNS[0], [column]);

  const oldValueParam = useMemo(() => {
    if (!selectedRow) return '';
    return selectedRow.kind === 'blank' ? BLANK_SENTINEL : selectedRow.value;
  }, [selectedRow]);

  const wvgCheck = useMemo(() => {
    if (column !== 'ward_village_group') return null;
    if (!newValue.trim()) return { valid: false, normalized: '', error: '' };
    return validateWvgValue(newValue);
  }, [column, newValue]);

  const effectiveNewValue = useMemo(() => {
    if (column === 'ward_village_group') return normalizeWvgValue(newValue);
    return normalizeWhitespace(newValue || '');
  }, [column, newValue]);

  const newValueValidationError = useMemo(() => {
    if (!selectedRow) return '';
    if (column === 'ward_village_group') {
      if (oldValueParam !== BLANK_SENTINEL && /[,၊]/.test(oldValueParam)) {
        return 'Select a single location token to replace.';
      }
      if (!newValue.trim()) return 'Replacement value is required.';
      if (wvgCheck && !wvgCheck.valid) return wvgCheck.error;
      if (oldValueParam !== BLANK_SENTINEL && wvgCheck?.normalized === oldValueParam) {
        return 'New value is identical to the selected value.';
      }
      return '';
    }
    if (effectiveNewValue.length > 200) {
      return 'New value must be 200 characters or fewer.';
    }
    if (oldValueParam === BLANK_SENTINEL && !effectiveNewValue) {
      return 'Enter a value to fill blank entries.';
    }
    if (oldValueParam !== BLANK_SENTINEL && effectiveNewValue === oldValueParam) {
      return 'New value is identical to the selected value.';
    }
    return '';
  }, [selectedRow, column, oldValueParam, newValue, wvgCheck, effectiveNewValue]);

  // Suggestions for Step 3
  const datalistSuggestions = useMemo(() => {
    const existing = valueRows
      .filter((r) => r.kind !== 'blank' && r.value && r.value !== selectedRow?.value)
      .map((r) => r.value);
    const dict =
      column === 'religious'
        ? DICTS.religions
        : column === 'nationality'
          ? DICTS.nationalities
          : column === 'resident_status'
            ? RESIDENT_STATUS_OPTIONS
            : [];
    return [...new Set([...dict, ...existing])].filter((v) => v !== selectedRow?.value);
  }, [column, valueRows, selectedRow]);

  const quickPickOptions = useMemo(() => {
    if (column === 'religious') return DICTS.religions.filter((v) => v !== selectedRow?.value);
    if (column === 'resident_status') return RESIDENT_STATUS_OPTIONS.filter((v) => v !== selectedRow?.value);
    return [];
  }, [column, selectedRow]);

  // Filtered Step 2 values
  const filteredValueRows = useMemo(() => {
    const q = valueSearch.trim().toLowerCase();
    return valueRows.filter((row) => {
      if (kindFilter === 'blank' && row.kind !== 'blank') return false;
      if (['ward', 'group', 'village'].includes(kindFilter) && row.kind !== kindFilter) return false;
      if (!q) return true;
      return String(row.value || '').toLowerCase().includes(q);
    });
  }, [valueRows, valueSearch, kindFilter]);

  const hasBlankRow = useMemo(() => valueRows.some((r) => r.kind === 'blank'), [valueRows]);

  const isTownshipScoped = user?.access_level === 'township';
  const canLoadValues = isCentral || (isTownshipScoped ? Boolean(township) : Boolean(district));

  const handleLoadValues = async () => {
    if (!canLoadValues) {
      setError('Select a District or Township within your scope before loading values.');
      return;
    }
    setLoadingValues(true);
    setError('');
    resetDownstreamFromStep(2);
    try {
      const { data, error: rpcErr } = await supabase.rpc('bulk_preview_column_values', {
        p_district: district || null,
        p_township: township || null,
        p_column: column,
        p_location_filter: locationFilter || null,
      });
      if (rpcErr) throw rpcErr;
      setValueRows(data || []);
      setKindFilter('all');
      setValueSearch('');
      setStep(2);
    } catch (err) {
      setError(err?.message || 'Could not load column values.');
    } finally {
      setLoadingValues(false);
    }
  };

  const handlePickRow = (row) => {
    setSelectedRow(row);
    setNewValue('');
    setPreviewResult(null);
    setReason('');
    setPin('');
    setPinError('');
    setError('');
    setStep(3);
  };

  const handlePreviewChanges = async () => {
    if (!selectedRow) return;
    if (newValueValidationError) {
      setError(newValueValidationError);
      return;
    }
    setPreviewing(true);
    setError('');
    setPreviewResult(null);
    try {
      const { data, error: rpcErr } = await supabase.rpc('bulk_replace_column_value', {
        p_district: district || null,
        p_township: township || null,
        p_column: column,
        p_old_value: oldValueParam,
        p_new_value: effectiveNewValue || null,
        p_reason: '',
        p_location_filter: locationFilter || null,
        p_dry_run: true,
      });
      if (rpcErr) throw rpcErr;
      setPreviewResult(data);
    } catch (err) {
      setError(err?.message || 'Dry-run preview failed.');
    } finally {
      setPreviewing(false);
    }
  };

  const handleApplyBulkUpdate = async () => {
    if (!allowed || !selectedRow || !previewResult || previewResult.affected_rows <= 0) return;
    if (newValueValidationError) {
      setError(newValueValidationError);
      return;
    }
    const cleanReason = reason.trim();
    if (!cleanReason) {
      setError('A non-empty reason is required for audited bulk updates.');
      return;
    }
    if (cleanReason.length > 500) {
      setError('Reason must be 500 characters or fewer.');
      return;
    }
    if (!pin.trim()) {
      setPinError('Enter your account password / PIN to confirm.');
      return;
    }

    setApplying(true);
    setError('');
    setPinError('');

    try {
      // Verify officer password in isolated ephemeral client (preserves active 2FA session)
      const userEmail =
        user?.email ||
        (user?.profile?.username
          ? `${user.profile.username}@tps.idtl`
          : user?.username
            ? user.username.includes('@')
              ? user.username
              : `${user.username}@tps.idtl`
            : '');

      if (!userEmail) {
        setPinError('Could not resolve officer account email for verification.');
        setApplying(false);
        return;
      }

      const { error: authErr } = await verifyOfficerPassword(userEmail, pin.trim());
      if (authErr) {
        setPin('');
        setPinError(authErr.message || 'လျှို့ဝှက်နံပါတ် မှားယွင်းနေပါသည်။ (Incorrect PIN / password).');
        setApplying(false);
        return;
      }

      const { data, error: rpcErr } = await supabase.rpc('bulk_replace_column_value', {
        p_district: district || null,
        p_township: township || null,
        p_column: column,
        p_old_value: oldValueParam,
        p_new_value: effectiveNewValue || null,
        p_reason: cleanReason,
        p_location_filter: locationFilter || null,
        p_dry_run: false,
      });
      if (rpcErr) throw rpcErr;

      // Clear PIN immediately and wipe stale read caches across Reports & Statistics
      setPin('');
      await invalidateHouseholdReadCaches();

      onSuccess?.({
        column,
        oldValue: oldValueParam,
        newValue: data?.new_value ?? (effectiveNewValue || null),
        affectedRows: Number(data?.affected_rows ?? 0),
        affectedHouseholds: Number(data?.affected_households ?? 0),
        district: district || null,
        township: township || null,
      });
      onClose();
    } catch (err) {
      setPin('');
      setError(err?.message || 'Bulk update failed.');
    } finally {
      setApplying(false);
    }
  };

  if (!isOpen || !allowed) return null;

  const groupedLocations = {
    ward: locations.filter((l) => l.kind === 'ward'),
    group: locations.filter((l) => l.kind === 'group'),
    village: locations.filter((l) => l.kind === 'village'),
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bulk-edit-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="bg-white border border-gray-900 w-full max-w-4xl max-h-[92vh] flex flex-col shadow-2xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-gray-200 flex items-start justify-between gap-4 bg-white">
          <div>
            <div className="flex items-center gap-2">
              <Replace size={16} className="text-gray-900" />
              <h3
                id="bulk-edit-modal-title"
                className="text-sm font-semibold text-gray-900 uppercase tracking-wider"
              >
                Bulk Find &amp; Replace
              </h3>
            </div>
            <p className="text-[11px] text-gray-500 mt-1" style={myanmarFontStyle}>
              Standardize mistyped locations or fill blank demographic values across records with dry-run preview and audit logging.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={applying}
            aria-label="Close bulk edit modal"
            className="p-1.5 text-gray-500 hover:text-gray-900 hover:bg-gray-100 transition-colors disabled:opacity-40"
          >
            <X size={16} />
          </button>
        </div>

        {/* Stepper */}
        <div className="px-5 py-3 border-b border-gray-200 bg-gray-50 flex items-center gap-2 overflow-x-auto">
          {STEPS.map((s, idx) => {
            const active = step === s.id;
            const completed = step > s.id;
            const canJump =
              !applying &&
              (s.id === 1 ||
                (s.id === 2 && valueRows.length > 0) ||
                (s.id === 3 && Boolean(selectedRow)) ||
                (s.id === 4 && previewResult?.affected_rows > 0));
            return (
              <React.Fragment key={s.id}>
                <button
                  type="button"
                  disabled={!canJump}
                  onClick={() => canJump && setStep(s.id)}
                  className={`flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium uppercase tracking-wider border whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-gray-900 text-white border-gray-900'
                      : completed
                        ? 'bg-white text-gray-900 border-gray-400 hover:border-gray-900'
                        : 'bg-white text-gray-400 border-gray-200 cursor-not-allowed'
                  }`}
                >
                  <span className="font-mono text-[10px]">{completed ? <Check size={11} /> : s.id}</span>
                  {s.label}
                </button>
                {idx < STEPS.length - 1 && <ChevronRight size={12} className="text-gray-300 shrink-0" />}
              </React.Fragment>
            );
          })}
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          {error && (
            <div className="flex items-start gap-2.5 p-3 border border-red-300 bg-red-50 text-red-800 text-xs" style={myanmarFontStyle}>
              <AlertTriangle size={15} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* ── STEP 1: TARGET ── */}
          {step === 1 && (
            <div className="space-y-5">
              {isCentral && !district && !township && (
                <div className="flex items-start gap-2.5 p-3 border border-amber-300 bg-amber-50 text-amber-900 text-xs">
                  <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                  <span>
                    Central scope selected with no District/Township filter — preview will scan all districts you can access. Selecting a District or Township is recommended.
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-[10px] font-semibold text-gray-600 uppercase tracking-wider mb-1.5">
                    District (ခရိုင်) {!isCentral && <span className="text-red-500">*</span>}
                  </label>
                  <select
                    value={district}
                    onChange={(e) => {
                      setDistrict(e.target.value);
                      setTownship('');
                      setLocationFilter('');
                      resetDownstreamFromStep(1);
                    }}
                    disabled={loadingGeo || (!isCentral && districts.length === 1)}
                    className="w-full h-9 px-2.5 text-xs bg-white border border-gray-300 focus:border-gray-900 outline-none disabled:bg-gray-100"
                    style={myanmarFontStyle}
                  >
                    <option value="">{isCentral ? 'All Districts (Central)' : 'Select District...'}</option>
                    {districts.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-semibold text-gray-600 uppercase tracking-wider mb-1.5">
                    Township (မြို့နယ်) {isTownshipScoped && <span className="text-red-500">*</span>}
                  </label>
                  <select
                    value={township}
                    onChange={(e) => {
                      setTownship(e.target.value);
                      setLocationFilter('');
                      resetDownstreamFromStep(1);
                    }}
                    disabled={!district || (townshipFilter?.length === 1 && townships.length === 1)}
                    className="w-full h-9 px-2.5 text-xs bg-white border border-gray-300 focus:border-gray-900 outline-none disabled:bg-gray-100"
                    style={myanmarFontStyle}
                  >
                    <option value="">
                      {district ? (isTownshipScoped ? 'Select Township...' : 'All Townships') : 'Select District first'}
                    </option>
                    {townships.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-semibold text-gray-600 uppercase tracking-wider mb-1.5">
                    Location Filter (Optional)
                  </label>
                  <select
                    value={locationFilter}
                    onChange={(e) => {
                      setLocationFilter(e.target.value);
                      resetDownstreamFromStep(1);
                    }}
                    disabled={!district || !township || locations.length === 0}
                    className="w-full h-9 px-2.5 text-xs bg-white border border-gray-300 focus:border-gray-900 outline-none disabled:bg-gray-100"
                    style={myanmarFontStyle}
                  >
                    <option value="">All Wards / Groups / Villages</option>
                    {groupedLocations.ward.length > 0 && (
                      <optgroup label="Wards (ရပ်ကွက်)">
                        {groupedLocations.ward.map((l) => (
                          <option key={`ward-${l.name}`} value={l.name}>
                            {l.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {groupedLocations.group.length > 0 && (
                      <optgroup label="Groups (အုပ်စု)">
                        {groupedLocations.group.map((l) => (
                          <option key={`group-${l.name}`} value={l.name}>
                            {l.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {groupedLocations.village.length > 0 && (
                      <optgroup label="Villages (ကျေးရွာ)">
                        {groupedLocations.village.map((l) => (
                          <option key={`village-${l.name}`} value={l.name}>
                            {l.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-semibold text-gray-600 uppercase tracking-wider mb-2">
                  Target Column <span className="text-red-500">*</span>
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {COLUMNS.map((c) => {
                    const selected = column === c.key;
                    return (
                      <button
                        key={c.key}
                        type="button"
                        onClick={() => {
                          setColumn(c.key);
                          resetDownstreamFromStep(1);
                        }}
                        className={`text-left p-3 border transition-colors ${
                          selected
                            ? 'border-gray-900 bg-gray-900 text-white'
                            : 'border-gray-200 bg-white text-gray-900 hover:border-gray-500'
                        }`}
                      >
                        <div className="text-xs font-semibold">{c.label}</div>
                        <div
                          className={`text-[11px] mt-0.5 ${selected ? 'text-gray-300' : 'text-gray-500'}`}
                          style={myanmarFontStyle}
                        >
                          {c.mm}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* ── STEP 2: PICK MISTYPED VALUE ── */}
          {step === 2 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-gray-200">
                <div className="text-xs text-gray-600" style={myanmarFontStyle}>
                  <span className="font-semibold text-gray-900">{columnMeta.label}</span>
                  {' · '}
                  <span>{district || 'All Districts'}</span>
                  {township && ` › ${township}`}
                  {locationFilter && ` › ${locationFilter}`}
                </div>
                <span className="text-[11px] font-mono text-gray-500">
                  {filteredValueRows.length} / {valueRows.length} value{valueRows.length !== 1 ? 's' : ''}
                </span>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <div className="relative flex-1">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    type="text"
                    value={valueSearch}
                    onChange={(e) => setValueSearch(e.target.value)}
                    placeholder="Search existing values..."
                    className="w-full h-9 pl-9 pr-3 text-xs border border-gray-300 focus:border-gray-900 outline-none"
                    style={myanmarFontStyle}
                  />
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {[
                    { key: 'all', label: 'All' },
                    ...(hasBlankRow ? [{ key: 'blank', label: 'Blank Only' }] : []),
                    ...(column === 'ward_village_group'
                      ? [
                          { key: 'ward', label: 'Wards' },
                          { key: 'group', label: 'Groups' },
                          { key: 'village', label: 'Villages' },
                        ]
                      : []),
                  ].map((chip) => (
                    <button
                      key={chip.key}
                      type="button"
                      onClick={() => setKindFilter(chip.key)}
                      className={`h-9 px-3 text-[11px] uppercase tracking-wider border transition-colors ${
                        kindFilter === chip.key
                          ? 'bg-gray-900 text-white border-gray-900'
                          : 'bg-white text-gray-700 border-gray-300 hover:border-gray-900'
                      }`}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="border border-gray-200 max-h-[360px] overflow-y-auto">
                <table className="w-full border-collapse text-left">
                  <thead className="sticky top-0 bg-gray-50 border-b border-gray-200 z-10">
                    <tr>
                      <th className="px-4 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-wider">
                        Value
                      </th>
                      <th className="px-3 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-wider w-24">
                        Type
                      </th>
                      <th className="px-3 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-wider text-right w-28">
                        Members
                      </th>
                      <th className="px-3 py-2.5 text-[10px] font-semibold text-gray-500 uppercase tracking-wider text-right w-28">
                        Households
                      </th>
                      <th className="px-3 py-2.5 w-20" />
                    </tr>
                  </thead>
                  <tbody>
                    {filteredValueRows.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-10 text-center text-xs text-gray-500">
                          No matching values found for the selected filter.
                        </td>
                      </tr>
                    ) : (
                      filteredValueRows.map((row, i) => {
                        const isBlank = row.kind === 'blank';
                        const isSelected =
                          selectedRow && selectedRow.value === row.value && selectedRow.kind === row.kind;
                        return (
                          <tr
                            key={`${row.kind || 'v'}-${row.value}-${i}`}
                            onClick={() => handlePickRow(row)}
                            className={`border-b border-gray-100 cursor-pointer transition-colors ${
                              isSelected ? 'bg-gray-100' : 'hover:bg-gray-50'
                            }`}
                          >
                            <td className="px-4 py-2.5 text-xs text-gray-900" style={myanmarFontStyle}>
                              {isBlank ? (
                                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 bg-amber-100 text-amber-900 border border-amber-300 text-[11px] font-medium">
                                  {BLANK_LABEL}
                                </span>
                              ) : (
                                row.value
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-[10px] uppercase tracking-wider text-gray-500">
                              {row.kind ? (
                                <span
                                  className={`px-1.5 py-0.5 border ${
                                    isBlank
                                      ? 'border-amber-300 bg-amber-50 text-amber-800'
                                      : 'border-gray-200 bg-gray-50 text-gray-600'
                                  }`}
                                >
                                  {row.kind}
                                </span>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-xs text-right font-mono tabular-nums text-gray-900">
                              {Number(row.member_count || 0).toLocaleString()}
                            </td>
                            <td className="px-3 py-2.5 text-xs text-right font-mono tabular-nums text-gray-700">
                              {Number(row.household_count || 0).toLocaleString()}
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              <span className="text-[10px] uppercase tracking-wider font-semibold text-gray-900 underline underline-offset-2">
                                Select
                              </span>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ── STEP 3: NEW VALUE & DRY-RUN PREVIEW ── */}
          {step === 3 && selectedRow && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] gap-3 items-stretch">
                <div className="p-3.5 border border-gray-200 bg-gray-50">
                  <div className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider mb-1">
                    Current Value ({columnMeta.label})
                  </div>
                  <div className="text-sm font-medium text-gray-900 break-words" style={myanmarFontStyle}>
                    {selectedRow.kind === 'blank' ? (
                      <span className="inline-flex items-center px-2 py-0.5 bg-amber-100 text-amber-900 border border-amber-300 text-xs">
                        {BLANK_LABEL}
                      </span>
                    ) : (
                      selectedRow.value
                    )}
                  </div>
                  <div className="text-[11px] text-gray-500 mt-2 font-mono">
                    {Number(selectedRow.member_count || 0).toLocaleString()} members ·{' '}
                    {Number(selectedRow.household_count || 0).toLocaleString()} households
                  </div>
                </div>

                <div className="hidden sm:flex items-center justify-center text-gray-400">
                  <ArrowRight size={18} />
                </div>

                <div className="p-3.5 border border-gray-900 bg-white">
                  <label className="block text-[10px] font-semibold text-gray-900 uppercase tracking-wider mb-1.5">
                    Corrected / New Value{' '}
                    {oldValueParam === BLANK_SENTINEL || column === 'ward_village_group' ? (
                      <span className="text-red-500">*</span>
                    ) : (
                      <span className="text-gray-400 font-normal">(blank clears to NULL)</span>
                    )}
                  </label>
                  <input
                    type="text"
                    value={newValue}
                    list="bulk-edit-value-suggestions"
                    onChange={(e) => {
                      setNewValue(e.target.value);
                      setPreviewResult(null);
                      setError('');
                    }}
                    maxLength={200}
                    placeholder={
                      column === 'ward_village_group'
                        ? 'e.g. မြို့မ ရပ်ကွက် or ပန်သပြေ ရွာ'
                        : 'Enter or pick corrected value...'
                    }
                    className="w-full h-9 px-2.5 text-sm border border-gray-300 focus:border-gray-900 outline-none"
                    style={myanmarFontStyle}
                    autoFocus
                  />
                  <datalist id="bulk-edit-value-suggestions">
                    {datalistSuggestions.map((s) => (
                      <option key={s} value={s} />
                    ))}
                  </datalist>

                  {column === 'ward_village_group' && newValue.trim() && wvgCheck?.normalized && wvgCheck.normalized !== newValue.trim() && (
                    <div className="text-[11px] text-gray-600 mt-1.5" style={myanmarFontStyle}>
                      Normalized: <span className="font-semibold text-gray-900">{wvgCheck.normalized}</span>
                    </div>
                  )}

                  {column === 'ward_village_group' && (
                    <p className="text-[11px] text-gray-500 mt-1.5" style={myanmarFontStyle}>
                      Must include ရပ်ကွက်, ရွာ, or အုပ်စု. Only the exact matching comma-separated token (and matching address token) will be updated.
                    </p>
                  )}

                  {quickPickOptions.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mt-2">
                      {quickPickOptions.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => {
                            setNewValue(opt);
                            setPreviewResult(null);
                            setError('');
                          }}
                          className={`px-2 py-0.5 text-[11px] border transition-colors ${
                            effectiveNewValue === opt
                              ? 'bg-gray-900 text-white border-gray-900'
                              : 'bg-white text-gray-700 border-gray-300 hover:border-gray-900'
                          }`}
                          style={myanmarFontStyle}
                        >
                          {opt}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {newValueValidationError && newValue.trim() !== '' && (
                <div className="text-xs text-red-700 bg-red-50 border border-red-200 px-3 py-2" style={myanmarFontStyle}>
                  {newValueValidationError}
                </div>
              )}

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={handlePreviewChanges}
                  disabled={previewing || Boolean(newValueValidationError)}
                  className="h-9 px-4 bg-gray-900 text-white text-[11px] font-medium uppercase tracking-wider hover:bg-gray-800 transition-colors flex items-center gap-2 disabled:opacity-40"
                >
                  {previewing ? <Loader2 size={13} className="animate-spin" /> : <Eye size={13} />}
                  {previewing ? 'Previewing...' : 'Preview Changes'}
                </button>
                <span className="text-[11px] text-gray-500">
                  Dry-run only — no database records are modified until Step 4.
                </span>
              </div>

              {previewResult && (
                <div className="space-y-3 pt-2">
                  <div
                    className={`p-4 border flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${
                      previewResult.affected_rows > 0
                        ? 'border-blue-300 bg-blue-50 text-blue-950'
                        : 'border-amber-300 bg-amber-50 text-amber-950'
                    }`}
                  >
                    <div>
                      <div className="text-xs font-bold uppercase tracking-wider">
                        {previewResult.affected_rows > 0 ? 'Dry-Run Summary Ready' : 'No Records Matched'}
                      </div>
                      <div className="text-sm mt-1" style={myanmarFontStyle}>
                        <strong className="font-mono">
                          {Number(previewResult.affected_rows || 0).toLocaleString()}
                        </strong>{' '}
                        record{Number(previewResult.affected_rows || 0) !== 1 ? 's' : ''} across{' '}
                        <strong className="font-mono">
                          {Number(previewResult.affected_households || 0).toLocaleString()}
                        </strong>{' '}
                        household{Number(previewResult.affected_households || 0) !== 1 ? 's' : ''} will be updated.
                      </div>
                    </div>
                    {previewResult.affected_rows > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setError('');
                          setStep(4);
                        }}
                        className="h-9 px-4 bg-gray-900 text-white text-[11px] font-medium uppercase tracking-wider hover:bg-gray-800 transition-colors shrink-0 flex items-center gap-1.5"
                      >
                        Proceed to Confirm <ChevronRight size={13} />
                      </button>
                    )}
                  </div>

                  {Array.isArray(previewResult.sample_changes) && previewResult.sample_changes.length > 0 && (
                    <div className="border border-gray-200 max-h-60 overflow-y-auto">
                      <div className="px-3 py-2 bg-gray-50 border-b border-gray-200 text-[10px] font-semibold text-gray-500 uppercase tracking-wider">
                        Sample Before → After Preview (First {previewResult.sample_changes.length} Rows · PII Minimized)
                      </div>
                      <table className="w-full border-collapse text-left">
                        <thead className="bg-white border-b border-gray-200">
                          <tr>
                            <th className="px-3 py-2 text-[10px] font-semibold text-gray-500 uppercase">Household No</th>
                            <th className="px-3 py-2 text-[10px] font-semibold text-gray-500 uppercase">Township</th>
                            <th className="px-3 py-2 text-[10px] font-semibold text-gray-500 uppercase">Before</th>
                            <th className="px-3 py-2 text-[10px] font-semibold text-gray-500 uppercase">After</th>
                          </tr>
                        </thead>
                        <tbody>
                          {previewResult.sample_changes.map((s) => (
                            <tr key={s.id} className="border-b border-gray-100">
                              <td className="px-3 py-2 text-[11px] font-mono text-gray-700" style={myanmarFontStyle}>
                                {s.household_no || '—'}
                              </td>
                              <td className="px-3 py-2 text-[11px] text-gray-600" style={myanmarFontStyle}>
                                {s.township || '—'}
                              </td>
                              <td className="px-3 py-2 text-[11px] text-red-700 line-through" style={myanmarFontStyle}>
                                {s.old_value ? s.old_value : '(Blank)'}
                              </td>
                              <td className="px-3 py-2 text-[11px] text-emerald-800 font-medium" style={myanmarFontStyle}>
                                {s.new_value ? s.new_value : '(Blank / NULL)'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ── STEP 4: AUDITED CONFIRMATION ── */}
          {step === 4 && selectedRow && previewResult && (
            <div className="space-y-4">
              <div className="p-4 border border-gray-900 bg-gray-50 space-y-2 text-xs" style={myanmarFontStyle}>
                <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-gray-900">
                  <ShieldCheck size={14} /> Audited Bulk Update Confirmation
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  <div>
                    <span className="text-gray-500">Scope: </span>
                    <span className="font-medium text-gray-900">
                      {district || 'All Districts'}
                      {township ? ` › ${township}` : ''}
                      {locationFilter ? ` › ${locationFilter}` : ''}
                    </span>
                  </div>
                  <div>
                    <span className="text-gray-500">Column: </span>
                    <span className="font-medium text-gray-900">{columnMeta.label}</span>
                  </div>
                  <div>
                    <span className="text-gray-500">Replace: </span>
                    <span className="font-medium text-red-700">
                      {selectedRow.kind === 'blank' ? BLANK_LABEL : selectedRow.value}
                    </span>
                    <span className="mx-1.5 text-gray-400">→</span>
                    <span className="font-medium text-emerald-800">
                      {previewResult.new_value ?? (effectiveNewValue || '(Blank / NULL)')}
                    </span>
                  </div>
                  <div>
                    <span className="text-gray-500">Impact: </span>
                    <span className="font-mono font-semibold text-gray-900">
                      {Number(previewResult.affected_rows || 0).toLocaleString()} rows ·{' '}
                      {Number(previewResult.affected_households || 0).toLocaleString()} households
                    </span>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-gray-700 uppercase tracking-wider mb-1">
                  Reason for Bulk Update <span className="text-red-500">*</span>
                </label>
                <textarea
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={500}
                  disabled={applying}
                  placeholder="Enter reason (e.g. Correct ward spelling from uploaded sheets, standardize blank religion entries, etc.)"
                  className="w-full p-2.5 text-xs border border-gray-300 focus:border-gray-900 outline-none"
                  style={myanmarFontStyle}
                  autoFocus
                />
                <div className="text-right text-[10px] text-gray-400 mt-0.5 font-mono">{reason.length}/500</div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-gray-700 uppercase tracking-wider mb-1">
                  Officer Password / PIN Verification <span className="text-red-500">*</span>
                </label>
                <input
                  type="password"
                  value={pin}
                  onChange={(e) => {
                    setPin(e.target.value);
                    setPinError('');
                  }}
                  disabled={applying}
                  autoComplete="current-password"
                  placeholder="Enter your account password / PIN"
                  className="w-full h-9 px-3 text-xs border border-gray-300 focus:border-gray-900 outline-none tracking-wide"
                />
                {pinError && (
                  <p className="text-[11px] text-red-600 font-medium mt-1" style={myanmarFontStyle}>
                    {pinError}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-gray-200 bg-gray-50 flex items-center justify-between gap-3">
          <div>
            {step > 1 ? (
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setPinError('');
                  if (step === 4) setPin('');
                  setStep((s) => Math.max(1, s - 1));
                }}
                disabled={applying}
                className="h-9 px-3.5 bg-white border border-gray-300 text-gray-700 text-[11px] font-medium uppercase tracking-wider hover:border-gray-900 hover:text-gray-900 flex items-center gap-1.5 disabled:opacity-40"
              >
                <ChevronLeft size={13} /> Back
              </button>
            ) : (
              <button
                type="button"
                onClick={handleClose}
                disabled={applying}
                className="h-9 px-3.5 bg-white border border-gray-300 text-gray-700 text-[11px] font-medium uppercase tracking-wider hover:border-gray-900 hover:text-gray-900 disabled:opacity-40"
              >
                Cancel
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {step === 1 && (
              <button
                type="button"
                onClick={handleLoadValues}
                disabled={loadingValues || !canLoadValues}
                className="h-9 px-4 bg-gray-900 text-white text-[11px] font-medium uppercase tracking-wider hover:bg-gray-800 transition-colors flex items-center gap-2 disabled:opacity-40"
              >
                {loadingValues ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
                {loadingValues ? 'Loading Values...' : 'Load Existing Values'}
              </button>
            )}

            {step === 4 && (
              <button
                type="button"
                onClick={handleApplyBulkUpdate}
                disabled={applying || !reason.trim() || !pin.trim() || !(previewResult?.affected_rows > 0)}
                className="h-9 px-4 bg-gray-900 text-white text-[11px] font-medium uppercase tracking-wider hover:bg-gray-800 transition-colors flex items-center gap-2 disabled:opacity-40"
              >
                {applying ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                {applying ? 'Applying Update...' : 'Confirm & Apply Update'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default BulkColumnEditModal;
