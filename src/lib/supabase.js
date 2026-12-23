import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Missing Supabase environment variables. Check your .env file or Vercel settings.')
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey)

const PIN_MAX_ATTEMPTS = 5
const PIN_LOCKOUT_MS = 5 * 60 * 1000 // 5 minutes
const PIN_RATE_STORAGE_KEY = 'tps_pin_rate_limit_v1'
const _memPinRateState = new Map()

function readPinRateEntry(key) {
  const mem = _memPinRateState.get(key) || { attempts: 0, lockoutUntil: 0 }
  try {
    const raw = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(PIN_RATE_STORAGE_KEY) : null
    if (raw) {
      const parsed = JSON.parse(raw)
      const stored = parsed?.[key]
      if (stored) {
        return {
          attempts: Math.max(mem.attempts, Number(stored.attempts) || 0),
          lockoutUntil: Math.max(mem.lockoutUntil, Number(stored.lockoutUntil) || 0),
        }
      }
    }
  } catch (_) { }
  return mem
}

function writePinRateEntry(key, entry) {
  _memPinRateState.set(key, entry)
  try {
    if (typeof sessionStorage === 'undefined') return
    const raw = sessionStorage.getItem(PIN_RATE_STORAGE_KEY)
    const all = raw ? JSON.parse(raw) : {}
    all[key] = entry
    sessionStorage.setItem(PIN_RATE_STORAGE_KEY, JSON.stringify(all))
  } catch (_) { }
}

/**
 * Verifies an officer's password/PIN in an isolated, non-persisted Supabase
 * client so the active 2FA-verified session in localStorage is never overwritten.
 * Includes progressive client-side rate-limiting (5 attempts → 5-minute lockout)
 * shared across all PIN-gated modals in the session.
 */
export async function verifyOfficerPassword(email, password) {
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : ''
  if (!normalizedEmail || !password) {
    return { error: new Error('Missing credentials.') }
  }

  const now = Date.now()
  const state = readPinRateEntry(normalizedEmail)
  if (now < state.lockoutUntil) {
    const remainingMin = Math.max(1, Math.ceil((state.lockoutUntil - now) / 60000))
    const err = new Error(
      `လျှို့ဝှက်နံပါတ် မှားယွင်းမှု များပြားနေသောကြောင့် ${remainingMin} မိနစ် ခေတ္တပိတ်ထားပါသည်။ (Too many failed PIN attempts. Locked for ${remainingMin}m).`
    )
    err.isRateLimited = true
    return { error: err }
  }

  const ephemeralClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  })
  const { error } = await ephemeralClient.auth.signInWithPassword({ email: normalizedEmail, password })
  if (!error) {
    writePinRateEntry(normalizedEmail, { attempts: 0, lockoutUntil: 0 })
    await ephemeralClient.auth.signOut().catch(() => {})
    return { error: null }
  }

  const nextAttempts = (state.lockoutUntil && now >= state.lockoutUntil ? 0 : state.attempts) + 1
  if (nextAttempts >= PIN_MAX_ATTEMPTS) {
    writePinRateEntry(normalizedEmail, { attempts: nextAttempts, lockoutUntil: now + PIN_LOCKOUT_MS })
    const lockedErr = new Error(
      'လျှို့ဝှက်နံပါတ် ၅ ကြိမ် မှားယွင်းသောကြောင့် ၅ မိနစ် ခေတ္တပိတ်ထားပါသည်။ (Too many failed PIN attempts. Locked for 5 minutes).'
    )
    lockedErr.isRateLimited = true
    return { error: lockedErr }
  }

  writePinRateEntry(normalizedEmail, { attempts: nextAttempts, lockoutUntil: 0 })
  const remaining = PIN_MAX_ATTEMPTS - nextAttempts
  const attemptErr = new Error(
    `လျှို့ဝှက်နံပါတ် မှားယွင်းနေပါသည်။ ကျန်ရှိသော အကြိမ်: ${remaining} ကြိမ် (Incorrect PIN — ${remaining} attempt${remaining === 1 ? '' : 's'} remaining).`
  )
  attemptErr.remainingAttempts = remaining
  return { error: attemptErr }
}

/**
 * Fetches all rows across PostgREST `.range()` pages so queries never truncate
 * at PostgREST's 1,000-row default cap. `buildQuery` must return a fresh
 * ordered query (including a unique tie-breaker such as `.order('id')`).
 */
export async function fetchAllRows(buildQuery, pageSize = 1000) {
  const rows = []
  let from = 0
  while (true) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1)
    if (error) throw error
    if (!data || data.length === 0) break
    rows.push(...data)
    if (data.length < pageSize) break
    from += pageSize
  }
  return rows
}
