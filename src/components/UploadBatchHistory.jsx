import React, { useState, useEffect, useCallback } from 'react';
import {
  History,
  ChevronDown,
  ChevronUp,
  Loader2,
  RotateCcw,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  X,
} from 'lucide-react';
import { supabase, verifyOfficerPassword } from '../lib/supabase';
import { invalidateHouseholdReadCaches } from '../lib/offlineCache';
import { canUserBulkEdit } from './BulkColumnEditModal';

const myanmarFontStyle = {
  fontFamily: "Inter, 'Pyidaungsu', sans-serif",
};

const formatTimestamp = (iso) => {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('en-GB', {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
};

const UploadBatchHistory = ({ user, refreshTick = 0, onRollbackSuccess }) => {
  const canRollback = canUserBulkEdit(user);

  const [expanded, setExpanded] = useState(false);
  const [batches, setBatches] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState(null);

  // Rollback modal state
  const [selectedBatch, setSelectedBatch] = useState(null);
  const [dryRun, setDryRun] = useState(null);
  const [checkingDryRun, setCheckingDryRun] = useState(false);
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState('');
  const [modalError, setModalError] = useState('');
  const [rollingBack, setRollingBack] = useState(false);

  const fetchBatches = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const { data, error } = await supabase
        .from('upload_batches')
        .select('id, file_name, district, township, row_count, uploaded_by_name, status, rolled_back_at, created_at')
        .order('created_at', { ascending: false })
        .limit(30);
      if (error) throw error;
      setBatches(data || []);
    } catch (err) {
      setLoadError(err?.message || 'Could not load upload history.');
      setBatches([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!expanded && refreshTick === 0) return;
    if (expanded) {
      fetchBatches();
    }
  }, [expanded, refreshTick, fetchBatches]);

  const closeRollbackModal = useCallback(() => {
    if (rollingBack) return;
    setSelectedBatch(null);
    setDryRun(null);
    setReason('');
    setPin('');
    setPinError('');
    setModalError('');
  }, [rollingBack]);

  useEffect(() => {
    if (!selectedBatch) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !rollingBack) closeRollbackModal();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedBatch, rollingBack, closeRollbackModal]);

  const openRollbackModal = async (batch) => {
    if (!canRollback || batch.status !== 'active') return;
    setSelectedBatch(batch);
    setDryRun(null);
    setReason('');
    setPin('');
    setPinError('');
    setModalError('');
    setCheckingDryRun(true);
    try {
      const { data, error } = await supabase.rpc('rollback_upload_batch', {
        p_batch_id: batch.id,
        p_reason: '',
        p_dry_run: true,
      });
      if (error) throw error;
      setDryRun(data);
    } catch (err) {
      setModalError(err?.message || 'Could not preview batch rollback impact.');
    } finally {
      setCheckingDryRun(false);
    }
  };

  const handleConfirmRollback = async () => {
    if (!selectedBatch || !canRollback) return;
    const cleanReason = reason.trim();
    if (!cleanReason) {
      setModalError('A non-empty reason is required to roll back an upload batch.');
      return;
    }
    if (cleanReason.length > 500) {
      setModalError('Reason must be 500 characters or fewer.');
      return;
    }
    if (!pin.trim()) {
      setPinError('Enter your account password / PIN to confirm.');
      return;
    }

    setRollingBack(true);
    setModalError('');
    setPinError('');

    try {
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
        setRollingBack(false);
        return;
      }

      const { error: authErr } = await verifyOfficerPassword(userEmail, pin.trim());
      if (authErr) {
        setPin('');
        setPinError(authErr.message || 'လျှို့ဝှက်နံပါတ် မှားယွင်းနေပါသည်။ (Incorrect PIN / password).');
        setRollingBack(false);
        return;
      }

      const { data, error: rpcErr } = await supabase.rpc('rollback_upload_batch', {
        p_batch_id: selectedBatch.id,
        p_reason: cleanReason,
        p_dry_run: false,
      });
      if (rpcErr) throw rpcErr;

      setPin('');
      await invalidateHouseholdReadCaches();

      const removedRows = Number(data?.affected_rows ?? 0).toLocaleString();
      const removedHhs = Number(data?.affected_households ?? 0).toLocaleString();
      setNotice(`Rolled back "${selectedBatch.file_name}": removed ${removedRows} record(s) across ${removedHhs} household(s).`);
      setSelectedBatch(null);
      setDryRun(null);
      setReason('');
      await fetchBatches();
      onRollbackSuccess?.();
    } catch (err) {
      setPin('');
      setModalError(err?.message || 'Batch rollback failed.');
    } finally {
      setRollingBack(false);
    }
  };

  return (
    <div className="bg-white border border-gray-200 mt-4">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full px-6 xl:px-8 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-gray-50 transition-colors"
      >
        <div className="flex items-center gap-2 text-xs font-semibold text-gray-900 uppercase tracking-wider">
          <History size={14} className="text-gray-700" />
          Recent Uploads / Rollback
          {batches.length > 0 && (
            <span className="ml-1 px-1.5 py-0.5 text-[10px] font-mono bg-gray-100 border border-gray-200 text-gray-700">
              {batches.length}
            </span>
          )}
        </div>
        {expanded ? <ChevronUp size={15} className="text-gray-500" /> : <ChevronDown size={15} className="text-gray-500" />}
      </button>

      {expanded && (
        <div className="border-t border-gray-200 p-4 sm:p-6 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] text-gray-500">
              Scoped upload batches stored in your accessible area (latest 30).
            </p>
            <button
              type="button"
              onClick={fetchBatches}
              disabled={loading}
              className="h-7 px-2.5 border border-gray-300 bg-white text-[10px] uppercase tracking-wider font-semibold text-gray-700 hover:border-gray-900 inline-flex items-center gap-1 disabled:opacity-50"
            >
              <RefreshCw size={11} className={loading ? 'animate-spin' : ''} />
              Refresh
            </button>
          </div>

          {notice && (
            <div className="flex items-center justify-between gap-2 px-3 py-2.5 border border-emerald-300 bg-emerald-50 text-emerald-950 text-xs" style={myanmarFontStyle}>
              <div className="flex items-center gap-2">
                <CheckCircle2 size={14} className="text-emerald-700 shrink-0" />
                <span>{notice}</span>
              </div>
              <button type="button" onClick={() => setNotice(null)} className="text-emerald-700 hover:text-emerald-950">
                <X size={13} />
              </button>
            </div>
          )}

          {loadError && (
            <div className="flex items-start gap-2 px-3 py-2.5 border border-amber-300 bg-amber-50 text-amber-950 text-xs">
              <AlertTriangle size={14} className="shrink-0 mt-0.5 text-amber-700" />
              <span>{loadError}</span>
            </div>
          )}

          <div className="border border-gray-200 overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-gray-50 border-b border-gray-200">
                <tr>
                  <th className="px-3.5 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500">File Name</th>
                  <th className="px-3 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500">Township</th>
                  <th className="px-3 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500 text-right">Rows</th>
                  <th className="px-3 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500">Uploaded By</th>
                  <th className="px-3 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500">Timestamp</th>
                  <th className="px-3 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500">Status</th>
                  {canRollback && (
                    <th className="px-3.5 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-gray-500 text-right">Action</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-xs">
                {loading && batches.length === 0 ? (
                  <tr>
                    <td colSpan={canRollback ? 7 : 6} className="px-4 py-8 text-center text-gray-500">
                      <span className="inline-flex items-center gap-2">
                        <Loader2 size={14} className="animate-spin" /> Loading upload batches...
                      </span>
                    </td>
                  </tr>
                ) : batches.length === 0 ? (
                  <tr>
                    <td colSpan={canRollback ? 7 : 6} className="px-4 py-8 text-center text-gray-500">
                      No upload batches recorded yet.
                    </td>
                  </tr>
                ) : (
                  batches.map((b) => {
                    const isActive = b.status === 'active';
                    return (
                      <tr key={b.id} className="hover:bg-gray-50">
                        <td className="px-3.5 py-2.5 font-medium text-gray-900 max-w-[220px] truncate" title={b.file_name} style={myanmarFontStyle}>
                          {b.file_name}
                        </td>
                        <td className="px-3 py-2.5 text-gray-700" style={myanmarFontStyle}>
                          <div>{b.township || (b.district ? 'Multiple Townships' : 'Multiple Areas')}</div>
                          {b.district && <div className="text-[10px] text-gray-400">{b.district}</div>}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums text-gray-900">
                          {Number(b.row_count || 0).toLocaleString()}
                        </td>
                        <td className="px-3 py-2.5 text-gray-700">{b.uploaded_by_name || '—'}</td>
                        <td className="px-3 py-2.5 text-gray-600 font-mono text-[11px] whitespace-nowrap">
                          {formatTimestamp(b.created_at)}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`inline-block px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider border ${
                              isActive
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : 'bg-gray-100 text-gray-600 border-gray-300'
                            }`}
                          >
                            {isActive ? 'Active' : 'Rolled Back'}
                          </span>
                        </td>
                        {canRollback && (
                          <td className="px-3.5 py-2.5 text-right">
                            {isActive ? (
                              <button
                                type="button"
                                onClick={() => openRollbackModal(b)}
                                className="h-7 px-2.5 bg-white border border-red-600 text-red-700 text-[10px] font-semibold uppercase tracking-wider hover:bg-red-700 hover:text-white transition-colors inline-flex items-center gap-1 whitespace-nowrap"
                              >
                                <RotateCcw size={10} /> Rollback Upload
                              </button>
                            ) : (
                              <span className="text-[10px] text-gray-400 uppercase">—</span>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ROLLBACK CONFIRMATION MODAL */}
      {selectedBatch && (
        <div
          className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeRollbackModal();
          }}
        >
          <div className="bg-white border border-red-700 w-full max-w-md shadow-2xl">
            <div className="px-5 py-3.5 border-b border-red-200 bg-red-50/70 flex items-center justify-between">
              <div className="flex items-center gap-2 text-red-800 text-xs font-bold uppercase tracking-wider">
                <RotateCcw size={14} /> Rollback Upload Batch
              </div>
              <button type="button" onClick={closeRollbackModal} disabled={rollingBack} className="text-red-800 hover:bg-red-100 p-1">
                <X size={15} />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {modalError && (
                <div className="flex items-start gap-2 p-2.5 border border-red-300 bg-red-50 text-red-900 text-xs">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                  <span>{modalError}</span>
                </div>
              )}

              <div className="p-3 border border-gray-200 bg-gray-50 text-xs space-y-1" style={myanmarFontStyle}>
                <div className="font-semibold text-gray-900 break-all">{selectedBatch.file_name}</div>
                <div className="text-gray-600">
                  {selectedBatch.township || selectedBatch.district || 'Multiple Areas'} · Uploaded {formatTimestamp(selectedBatch.created_at)}
                </div>
              </div>

              {checkingDryRun ? (
                <div className="p-4 border border-gray-200 text-xs text-gray-600 flex items-center justify-center gap-2">
                  <Loader2 size={14} className="animate-spin text-red-700" /> Checking rows to remove...
                </div>
              ) : dryRun ? (
                <div className="p-3.5 border border-red-300 bg-red-50 text-red-950 text-xs" style={myanmarFontStyle}>
                  <div className="font-bold uppercase tracking-wider text-[10px] text-red-800 mb-1">Dry-Run Impact</div>
                  <div>
                    Rolling back will permanently remove{' '}
                    <strong className="font-mono">{Number(dryRun.affected_rows || 0).toLocaleString()}</strong> record
                    {Number(dryRun.affected_rows || 0) !== 1 ? 's' : ''} across{' '}
                    <strong className="font-mono">{Number(dryRun.affected_households || 0).toLocaleString()}</strong> household
                    {Number(dryRun.affected_households || 0) !== 1 ? 's' : ''}.
                  </div>
                </div>
              ) : null}

              <div>
                <label className="block text-[10px] font-semibold text-gray-700 uppercase tracking-wider mb-1">
                  Reason for Rollback <span className="text-red-600">*</span>
                </label>
                <textarea
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={500}
                  disabled={rollingBack}
                  placeholder="Enter reason (e.g. Uploaded wrong file, duplicate batch, etc.)"
                  className="w-full p-2 text-xs border border-gray-300 focus:border-red-600 outline-none"
                  style={myanmarFontStyle}
                  autoFocus
                />
              </div>

              <div>
                <label className="block text-[10px] font-semibold text-gray-700 uppercase tracking-wider mb-1">
                  Officer Password / PIN Verification <span className="text-red-600">*</span>
                </label>
                <input
                  type="password"
                  value={pin}
                  onChange={(e) => {
                    setPin(e.target.value);
                    setPinError('');
                  }}
                  disabled={rollingBack}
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

            <div className="px-5 py-3 border-t border-gray-200 bg-gray-50 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeRollbackModal}
                disabled={rollingBack}
                className="h-8 px-3.5 bg-white border border-gray-300 text-gray-700 text-[11px] font-medium uppercase tracking-wider hover:border-gray-900 disabled:opacity-40"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmRollback}
                disabled={rollingBack || checkingDryRun || !dryRun || !reason.trim() || !pin.trim()}
                className="h-8 px-4 bg-red-700 text-white text-[11px] font-semibold uppercase tracking-wider hover:bg-red-800 inline-flex items-center gap-1.5 disabled:opacity-40"
              >
                {rollingBack ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
                {rollingBack ? 'Rolling Back...' : 'Confirm Rollback'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default UploadBatchHistory;
