import { Suspense, lazy, useState, useEffect } from 'react'
import { Routes, Route, Navigate } from 'react-router-dom'
import Layout from './components/layout/Layout'
import { supabase } from './lib/supabase'
import { canUploadData } from './lib/roleHelper'
import { cacheClear } from './lib/offlineCache'
import { drainQueue, queueLength } from './lib/retryQueue'
import IntroAnimation from './components/IntroAnimation'

// Route-level code splitting — each page is a separate JS chunk
const CsvUploader = lazy(() => import('./components/CsvUploader'))
const Verification = lazy(() => import('./components/Verification'))
const Reports = lazy(() => import('./components/Reports'))
const PopulationStatistics = lazy(() => import('./components/PopulationStatistics'))
const DemographicDashboard = lazy(() => import('./components/DemographicDashboard'))
const PopulationMap = lazy(() => import('./components/PopulationMap'))
const HouseholdForm = lazy(() => import('./components/HouseholdForm'))
const IDCardScanner = lazy(() => import('./components/IDCardScanner'))
const Login = lazy(() => import('./components/Login'))

const PageFallback = () => (
  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '60vh' }}>
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
      <div style={{
        width: '32px', height: '32px', border: '2px solid #E5E7EB',
        borderTop: '2px solid #1A1A1A', borderRadius: '50%',
        animation: 'spin 0.7s linear infinite',
      }} />
      <span style={{ fontSize: '11px', color: '#737373', letterSpacing: '0.08em', textTransform: 'uppercase' }}>Loading</span>
    </div>
    <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
  </div>
)

const UploadPage = ({ user }) => (
  <div className="flex flex-col gap-8 p-6 sm:p-8 xl:p-10 max-w-7xl xl:max-w-[1440px] mx-auto">
    <div>
      <h2 style={{ fontSize: '20px', margin: '0 0 8px 0', color: '#1A1A1A', fontWeight: '500', letterSpacing: '0.02em' }}>DATA UPLOAD</h2>
      <p style={{ margin: 0, color: '#737373', fontSize: '11px', fontWeight: '500', fontFamily: "'Inter', sans-serif", textTransform: 'uppercase', letterSpacing: '0.05em' }}>Bulk import household records from Excel, CSV, or JSON files.</p>
    </div>
    <CsvUploader user={user} />
  </div>
)

function App() {
  const [user, setUser] = useState(null);
  const [sessionLoading, setSessionLoading] = useState(true);
  const [introShown, setIntroShown] = useState(false);

  const handleIntroDone = () => {
    setIntroShown(true);
  };

  const handleLogout = async (expiredNotice = '') => {
    // Security: clear all PII data from localStorage, IndexedDB & SW caches on logout & revoke 2FA session
    try {
      try { await supabase.rpc('revoke_current_2fa_session'); } catch (_) { }
      localStorage.removeItem('tps_retry_queue');
      localStorage.removeItem('tps_household_form_draft');
      localStorage.removeItem('tps_backup_history_logs');
      localStorage.removeItem('tps_notifications');
      sessionStorage.clear();
      if (typeof expiredNotice === 'string' && expiredNotice) {
        try { sessionStorage.setItem('tps_session_expired_notice', expiredNotice); } catch (_) { }
      }
      await cacheClear();
      if (typeof caches !== 'undefined') {
        const cacheNames = await caches.keys();
        await Promise.all(
          cacheNames
            .filter(name => name.includes('supabase'))
            .map(name => caches.delete(name))
        );
      }
      await supabase.auth.signOut();
    } catch (_) { }
    setUser(null);
  };

  const handleLogin = (data) => {
    cacheClear().catch(() => { });
    setUser(data);
  };

  // 1. Session Restoration on Mount / Page Refresh
  useEffect(() => {
    let mounted = true;
    const restoreSession = async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (session?.user) {
          // Enforce server-verified Email OTP 2FA before restoring any session
          const { data: is2faVerified, error: otpErr } = await supabase.rpc('is_2fa_verified');
          if (otpErr || is2faVerified !== true) {
            await supabase.auth.signOut();
            return;
          }

          const { data: profile } = await supabase
            .from('profiles')
            .select('id, username, role, is_active, last_seen_at, access_level, allowed_districts, allowed_townships')
            .eq('id', session.user.id)
            .single();

          if (profile && profile.is_active !== false && mounted) {
            setUser({
              ...session.user,
              profile,
              role: profile.role,
              access_level: profile.access_level || 'central',
              allowed_districts: profile.allowed_districts || [],
              allowed_townships: profile.allowed_townships || [],
            });
          } else {
            await supabase.auth.signOut();
          }
        }
      } catch (err) {
        console.error('Session restoration error:', err);
      } finally {
        if (mounted) setSessionLoading(false);
      }
    };

    restoreSession();

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT' && mounted) {
        setUser(null);
      }
    });

    return () => {
      mounted = false;
      subscription?.unsubscribe();
    };
  }, []);

  // 2. 30-Minute Idle Timeout (Auto-Logout on inactivity)
  useEffect(() => {
    if (!user) return;

    const IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
    let idleTimer;

    const resetIdleTimer = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        console.log('User inactive for 30 minutes. Auto logging out...');
        handleLogout();
      }, IDLE_TIMEOUT_MS);
    };

    const activityEvents = ['mousemove', 'keydown', 'click', 'scroll', 'touchstart'];
    activityEvents.forEach(evt => window.addEventListener(evt, resetIdleTimer));
    resetIdleTimer(); // start timer

    return () => {
      clearTimeout(idleTimer);
      activityEvents.forEach(evt => window.removeEventListener(evt, resetIdleTimer));
    };
  }, [user]);

  // Heartbeat + 12-hour server-side 2FA expiry check every 2 minutes & on tab focus
  useEffect(() => {
    if (!user?.id) return;
    let lastCheckedAt = Date.now();
    let checking = false;

    const verifyAndPing = async (includeHeartbeat = true) => {
      if (checking || !navigator.onLine) return;
      checking = true;
      try {
        const { data: is2faVerified, error: otpErr } = await supabase.rpc('is_2fa_verified');
        lastCheckedAt = Date.now();
        if (!otpErr && is2faVerified !== true) {
          await handleLogout('သင်၏ 2FA အတည်ပြုချက် သက်တမ်း (၁၂ နာရီ) ကုန်ဆုံးသွားပါပြီ။ ကျေးဇူးပြု၍ ထပ်မံဝင်ရောက်ပါ။ (Your 12-hour 2FA session expired. Please sign in again.)');
          return;
        }
        if (includeHeartbeat) {
          await supabase.from('profiles').update({ last_seen_at: new Date().toISOString() }).eq('id', user.id);
        }
      } catch (_) {
        // Ignore transient network errors; next tick/focus will re-check
      } finally {
        checking = false;
      }
    };

    const timer = setInterval(() => verifyAndPing(true), 2 * 60 * 1000);
    const onResume = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastCheckedAt >= 30 * 1000) {
        verifyAndPing(false);
      }
    };
    window.addEventListener('focus', onResume);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [user?.id]);

  // Realtime: refresh user profile when an admin changes role/access_level
  useEffect(() => {
    if (!user?.id) return;
    const channel = supabase
      .channel(`profile-self-${user.id}`)
      .on('postgres_changes', {
        event: 'UPDATE',
        schema: 'public',
        table: 'profiles',
        filter: `id=eq.${user.id}`,
      }, (payload) => {
        const updated = payload.new;
        if (updated.is_active === false) {
          handleLogout();
          return;
        }
        setUser(prev => ({
          ...prev,
          role: updated.role ?? prev.role,
          access_level: updated.access_level ?? prev.access_level,
          allowed_districts: updated.allowed_districts ?? prev.allowed_districts,
          allowed_townships: updated.allowed_townships ?? prev.allowed_townships,
          is_active: updated.is_active ?? prev.is_active,
        }));
      })
      .subscribe();
    return () => supabase.removeChannel(channel);
  }, [user?.id]);

  // Drain offline write queue only after authentication + 2FA session verification
  useEffect(() => {
    if (!user?.id) return;

    const syncPendingQueue = async () => {
      if (!navigator.onLine || queueLength() === 0) return;
      await drainQueue();
    };

    if (navigator.onLine) {
      syncPendingQueue();
    }

    const handleOnline = () => {
      syncPendingQueue();
    };

    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [user?.id]);

  if (sessionLoading) {
    return <PageFallback />;
  }

  // Gate: Username + PIN + Email OTP login
  if (!user) {
    return (
      <>
        {!introShown && <IntroAnimation onDone={handleIntroDone} />}
        <Suspense fallback={<PageFallback />}>
          <Routes>
            <Route path="/login" element={<Login onLogin={handleLogin} />} />
            <Route path="*" element={<Navigate to="/login" replace />} />
          </Routes>
        </Suspense>
      </>
    );
  }

  return (
    <Routes>
      <Route path="/" element={<Layout user={user} onLogout={handleLogout} />}>
        <Route index element={<Navigate to="/verification" replace />} />
        <Route path="verification" element={<Suspense fallback={<PageFallback />}><Verification user={user} /></Suspense>} />
        <Route path="upload" element={
          canUploadData(user)
            ? <Suspense fallback={<PageFallback />}><UploadPage user={user} /></Suspense>
            : <Navigate to="/verification" replace />
        } />
        <Route path="scanner" element={<Suspense fallback={<PageFallback />}><IDCardScanner user={user} /></Suspense>} />
        <Route path="central-database" element={
          (user?.access_level === 'viewer' || user?.access_level === 'sub_township')
            ? <Navigate to="/verification" replace />
            : <Suspense fallback={<PageFallback />}><Reports user={user} /></Suspense>
        } />
        <Route path="statistics" element={<Suspense fallback={<PageFallback />}><PopulationStatistics user={user} /></Suspense>} />
        <Route path="demographics" element={<Suspense fallback={<PageFallback />}><DemographicDashboard user={user} /></Suspense>} />
        <Route path="map" element={<Suspense fallback={<PageFallback />}><PopulationMap user={user} /></Suspense>} />
        <Route path="registration" element={
          (user?.access_level === 'viewer' || user?.access_level === 'sub_township')
            ? <Navigate to="/verification" replace />
            : <Suspense fallback={<PageFallback />}><HouseholdForm user={user} /></Suspense>
        } />
        <Route path="*" element={<Navigate to="/verification" replace />} />
      </Route>
      <Route path="/login" element={<Navigate to="/verification" replace />} />
    </Routes>
  );
}

export default App
