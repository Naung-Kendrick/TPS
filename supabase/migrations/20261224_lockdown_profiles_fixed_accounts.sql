-- ═══════════════════════════════════════════════════════════════════════════
-- TPS — Fixed-Account Profile Lockdown Migration
--
-- Security posture (follows AGENTS.md strictly):
--   1. All user provisioning, role/scope assignment, deactivation, and
--      password resets are performed exclusively in the Supabase Dashboard /
--      SQL Editor (service_role / postgres). No authenticated client — not
--      even a Super Admin (`system`/`master`) — may modify privileged columns
--      on `public.profiles` via PostgREST.
--   2. Drops `profiles_admin_update_all` (and any legacy admin update policy).
--   3. Preserves `profiles_update_own_safe` with `public.is_2fa_verified()`,
--      `is_active IS NOT FALSE`, and `public.self_profile_unchanged(...)` so
--      the 2-minute `last_seen_at` heartbeat continues working.
--   4. Defense-in-depth column-level privilege restriction: `authenticated`
--      receives `SELECT` and `UPDATE (last_seen_at)` ONLY on `public.profiles`
--      (zero `INSERT`, zero `DELETE`, zero `UPDATE` on privileged columns).
--   5. Restricts `SELECT` on `public.profiles` to `auth.uid() = id` so no
--      browser session can enumerate other officers' OTP emails or scopes.
--   6. Re-asserts pinned `SET search_path = 'public'` and explicit
--      `REVOKE ALL ... FROM PUBLIC, anon` on touched helper functions.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── 1. Ensure RLS is enabled on public.profiles ─────────────────────────────
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- ── 2. Re-assert self_profile_unchanged() with pinned search_path & grants ──
CREATE OR REPLACE FUNCTION public.self_profile_unchanged(
  p_id         UUID,
  p_role       TEXT,
  p_level      TEXT,
  p_active     BOOLEAN,
  p_districts  TEXT[],
  p_townships  TEXT[],
  p_username   TEXT,
  p_email      TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = 'public'
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = p_id
      AND p.role IS NOT DISTINCT FROM p_role
      AND p.access_level IS NOT DISTINCT FROM p_level
      AND p.is_active IS NOT DISTINCT FROM p_active
      AND p.allowed_districts IS NOT DISTINCT FROM p_districts
      AND p.allowed_townships IS NOT DISTINCT FROM p_townships
      AND p.username IS NOT DISTINCT FROM p_username
      AND p.email IS NOT DISTINCT FROM p_email
  );
$$;

REVOKE ALL ON FUNCTION public.self_profile_unchanged(UUID, TEXT, TEXT, BOOLEAN, TEXT[], TEXT[], TEXT, TEXT)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.self_profile_unchanged(UUID, TEXT, TEXT, BOOLEAN, TEXT[], TEXT[], TEXT, TEXT)
  TO authenticated, service_role;

-- ── 3. Re-assert current_user_household_scope() with strict 2FA/active/scope ─
CREATE OR REPLACE FUNCTION public.current_user_household_scope()
RETURNS TABLE(
  access_level      text,
  allowed_districts text[],
  allowed_townships text[],
  can_write         boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = 'public'
AS $$
DECLARE
  prof RECORD;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_2fa_verified() THEN
    RETURN;
  END IF;

  SELECT p.role, p.access_level, p.is_active, p.allowed_districts, p.allowed_townships
  INTO prof
  FROM public.profiles p
  WHERE p.id = auth.uid();

  IF NOT FOUND OR prof.is_active IS FALSE THEN
    RETURN;
  END IF;

  IF prof.role NOT IN ('system', 'master', 'regional', 'admin', 'ops', 'field') THEN
    RETURN;
  END IF;

  IF prof.access_level NOT IN ('central', 'district', 'viewer', 'township', 'sub_township') THEN
    RETURN;
  END IF;

  RETURN QUERY SELECT
    prof.access_level::text,
    COALESCE(prof.allowed_districts, '{}'::text[]),
    COALESCE(prof.allowed_townships, '{}'::text[]),
    (prof.access_level NOT IN ('viewer', 'sub_township'))::boolean;
END;
$$;

REVOKE ALL ON FUNCTION public.current_user_household_scope() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_user_household_scope() TO authenticated;

-- ── 4. Drop Admin Update Policies & Lock Down public.profiles RLS ───────────
DROP POLICY IF EXISTS profiles_admin_update_all ON public.profiles;
DROP POLICY IF EXISTS profiles_admin_update_is_active ON public.profiles;
DROP POLICY IF EXISTS profiles_select_authenticated ON public.profiles;
DROP POLICY IF EXISTS profiles_select_own_or_admin ON public.profiles;
DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
DROP POLICY IF EXISTS profiles_update_own_last_seen ON public.profiles;
DROP POLICY IF EXISTS profiles_update_own_safe ON public.profiles;

-- Each officer can read ONLY their own profile (required during Step 1/2 login
-- and session restoration). Other accounts' OTP emails and scopes are hidden.
CREATE POLICY profiles_select_own
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

-- Officers can update ONLY their own non-privileged `last_seen_at` heartbeat
-- once active and 2FA-verified. All privileged fields remain immutable to clients.
CREATE POLICY profiles_update_own_safe
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (
    auth.uid() = id
    AND public.is_2fa_verified()
    AND is_active IS NOT FALSE
  )
  WITH CHECK (
    auth.uid() = id
    AND public.is_2fa_verified()
    AND is_active IS NOT FALSE
    AND public.self_profile_unchanged(
      id, role, access_level, is_active, allowed_districts, allowed_townships, username, email
    )
  );

-- ── 5. Defense-in-Depth Column-Level Privileges on public.profiles ──────────
REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.profiles TO authenticated;
GRANT UPDATE (last_seen_at) ON TABLE public.profiles TO authenticated;
GRANT ALL ON TABLE public.profiles TO service_role;
