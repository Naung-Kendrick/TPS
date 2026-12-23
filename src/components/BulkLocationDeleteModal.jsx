import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  X,
  Trash2,
  Loader2,
  AlertTriangle,
  ChevronRight,
  ChevronLeft,
  ShieldAlert,
  Search,
  RefreshCw,
} from 'lucide-react';
import { supabase, verifyOfficerPassword } from '../lib/supabase';
import { invalidateHouseholdReadCaches } from '../lib/offlineCache';

export const BULK_DELETE_ROLES = ['system', 'master', 'admin', 'regional'];

export function canUserBulkDelete(user) {
  return Boolean(
    user &&
    BULK_DELETE_ROLES.includes(user.role) &&
    !['viewer', 'sub_township'].includes(user.access_level) &&
    user.is_active !== false
  );
}

const LOCATION_KINDS = [
  { key: 'ward', label: 'Ward', mm: 'ရပ်ကွက်' },
  { key: 'group', label: 'Group', mm: 'ကျေးရွာအုပ်စု' },
  { key: 'village', label: 'Village', mm: 'ကျေးရွာ' },
];

const STEPS = [
  { id: 1, label: 'Select Location' },
  { id: 2, label: 'Impact Check' },
  { id: 3, label: 'Confirm Delete' },
];

const myanmarFontStyle = {
  fontFamily: "Inter, 'Pyidaungsu', sans-serif",
};

const BulkLocationDeleteModal = ({
  isOpen,
  user,
  initialDistrict = '',
  initialTownship = '',
  initialLocationKind = '',
  initialLocationName = '',
  onClose,
  onSuccess,
}) => {
  const allowed = canUserBulkDelete(user);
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

  // Step 1: exact location state
  const [districts, setDistricts] = useState([]);
  const [townships, setTownships] = useState([]);
  const [liveLocations, setLiveLocations] = useState([]);
  const [loadingGeo, setLoadingGeo] = useState(false);
  const [loadingLocations, setLoadingLocations] = useState(false);

  const [district, setDistrict] = useState('');
  const [township, setTownship] = useState('');
  const [locationKind, setLocationKind] = useState('ward');
  const [locationName, setLocationName] = useState('');
  const [locationSearch, setLocationSearch] = useState('');

  // Step 2: dry-run impact
  const [dryRunResult, setDryRunResult] = useState(null);
  const [checkingImpact, setCheckingImpact] = useState(false);

  // Step 3: triple guard confirmation
  const [typedConfirm, setTypedConfirm] = useState('');
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState('');
  const [deleting, setDeleting] = useState(false);

  // Error banner
  const [error, setError] = useState('');

  const resetImpactAndConfirm = () => {
    setDryRunResult(null);
    setTypedConfirm('');
    setReason('');
    setPin('');
    setPinError('');
    setError('');
  };

  // Initialize state on open
  useEffect(() => {
    if (!isOpen || !allowed) return;
    setStep(1);
    setDistrict(initialDistrict || (districtFilter?.length === 1 ? districtFilter[0] : ''));
    setTownship(initialTownship || (townshipFilter?.length === 1 ? townshipFilter[0] : ''));
    const validKind = ['ward', 'group', 'village'].includes(initialLocationKind) ? initialLocationKind : 'ward';
    setLocationKind(validKind);
    setLocationName(initialLocationName || '');
    setLocationSearch('');
    setLiveLocations([]);
    resetImpactAndConfirm();
  }, [
    isOpen,
    allowed,
    initialDistrict,
    initialTownship,
    initialLocationKind,
    initialLocationName,
    districtFilter,
    townshipFilter,
  ]);

  // Load allowed districts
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

  // Load allowed townships when district changes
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

  // Load exact location names LIVE from DB (never from stale cache) via bulk_preview_column_values
  const fetchLiveLocations = useCallback(async () => {
    if (!district || !township) {
      setLiveLocations([]);
      return;
    }
    setLoadingLocations(true);
    setError('');
    try {
      const { data, error: rpcErr } = await supabase.rpc('bulk_preview_column_values', {
        p_district: district,
        p_township: township,
        p_column: 'ward_village_group',
        p_location_filter: null,
      });
      if (rpcErr) throw rpcErr;
      const nonBlank = (data || []).filter((r) => r.kind !== 'blank' && r.value);
      setLiveLocations(nonBlank);
    } catch (err) {
      setLiveLocations([]);
      setError(err?.message || 'Failed to load live locations from database.');
    } finally {
      setLoadingLocations(false);
    }
  }, [district, township]);

  useEffect(() => {
    if (!isOpen || !allowed) return;
    if (!district || !township) {
      setLiveLocations([]);
      return;
    }
    fetchLiveLocations();
  }, [isOpen, allowed, district, township, fetchLiveLocations]);

  // Sync locationName validity when live list or kind changes
  const kindLocations = useMemo(() => {
    const q = locationSearch.trim().toLowerCase();
    return liveLocations.filter((row) => {
      if (row.kind !== locationKind) return false;
      if (!q) return true;
      return String(row.value || '').toLowerCase().includes(q);
    });
  }, [liveLocations, locationKind, locationSearch]);

  const kindTotalCount = useMemo(
    () => liveLocations.filter((r) => r.kind === locationKind).length,
    [liveLocations, locationKind]
  );

  useEffect(() => {
    if (!locationName || liveLocations.length === 0) return;
    const stillExists = liveLocations.some((r) => r.kind === locationKind && r.value === locationName);
    if (!stillExists) {
      setLocationName('');
    }
  }, [liveLocations, locationKind, locationName]);

  // Step 2: automatically run dry-run impact check whenever entering Step 2
  const runDryRun = useCallback(async () => {
    if (!district || !township || !locationKind || !locationName) return;
    setCheckingImpact(true);
    setDryRunResult(null);
    setError('');
    try {
      const { data, error: rpcErr } = await supabase.rpc('bulk_delete_by_location', {
        p_district: district,
        p_township: township,
        p_location_name: locationName,
        p_location_kind: locationKind,
        p_reason: '',
        p_dry_run: true,
      });
      if (rpcErr) throw rpcErr;
      setDryRunResult(data);
    } catch (err) {
      setError(err?.message || 'Could not calculate deletion impact.');
    } finally {
      setCheckingImpact(false);
    }
  }, [district, township, locationKind, locationName]);

  useEffect(() => {
    if (!isOpen || !allowed || step !== 2) return;
    runDryRun();
  }, [isOpen, allowed, step, runDryRun]);

  // Escape closes modal unless delete is running
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !deleting) {
        setPin('');
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, deleting, onClose]);

  const handleClose = useCallback(() => {
    if (deleting) return;
    setPin('');
    setPinError('');
    onClose();
  }, [deleting, onClose]);

  const kindMeta = useMemo(
    () => LOCATION_KINDS.find((k) => k.key === locationKind) || LOCATION_KINDS[0],
    [locationKind]
  );

  // Triple guard checks
  const exactNameMatched = Boolean(locationName) && typedConfirm.trim() === locationName.trim();
  const reasonValid = reason.trim().length > 0 && reason.trim().length <= 500;
  const pinFilled = pin.trim().length > 0;
  const canExecuteDelete =
    allowed &&
    !deleting &&
    Boolean(dryRunResult?.affected_rows > 0) &&
    exactNameMatched &&
    reasonValid &&
    pinFilled;

  const handleExecuteDelete = async () => {
    if (!canExecuteDelete) return;

    setDeleting(true);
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
        setDeleting(false);
        return;
      }

      const { error: authErr } = await verifyOfficerPassword(userEmail, pin.trim());
      if (authErr) {
        setPin('');
        setPinError(authErr.message || 'လျှို့ဝှက်နံပါတ် မှားယွင်းနေပါသည်။ (Incorrect PIN / password).');
        setDeleting(false);
        return;
      }

      const { data, error: rpcErr } = await supabase.rpc('bulk_delete_by_location', {
        p_district: district,
        p_township: township,
        p_location_name: locationName,
        p_location_kind: locationKind,
        p_reason: reason.trim(),
        p_dry_run: false,
      });
      if (rpcErr) throw rpcErr;

      // Clear PIN immediately and invalidate all Reports & Statistics read caches
      setPin('');
      await invalidateHouseholdReadCaches();

      onSuccess?.({
        district,
        township,
        locationKind,
        locationName,
        affectedRows: Number(data?.affected_rows ?? 0),
        affectedHouseholds: Number(data?.affected_households ?? 0),
      });
      onClose();
    } catch (err) {
      setPin('');
      setError(err?.message || 'Bulk delete failed.');
    } finally {
      setDeleting(false);
    }
  };

  if (!isOpen || !allowed) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bulk-delete-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="bg-white border border-red-700 w-full max-w-2xl max-h-[92vh] flex flex-col shadow-2xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-red-200 bg-red-50/60 flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-red-800">
              <ShieldAlert size={16} />
              <h3
                id="bulk-delete-modal-title"
                className="text-sm font-semibold uppercase tracking-wider"
              >
                Bulk Delete by Location
              </h3>
            </div>
            <p className="text-[11px] text-red-900/80 mt-1" style={myanmarFontStyle}>
              Permanently delete records for one Ward, Village Group, or Village only (တစ်ခုတည်းသော ရပ်ကွက် / အုပ်စု / ကျေးရွာသာ).
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={deleting}
            aria-label="Close bulk delete modal"
            className="p-1.5 text-red-800 hover:bg-red-100 transition-colors disabled:opacity-40"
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
              !deleting &&
              (s.id === 1 ||
                (s.id === 2 && Boolean(district && township && locationKind && locationName)) ||
                (s.id === 3 && Boolean(dryRunResult?.affected_rows > 0)));
            return (
              <React.Fragment key={s.id}>
                <button
                  type="button"
                  disabled={!canJump}
                  onClick={() => canJump && setStep(s.id)}
                  className={`flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium uppercase tracking-wider border whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-red-700 text-white border-red-700'
                      : completed
                        ? 'bg-white text-gray-900 border-gray-400 hover:border-red-700'
                        : 'bg-white text-gray-400 border-gray-200 cursor-not-allowed'
                  }`}
                >
                  <span className="font-mono text-[10px]">{s.id}</span>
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
            <div className="flex items-start gap-2.5 p-3 border border-red-300 bg-red-50 text-red-900 text-xs" style={myanmarFontStyle}>
              <AlertTriangle size={15} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* ── STEP 1: SELECT EXACT LOCATION ── */}
          {step === 1 && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[10px] font-semibold text-gray-600 uppercase tracking-wider mb-1.5">
                    District (ခရိုင်) <span className="text-red-600">*</span>
                  </label>
                  <select
                    value={district}
                    onChange={(e) => {
                      setDistrict(e.target.value);
                      setTownship('');
                      setLocationName('');
                      setLocationSearch('');
                      setLiveLocations([]);
                      resetImpactAndConfirm();
                    }}
                    disabled={loadingGeo || (!isCentral && districts.length === 1)}
                    className="w-full h-9 px-2.5 text-xs bg-white border border-gray-300 focus:border-gray-900 outline-none disabled:bg-gray-100"
                    style={myanmarFontStyle}
                  >
                    <option value="">Select District...</option>
                    {districts.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-semibold text-gray-600 uppercase tracking-wider mb-1.5">
                    Township (မြို့နယ်) <span className="text-red-600">*</span>
                  </label>
                  <select
                    value={township}
                    onChange={(e) => {
                      setTownship(e.target.value);
                      setLocationName('');
                      setLocationSearch('');
                      resetImpactAndConfirm();
                    }}
                    disabled={!district || (townshipFilter?.length === 1 && townships.length === 1)}
                    className="w-full h-9 px-2.5 text-xs bg-white border border-gray-300 focus:border-gray-900 outline-none disabled:bg-gray-100"
                    style={myanmarFontStyle}
                  >
                    <option value="">{district ? 'Select Township...' : 'Select District first'}</option>
                    {townships.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-semibold text-gray-600 uppercase tracking-wider mb-1.5">
                  Location Type <span className="text-red-600">*</span>
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {LOCATION_KINDS.map((k) => {
                    const active = locationKind === k.key;
                    return (
                      <button
                        key={k.key}
                        type="button"
                        onClick={() => {
                          setLocationKind(k.key);
                          setLocationName('');
                          setLocationSearch('');
                          resetImpactAndConfirm();
                        }}
                        className={`p-2.5 border text-left transition-colors ${
                          active
                            ? 'border-gray-900 bg-gray-900 text-white'
                            : 'border-gray-200 bg-white text-gray-900 hover:border-gray-500'
                        }`}
                      >
                        <div className="text-xs font-semibold">{k.label}</div>
                        <div
                          className={`text-[11px] mt-0.5 ${active ? 'text-gray-300' : 'text-gray-500'}`}
                          style={myanmarFontStyle}
                        >
                          {k.mm}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[10px] font-semibold text-gray-600 uppercase tracking-wider">
                    Exact {kindMeta.label} Name (Live DB) <span className="text-red-600">*</span>
                  </label>
                  {district && township && (
                    <button
                      type="button"
                      onClick={fetchLiveLocations}
                      disabled={loadingLocations}
                      className="text-[10px] uppercase tracking-wider text-gray-600 hover:text-gray-900 flex items-center gap-1 disabled:opacity-50"
                    >
                      <RefreshCw size={11} className={loadingLocations ? 'animate-spin' : ''} />
                      Refresh Live
                    </button>
                  )}
                </div>

                {!district || !township ? (
                  <div className="p-4 border border-dashed border-gray-300 text-xs text-gray-500 text-center">
                    Select a District and Township to load live locations.
                  </div>
                ) : loadingLocations ? (
                  <div className="p-6 border border-gray-200 text-xs text-gray-500 flex items-center justify-center gap-2">
                    <Loader2 size={14} className="animate-spin" /> Loading live {kindMeta.label.toLowerCase()} list...
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="relative">
                      <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                      <input
                        type="text"
                        value={locationSearch}
                        onChange={(e) => setLocationSearch(e.target.value)}
                        placeholder={`Filter ${kindTotalCount} ${kindMeta.label.toLowerCase()}(s)...`}
                        className="w-full h-9 pl-9 pr-3 text-xs border border-gray-300 focus:border-gray-900 outline-none"
                        style={myanmarFontStyle}
                      />
                    </div>
                    <div className="border border-gray-200 max-h-52 overflow-y-auto">
                      {kindLocations.length === 0 ? (
                        <div className="p-6 text-center text-xs text-gray-500">
                          No live {kindMeta.label.toLowerCase()} records found in {township}.
                        </div>
                      ) : (
                        kindLocations.map((row) => {
                          const selected = locationName === row.value;
                          return (
                            <button
                              key={`${row.kind}-${row.value}`}
                              type="button"
                              onClick={() => {
                                setLocationName(row.value);
                                resetImpactAndConfirm();
                              }}
                              className={`w-full px-3.5 py-2.5 flex items-center justify-between text-left border-b border-gray-100 last:border-b-0 transition-colors ${
                                selected
                                  ? 'bg-red-50 text-red-950 font-semibold border-l-2 border-l-red-700'
                                  : 'bg-white text-gray-900 hover:bg-gray-50'
                              }`}
                            >
                              <span className="text-xs truncate pr-3" style={myanmarFontStyle}>
                                {row.value}
                              </span>
                              <span className="text-[11px] font-mono text-gray-500 shrink-0 tabular-nums">
                                {Number(row.household_count || 0).toLocaleString()} HH ·{' '}
                                {Number(row.member_count || 0).toLocaleString()} ppl
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ── STEP 2: DRY-RUN IMPACT CHECK ── */}
          {step === 2 && (
            <div className="space-y-4">
              <div className="p-3.5 border border-gray-200 bg-gray-50 text-xs" style={myanmarFontStyle}>
                <div className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider mb-1">
                  Target Selected
                </div>
                <div className="font-medium text-gray-900">
                  {district} › {township} › {kindMeta.label} ({kindMeta.mm}):{' '}
                  <strong className="text-red-800">{locationName}</strong>
                </div>
              </div>

              {checkingImpact ? (
                <div className="p-8 border border-gray-200 flex flex-col items-center justify-center gap-2 text-xs text-gray-600">
                  <Loader2 size={18} className="animate-spin text-red-700" />
                  Calculating exact deletion impact from database (dry-run)...
                </div>
              ) : dryRunResult ? (
                <div
                  className={`p-5 border-2 space-y-4 ${
                    dryRunResult.affected_rows > 0
                      ? 'border-red-600 bg-red-50 text-red-950'
                      : 'border-amber-400 bg-amber-50 text-amber-950'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle
                      size={20}
                      className={`shrink-0 mt-0.5 ${dryRunResult.affected_rows > 0 ? 'text-red-700' : 'text-amber-700'}`}
                    />
                    <div>
                      <div className="text-xs font-bold uppercase tracking-wider">
                        {dryRunResult.affected_rows > 0
                          ? 'Permanent Deletion Impact — Cannot Be Undone'
                          : 'No Matching Records Found'}
                      </div>
                      <p className="text-xs mt-1" style={myanmarFontStyle}>
                        {dryRunResult.affected_rows > 0
                          ? 'Proceeding will permanently delete every record matching this location inside the selected township.'
                          : 'There are currently zero rows matching this exact location name and type.'}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="p-3.5 bg-white border border-red-200">
                      <div className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider">
                        Households (အိမ်ထောင်စု)
                      </div>
                      <div className="text-2xl font-bold font-mono tabular-nums text-red-800 mt-1">
                        {Number(dryRunResult.affected_households || 0).toLocaleString()}
                      </div>
                    </div>
                    <div className="p-3.5 bg-white border border-red-200">
                      <div className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider">
                        Total People (လူဦးရေ)
                      </div>
                      <div className="text-2xl font-bold font-mono tabular-nums text-red-800 mt-1">
                        {Number(dryRunResult.affected_rows || 0).toLocaleString()}
                      </div>
                    </div>
                  </div>

                  {locationKind === 'group' && dryRunResult.affected_rows > 0 && (
                    <div className="text-[11px] bg-white/80 border border-red-300 px-3 py-2 text-red-900" style={myanmarFontStyle}>
                      <strong>Note:</strong> Deleting a Village Group (ကျေးရွာအုပ်စု) removes all household records linked to that group token across its villages.
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          )}

          {/* ── STEP 3: TRIPLE GUARD CONFIRMATION ── */}
          {step === 3 && dryRunResult && (
            <div className="space-y-4">
              <div className="p-3.5 border border-red-600 bg-red-50 text-xs text-red-950 space-y-1" style={myanmarFontStyle}>
                <div className="font-bold uppercase tracking-wider text-[11px] text-red-800">
                  Final Triple-Guard Verification
                </div>
                <div>
                  Deleting <strong>{locationName}</strong> ({kindMeta.label}) in {township}, {district}:{' '}
                  <strong className="font-mono">
                    {Number(dryRunResult.affected_households || 0).toLocaleString()}
                  </strong>{' '}
                  households ·{' '}
                  <strong className="font-mono">
                    {Number(dryRunResult.affected_rows || 0).toLocaleString()}
                  </strong>{' '}
                  people.
                </div>
              </div>

              {/* Guard 1: Exact Location Name */}
              <div>
                <label className="block text-[11px] font-semibold text-gray-800 uppercase tracking-wider mb-1">
                  1. Type Exact Location Name to Confirm <span className="text-red-600">*</span>
                </label>
                <div className="text-[11px] text-gray-600 mb-1.5" style={myanmarFontStyle}>
                  Type: <code className="px-1.5 py-0.5 bg-gray-100 border border-gray-300 text-gray-900 font-semibold">{locationName}</code>
                </div>
                <input
                  type="text"
                  value={typedConfirm}
                  onChange={(e) => setTypedConfirm(e.target.value)}
                  disabled={deleting}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={locationName}
                  className={`w-full h-9 px-3 text-xs border outline-none ${
                    typedConfirm.length === 0
                      ? 'border-gray-300 focus:border-red-600'
                      : exactNameMatched
                        ? 'border-emerald-600 bg-emerald-50/40'
                        : 'border-red-500 bg-red-50/30'
                  }`}
                  style={myanmarFontStyle}
                  autoFocus
                />
                {typedConfirm.length > 0 && !exactNameMatched && (
                  <p className="text-[11px] text-red-600 mt-1">Name does not match exactly yet.</p>
                )}
              </div>

              {/* Guard 2: Deletion Reason */}
              <div>
                <label className="block text-[11px] font-semibold text-gray-800 uppercase tracking-wider mb-1">
                  2. Reason for Deletion (အကြောင်းရင်း) <span className="text-red-600">*</span>
                </label>
                <textarea
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={500}
                  disabled={deleting}
                  placeholder="Enter reason (e.g. Remove duplicate test upload for this ward, administrative boundary update, etc.)"
                  className="w-full p-2.5 text-xs border border-gray-300 focus:border-red-600 outline-none"
                  style={myanmarFontStyle}
                />
                <div className="text-right text-[10px] text-gray-400 mt-0.5 font-mono">{reason.length}/500</div>
              </div>

              {/* Guard 3: Officer PIN */}
              <div>
                <label className="block text-[11px] font-semibold text-gray-800 uppercase tracking-wider mb-1">
                  3. Officer Password / PIN Verification <span className="text-red-600">*</span>
                </label>
                <input
                  type="password"
                  value={pin}
                  onChange={(e) => {
                    setPin(e.target.value);
                    setPinError('');
                  }}
                  disabled={deleting}
                  autoComplete="current-password"
                  placeholder="Enter your account password / PIN"
                  className="w-full h-9 px-3 text-xs border border-gray-300 focus:border-red-600 outline-none tracking-wide"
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
                  if (step === 3) setPin('');
                  setStep((s) => Math.max(1, s - 1));
                }}
                disabled={deleting}
                className="h-9 px-3.5 bg-white border border-gray-300 text-gray-700 text-[11px] font-medium uppercase tracking-wider hover:border-gray-900 hover:text-gray-900 flex items-center gap-1.5 disabled:opacity-40"
              >
                <ChevronLeft size={13} /> Back
              </button>
            ) : (
              <button
                type="button"
                onClick={handleClose}
                disabled={deleting}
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
                onClick={() => {
                  setError('');
                  setStep(2);
                }}
                disabled={!district || !township || !locationKind || !locationName || loadingLocations}
                className="h-9 px-4 bg-gray-900 text-white text-[11px] font-medium uppercase tracking-wider hover:bg-gray-800 transition-colors flex items-center gap-1.5 disabled:opacity-40"
              >
                Check Deletion Impact <ChevronRight size={13} />
              </button>
            )}

            {step === 2 && (
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setStep(3);
                }}
                disabled={checkingImpact || !(dryRunResult?.affected_rows > 0)}
                className="h-9 px-4 bg-red-700 text-white text-[11px] font-medium uppercase tracking-wider hover:bg-red-800 transition-colors flex items-center gap-1.5 disabled:opacity-40"
              >
                Continue to Confirm <ChevronRight size={13} />
              </button>
            )}

            {step === 3 && (
              <button
                type="button"
                onClick={handleExecuteDelete}
                disabled={!canExecuteDelete}
                className="h-9 px-4 bg-red-700 text-white text-[11px] font-medium uppercase tracking-wider hover:bg-red-800 transition-colors flex items-center gap-2 disabled:opacity-40"
              >
                {deleting ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                {deleting ? 'Deleting...' : 'Permanently Delete Location'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default BulkLocationDeleteModal;
