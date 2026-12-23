-- ═══════════════════════════════════════════════════════════════════════════
-- TPS — Safe Bulk Maintenance & Upload Batch Rollback Migration
--
-- Security design (follows AGENTS.md strictly):
--   1. Audit integrity:
--      - `public.log_household_mutation()` keeps per-row `DB_UPDATE_MEMBER` /
--        `DB_DELETE_MEMBER` logging for all normal single-row mutations, and
--        skips per-row inserts ONLY when `app.bulk_operation = 'true'` is set
--        transaction-locally by a bulk RPC (reset immediately after DML and in
--        EXCEPTION handlers). Each bulk RPC writes ONE summary record to
--        `public.audit_logs`.
--      - Note: PostgREST does not expose `pg_catalog.set_config` to clients.
--        Privileged SQL sessions must never leave `app.bulk_operation = 'true'`
--        outside a bulk transaction.
--   2. Upload batch tracking (`public.upload_batches`):
--      - RLS enabled with InitPlan `current_user_household_scope()` policies
--        matching `public.households` (`COALESCE(..., '{}'::text[])`).
--      - No `DELETE` grant on `upload_batches`; history is retained and
--        transitions `'active' -> 'rolled_back'` are restricted exclusively to
--        `public.rollback_upload_batch(...)` (`WITH CHECK (status = 'active')`
--        plus `prevent_upload_batch_tampering()` trigger defense-in-depth).
--   3. Least-privilege RPCs (all `SET search_path = 'public'`,
--      `SET statement_timeout = '30s'`, `REVOKE ALL ... FROM PUBLIC, anon`,
--      `GRANT EXECUTE ... TO authenticated`):
--      - `bulk_preview_column_values` — `SECURITY INVOKER` (RLS + explicit
--        2FA/active/role/write-scope checks).
--      - `bulk_replace_column_value`  — `SECURITY INVOKER` (strict column
--        whitelist, zero dynamic SQL, exact token replacement on
--        `ward_village_group` + `address` + `ward_village_group_type` recompute,
--        dry-run by default, PII-minimized sample preview).
--      - `bulk_delete_by_location`    — `SECURITY INVOKER` (roles limited to
--        `system`, `master`, `admin`, `regional`; non-empty township & location
--        required; dry-run by default).
--      - `rollback_upload_batch`      — `SECURITY DEFINER` specifically so
--        multi-area batches cannot be partially deleted under RLS; locks batch
--        `FOR UPDATE` and verifies ZERO household rows in the batch fall
--        outside the caller's write scope before deleting anything.
--   4. Composite household key invariant:
--      - All household counts use
--        `COUNT(DISTINCT (h.district, h.township, h.ward_village_group, h.household_no))`
--        so villages sharing names across groups/townships are never collapsed.
-- ═══════════════════════════════════════════════════════════════════════════


-- ── 1. Bulk Audit Support on public.log_household_mutation() ────────────────

CREATE OR REPLACE FUNCTION public.log_household_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public'
AS $$
BEGIN
  IF current_setting('app.bulk_operation', true) = 'true' THEN
    IF TG_OP = 'UPDATE' THEN
      RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NULL;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    INSERT INTO public.audit_logs (user_id, action, table_name, details)
    VALUES (
      auth.uid(),
      'DB_UPDATE_MEMBER',
      'households',
      jsonb_build_object(
        'record_id', NEW.id,
        'household_no', NEW.household_no,
        'member_name', NEW.name,
        'old_district', OLD.district,
        'new_district', NEW.district,
        'old_township', OLD.township,
        'new_township', NEW.township,
        'timestamp', now()
      )
    );
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO public.audit_logs (user_id, action, table_name, details)
    VALUES (
      auth.uid(),
      'DB_DELETE_MEMBER',
      'households',
      jsonb_build_object(
        'record_id', OLD.id,
        'household_no', OLD.household_no,
        'member_name', OLD.name,
        'district', OLD.district,
        'township', OLD.township,
        'timestamp', now()
      )
    );
    RETURN OLD;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.log_household_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_audit_households_mutation ON public.households;
CREATE TRIGGER trg_audit_households_mutation
  AFTER UPDATE OR DELETE ON public.households
  FOR EACH ROW
  EXECUTE FUNCTION public.log_household_mutation();


-- ── 2. Upload Batch Tracking Table & Households FK ──────────────────────────

CREATE TABLE IF NOT EXISTS public.upload_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_name text NOT NULL CHECK (btrim(file_name) <> '' AND char_length(file_name) <= 255),
  district text,
  township text,
  row_count int NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  uploaded_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  uploaded_by_name text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'rolled_back')),
  rolled_back_at timestamptz,
  rolled_back_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT upload_batches_rollback_consistency CHECK (
    (status = 'active' AND rolled_back_at IS NULL AND rolled_back_by IS NULL)
    OR (status = 'rolled_back' AND rolled_back_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_upload_batches_created_at
  ON public.upload_batches (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_upload_batches_status
  ON public.upload_batches (status);

CREATE INDEX IF NOT EXISTS idx_upload_batches_scope
  ON public.upload_batches (district, township);

ALTER TABLE public.households
  ADD COLUMN IF NOT EXISTS upload_batch_id uuid REFERENCES public.upload_batches(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_households_upload_batch_id
  ON public.households (upload_batch_id);

-- Defense-in-depth trigger preventing batch metadata tampering & un-rollback
CREATE OR REPLACE FUNCTION public.prevent_upload_batch_tampering()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = 'public'
AS $$
BEGIN
  IF OLD.status = 'rolled_back' THEN
    RAISE EXCEPTION 'Rolled back upload batches are immutable' USING ERRCODE = '42501';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.file_name IS DISTINCT FROM OLD.file_name
     OR NEW.district IS DISTINCT FROM OLD.district
     OR NEW.township IS DISTINCT FROM OLD.township
     OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Immutable upload batch metadata cannot be modified' USING ERRCODE = '42501';
  END IF;

  IF NEW.status = 'rolled_back' AND current_setting('app.bulk_operation', true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Upload batches may only be rolled back via rollback_upload_batch()' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_upload_batch_tampering() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_prevent_upload_batch_tampering ON public.upload_batches;
CREATE TRIGGER trg_prevent_upload_batch_tampering
  BEFORE UPDATE ON public.upload_batches
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_upload_batch_tampering();

-- Privileges & RLS on public.upload_batches
ALTER TABLE public.upload_batches ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.upload_batches FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.upload_batches TO authenticated;

DROP POLICY IF EXISTS "upload_batches_select_scoped" ON public.upload_batches;
CREATE POLICY "upload_batches_select_scoped"
  ON public.upload_batches
  FOR SELECT
  TO authenticated
  USING (
    (SELECT s.access_level FROM public.current_user_household_scope() s) = 'central'
    OR (
      (SELECT s.access_level FROM public.current_user_household_scope() s) IN ('district', 'viewer')
      AND COALESCE(district, '') <> ''
      AND district = ANY(COALESCE((SELECT s.allowed_districts FROM public.current_user_household_scope() s), '{}'::text[]))
    )
    OR (
      (SELECT s.access_level FROM public.current_user_household_scope() s) IN ('township', 'sub_township')
      AND COALESCE(township, '') <> ''
      AND township = ANY(COALESCE((SELECT s.allowed_townships FROM public.current_user_household_scope() s), '{}'::text[]))
    )
  );

DROP POLICY IF EXISTS "upload_batches_insert_scoped" ON public.upload_batches;
CREATE POLICY "upload_batches_insert_scoped"
  ON public.upload_batches
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (SELECT s.can_write FROM public.current_user_household_scope() s) IS TRUE
    AND uploaded_by = auth.uid()
    AND status = 'active'
    AND rolled_back_at IS NULL
    AND rolled_back_by IS NULL
    AND (
      (SELECT s.access_level FROM public.current_user_household_scope() s) = 'central'
      OR (
        (SELECT s.access_level FROM public.current_user_household_scope() s) = 'district'
        AND COALESCE(district, '') <> ''
        AND district = ANY(COALESCE((SELECT s.allowed_districts FROM public.current_user_household_scope() s), '{}'::text[]))
      )
      OR (
        (SELECT s.access_level FROM public.current_user_household_scope() s) = 'township'
        AND COALESCE(township, '') <> ''
        AND township = ANY(COALESCE((SELECT s.allowed_townships FROM public.current_user_household_scope() s), '{}'::text[]))
      )
    )
  );

-- Direct client UPDATEs can only adjust mutable fields (e.g., row_count) on
-- active batches in scope; rollback status transitions go through
-- `public.rollback_upload_batch(...)`.
DROP POLICY IF EXISTS "upload_batches_update_scoped" ON public.upload_batches;
CREATE POLICY "upload_batches_update_scoped"
  ON public.upload_batches
  FOR UPDATE
  TO authenticated
  USING (
    (SELECT s.can_write FROM public.current_user_household_scope() s) IS TRUE
    AND status = 'active'
    AND (
      (SELECT s.access_level FROM public.current_user_household_scope() s) = 'central'
      OR (
        (SELECT s.access_level FROM public.current_user_household_scope() s) = 'district'
        AND COALESCE(district, '') <> ''
        AND district = ANY(COALESCE((SELECT s.allowed_districts FROM public.current_user_household_scope() s), '{}'::text[]))
      )
      OR (
        (SELECT s.access_level FROM public.current_user_household_scope() s) = 'township'
        AND COALESCE(township, '') <> ''
        AND township = ANY(COALESCE((SELECT s.allowed_townships FROM public.current_user_household_scope() s), '{}'::text[]))
      )
    )
  )
  WITH CHECK (
    (SELECT s.can_write FROM public.current_user_household_scope() s) IS TRUE
    AND status = 'active'
    AND (
      (SELECT s.access_level FROM public.current_user_household_scope() s) = 'central'
      OR (
        (SELECT s.access_level FROM public.current_user_household_scope() s) = 'district'
        AND COALESCE(district, '') <> ''
        AND district = ANY(COALESCE((SELECT s.allowed_districts FROM public.current_user_household_scope() s), '{}'::text[]))
      )
      OR (
        (SELECT s.access_level FROM public.current_user_household_scope() s) = 'township'
        AND COALESCE(township, '') <> ''
        AND township = ANY(COALESCE((SELECT s.allowed_townships FROM public.current_user_household_scope() s), '{}'::text[]))
      )
    )
  );


-- ── 3a. RPC: public.bulk_preview_column_values ──────────────────────────────

CREATE OR REPLACE FUNCTION public.bulk_preview_column_values(
  p_district        text,
  p_township        text,
  p_column          text,
  p_location_filter text DEFAULT NULL
)
RETURNS TABLE(
  value           text,
  kind            text,
  member_count    bigint,
  household_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = 'public'
SET statement_timeout = '30s'
AS $$
DECLARE
  v_col      text;
  v_district text;
  v_township text;
  v_loc      text;
  v_scope    RECORD;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_2fa_verified() OR NOT public.is_user_active() THEN
    RAISE EXCEPTION 'Unauthorized: active 2FA session required' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(public.get_my_role(), '') NOT IN ('system', 'master', 'admin', 'regional', 'ops') THEN
    RAISE EXCEPTION 'Forbidden: insufficient role for bulk maintenance' USING ERRCODE = '42501';
  END IF;

  SELECT s.access_level, s.can_write
  INTO v_scope
  FROM public.current_user_household_scope() s;

  IF NOT FOUND OR v_scope.can_write IS NOT TRUE THEN
    RAISE EXCEPTION 'Forbidden: write access scope required for bulk maintenance' USING ERRCODE = '42501';
  END IF;

  v_col      := lower(btrim(COALESCE(p_column, '')));
  v_district := NULLIF(btrim(COALESCE(p_district, '')), '');
  v_township := NULLIF(btrim(COALESCE(p_township, '')), '');
  v_loc      := NULLIF(btrim(COALESCE(p_location_filter, '')), '');

  IF v_col NOT IN ('ward_village_group', 'nationality', 'religious', 'occupation', 'resident_status') THEN
    RAISE EXCEPTION 'Invalid column for bulk preview' USING ERRCODE = '22023';
  END IF;

  IF char_length(COALESCE(v_loc, '')) > 200 THEN
    RAISE EXCEPTION 'Location filter exceeds maximum length' USING ERRCODE = '22023';
  END IF;

  IF (v_district IS NOT NULL OR v_township IS NOT NULL)
     AND NOT public.can_write_household(v_district, v_township) THEN
    RAISE EXCEPTION 'Forbidden: selected area is outside your write scope' USING ERRCODE = '42501';
  END IF;

  IF v_col = 'ward_village_group' THEN
    RETURN QUERY
    WITH scoped AS (
      SELECT h.district, h.township, h.ward_village_group, h.household_no
      FROM public.households h
      WHERE (v_district IS NULL OR h.district = v_district)
        AND (v_township IS NULL OR h.township = v_township)
        AND (
          v_loc IS NULL
          OR EXISTS (
            SELECT 1
            FROM public.split_wvg(h.ward_village_group) lf
            WHERE lf.name = v_loc
          )
        )
    ),
    tokens AS (
      SELECT
        s.name AS token_name,
        s.kind AS token_kind,
        COUNT(*)::bigint AS mem_cnt,
        COUNT(DISTINCT (sc.district, sc.township, sc.ward_village_group, sc.household_no))
          FILTER (WHERE COALESCE(btrim(sc.household_no), '') <> '')::bigint AS hh_cnt
      FROM scoped sc
      CROSS JOIN LATERAL public.split_wvg(sc.ward_village_group) s
      GROUP BY s.name, s.kind
    ),
    blanks AS (
      SELECT
        '(Blank / Empty)'::text AS token_name,
        'blank'::text AS token_kind,
        COUNT(*)::bigint AS mem_cnt,
        COUNT(DISTINCT (sc.district, sc.township, sc.ward_village_group, sc.household_no))
          FILTER (WHERE COALESCE(btrim(sc.household_no), '') <> '')::bigint AS hh_cnt
      FROM scoped sc
      WHERE sc.ward_village_group IS NULL OR btrim(sc.ward_village_group) = ''
      HAVING COUNT(*) > 0
    )
    SELECT t.token_name, t.token_kind, t.mem_cnt, t.hh_cnt
    FROM (
      SELECT * FROM tokens
      UNION ALL
      SELECT * FROM blanks
    ) t
    ORDER BY t.mem_cnt DESC, t.token_name ASC;
  ELSE
    RETURN QUERY
    SELECT res.val, res.knd, res.mem_cnt, res.hh_cnt
    FROM (
      SELECT
        COALESCE(x.raw_val, '(Blank / Empty)')::text AS val,
        CASE WHEN x.raw_val IS NULL THEN 'blank'::text ELSE NULL::text END AS knd,
        COUNT(*)::bigint AS mem_cnt,
        COUNT(DISTINCT (x.district, x.township, x.ward_village_group, x.household_no))
          FILTER (WHERE COALESCE(btrim(x.household_no), '') <> '')::bigint AS hh_cnt
      FROM (
        SELECT
          h.district,
          h.township,
          h.ward_village_group,
          h.household_no,
          CASE v_col
            WHEN 'nationality'     THEN NULLIF(btrim(COALESCE(h.nationality, '')), '')
            WHEN 'religious'       THEN NULLIF(btrim(COALESCE(h.religious, '')), '')
            WHEN 'occupation'      THEN NULLIF(btrim(COALESCE(h.occupation, '')), '')
            WHEN 'resident_status' THEN NULLIF(btrim(COALESCE(h.resident_status, '')), '')
          END AS raw_val
        FROM public.households h
        WHERE (v_district IS NULL OR h.district = v_district)
          AND (v_township IS NULL OR h.township = v_township)
          AND (
            v_loc IS NULL
            OR EXISTS (
              SELECT 1
              FROM public.split_wvg(h.ward_village_group) lf
              WHERE lf.name = v_loc
            )
          )
      ) x
      GROUP BY x.raw_val
    ) res
    ORDER BY res.mem_cnt DESC, res.val ASC;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.bulk_preview_column_values(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bulk_preview_column_values(text, text, text, text) TO authenticated;


-- ── 3b. RPC: public.bulk_replace_column_value ───────────────────────────────

CREATE OR REPLACE FUNCTION public.bulk_replace_column_value(
  p_district        text,
  p_township        text,
  p_column          text,
  p_old_value       text,
  p_new_value       text,
  p_reason          text,
  p_location_filter text DEFAULT NULL,
  p_dry_run         boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = 'public'
SET statement_timeout = '30s'
AS $$
DECLARE
  v_col                 text;
  v_district            text;
  v_township            text;
  v_loc                 text;
  v_old                 text;
  v_new                 text;
  v_new_tokens          text[];
  v_new_wvg_blank       text;
  v_new_types_blank     text[];
  v_reason              text;
  v_dry_run             boolean;
  v_scope               RECORD;
  v_affected_rows       bigint := 0;
  v_affected_households bigint := 0;
  v_samples             jsonb  := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_2fa_verified() OR NOT public.is_user_active() THEN
    RAISE EXCEPTION 'Unauthorized: active 2FA session required' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(public.get_my_role(), '') NOT IN ('system', 'master', 'admin', 'regional', 'ops') THEN
    RAISE EXCEPTION 'Forbidden: insufficient role for bulk maintenance' USING ERRCODE = '42501';
  END IF;

  SELECT s.access_level, s.can_write
  INTO v_scope
  FROM public.current_user_household_scope() s;

  IF NOT FOUND OR v_scope.can_write IS NOT TRUE THEN
    RAISE EXCEPTION 'Forbidden: write access scope required for bulk maintenance' USING ERRCODE = '42501';
  END IF;

  v_col      := lower(btrim(COALESCE(p_column, '')));
  v_district := NULLIF(btrim(COALESCE(p_district, '')), '');
  v_township := NULLIF(btrim(COALESCE(p_township, '')), '');
  v_loc      := NULLIF(btrim(COALESCE(p_location_filter, '')), '');
  v_old      := btrim(COALESCE(p_old_value, ''));
  v_new      := NULLIF(btrim(COALESCE(p_new_value, '')), '');
  v_reason   := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_dry_run  := COALESCE(p_dry_run, true);

  IF v_col NOT IN ('ward_village_group', 'nationality', 'religious', 'occupation', 'resident_status') THEN
    RAISE EXCEPTION 'Invalid column for bulk update' USING ERRCODE = '22023';
  END IF;

  IF v_old = '' THEN
    RAISE EXCEPTION 'Old value is required (use __BLANK__ to match empty values)' USING ERRCODE = '22023';
  END IF;

  IF char_length(v_old) > 200
     OR char_length(COALESCE(v_new, '')) > 200
     OR char_length(COALESCE(v_loc, '')) > 200
     OR char_length(COALESCE(v_reason, '')) > 500 THEN
    RAISE EXCEPTION 'Input parameter exceeds maximum allowed length' USING ERRCODE = '22023';
  END IF;

  IF v_old = '__BLANK__' AND v_new IS NULL THEN
    RAISE EXCEPTION 'New value must be non-empty when replacing blank values' USING ERRCODE = '22023';
  END IF;

  IF v_old <> '__BLANK__' AND v_old = COALESCE(v_new, '') THEN
    RAISE EXCEPTION 'Old value and new value are identical' USING ERRCODE = '22023';
  END IF;

  IF NOT v_dry_run AND v_reason IS NULL THEN
    RAISE EXCEPTION 'A non-empty reason is required for live bulk updates' USING ERRCODE = '22023';
  END IF;

  -- Non-central users must always pass an explicit district or township scope
  IF v_district IS NULL AND v_township IS NULL THEN
    IF v_scope.access_level <> 'central' THEN
      RAISE EXCEPTION 'District or township scope is required' USING ERRCODE = '22023';
    END IF;
  ELSIF NOT public.can_write_household(v_district, v_township) THEN
    RAISE EXCEPTION 'Forbidden: selected area is outside your write scope' USING ERRCODE = '42501';
  END IF;

  IF v_col = 'ward_village_group' THEN
    IF v_old <> '__BLANK__' AND v_old ~ '[,၊]' THEN
      RAISE EXCEPTION 'Specify a single location token for old value in ward_village_group' USING ERRCODE = '22023';
    END IF;

    IF v_new IS NULL THEN
      RAISE EXCEPTION 'Replacement value cannot be empty for ward_village_group' USING ERRCODE = '22023';
    END IF;

    SELECT COALESCE(array_agg(btrim(tok) ORDER BY ord), '{}'::text[])
    INTO v_new_tokens
    FROM unnest(regexp_split_to_array(v_new, '[,၊]')) WITH ORDINALITY AS t(tok, ord)
    WHERE btrim(tok) <> '';

    IF COALESCE(array_length(v_new_tokens, 1), 0) = 0 THEN
      RAISE EXCEPTION 'Replacement value for ward_village_group must contain at least one valid token' USING ERRCODE = '22023';
    END IF;

    -- Deduplicated canonical string & types for blank-row replacement
    SELECT string_agg(d.val, ', ' ORDER BY d.first_ord)
    INTO v_new_wvg_blank
    FROM (
      SELECT val, MIN(ord) AS first_ord
      FROM unnest(v_new_tokens) WITH ORDINALITY AS t(val, ord)
      GROUP BY val
    ) d;

    SELECT COALESCE(
      ARRAY(
        SELECT DISTINCT c.k
        FROM unnest(v_new_tokens) AS tok
        CROSS JOIN LATERAL (SELECT public.classify_wvg(tok) AS k) AS c
        WHERE c.k <> 'unknown'
        ORDER BY c.k
      ),
      '{}'::text[]
    )
    INTO v_new_types_blank;

    IF v_dry_run THEN
      WITH candidates AS (
        SELECT
          h.id,
          h.household_no,
          h.district,
          h.township,
          h.ward_village_group AS old_wvg,
          CASE
            WHEN v_old = '__BLANK__' THEN v_new_wvg_blank
            ELSE (
              SELECT string_agg(d.val, ', ' ORDER BY d.ord, d.n_ord)
              FROM (
                SELECT DISTINCT ON (e.val) e.val, e.ord, e.n_ord
                FROM (
                  SELECT
                    CASE WHEN btrim(t.tok) = v_old THEN nt.new_tok ELSE btrim(t.tok) END AS val,
                    t.ord,
                    COALESCE(nt.n_ord, 0) AS n_ord
                  FROM unnest(regexp_split_to_array(COALESCE(h.ward_village_group, ''), '[,၊]')) WITH ORDINALITY AS t(tok, ord)
                  LEFT JOIN LATERAL unnest(v_new_tokens) WITH ORDINALITY AS nt(new_tok, n_ord)
                    ON btrim(t.tok) = v_old
                  WHERE btrim(t.tok) <> ''
                ) e
                ORDER BY e.val, e.ord, e.n_ord
              ) d
            )
          END AS new_wvg
        FROM public.households h
        WHERE (v_district IS NULL OR h.district = v_district)
          AND (v_township IS NULL OR h.township = v_township)
          AND (
            v_loc IS NULL
            OR EXISTS (
              SELECT 1
              FROM public.split_wvg(h.ward_village_group) lf
              WHERE lf.name = v_loc
            )
          )
          AND (
            (v_old = '__BLANK__' AND (h.ward_village_group IS NULL OR btrim(h.ward_village_group) = ''))
            OR (
              v_old <> '__BLANK__'
              AND EXISTS (
                SELECT 1
                FROM unnest(regexp_split_to_array(COALESCE(h.ward_village_group, ''), '[,၊]')) AS tok
                WHERE btrim(tok) = v_old
              )
            )
          )
      ),
      changed AS (
        SELECT *
        FROM candidates
        WHERE new_wvg IS DISTINCT FROM old_wvg
      ),
      sample_rows AS (
        SELECT id, household_no, district, township, old_wvg, new_wvg
        FROM changed
        ORDER BY district, township, household_no, id
        LIMIT 20
      )
      SELECT
        (SELECT COUNT(*)::bigint FROM changed),
        (SELECT COUNT(DISTINCT (c.district, c.township, c.old_wvg, c.household_no))
           FILTER (WHERE COALESCE(btrim(c.household_no), '') <> '')::bigint FROM changed),
        COALESCE(
          (SELECT jsonb_agg(
            jsonb_build_object(
              'id', s.id,
              'household_no', s.household_no,
              'district', s.district,
              'township', s.township,
              'old_value', s.old_wvg,
              'new_value', s.new_wvg
            )
          ) FROM sample_rows s),
          '[]'::jsonb
        )
      INTO v_affected_rows, v_affected_households, v_samples;

      RETURN jsonb_build_object(
        'dry_run', true,
        'column', v_col,
        'old_value', v_old,
        'new_value', v_new_wvg_blank,
        'affected_rows', v_affected_rows,
        'affected_households', v_affected_households,
        'sample_changes', v_samples
      );
    END IF;

    BEGIN
      PERFORM set_config('app.bulk_operation', 'true', true);

      WITH candidates AS (
        SELECT
          h.id,
          h.district,
          h.township,
          h.house_no,
          h.household_no,
          h.ward_village_group AS old_wvg,
          h.address AS old_address,
          CASE
            WHEN v_old = '__BLANK__' THEN v_new_wvg_blank
            ELSE (
              SELECT string_agg(d.val, ', ' ORDER BY d.ord, d.n_ord)
              FROM (
                SELECT DISTINCT ON (e.val) e.val, e.ord, e.n_ord
                FROM (
                  SELECT
                    CASE WHEN btrim(t.tok) = v_old THEN nt.new_tok ELSE btrim(t.tok) END AS val,
                    t.ord,
                    COALESCE(nt.n_ord, 0) AS n_ord
                  FROM unnest(regexp_split_to_array(COALESCE(h.ward_village_group, ''), '[,၊]')) WITH ORDINALITY AS t(tok, ord)
                  LEFT JOIN LATERAL unnest(v_new_tokens) WITH ORDINALITY AS nt(new_tok, n_ord)
                    ON btrim(t.tok) = v_old
                  WHERE btrim(t.tok) <> ''
                ) e
                ORDER BY e.val, e.ord, e.n_ord
              ) d
            )
          END AS new_wvg
        FROM public.households h
        WHERE (v_district IS NULL OR h.district = v_district)
          AND (v_township IS NULL OR h.township = v_township)
          AND (
            v_loc IS NULL
            OR EXISTS (
              SELECT 1
              FROM public.split_wvg(h.ward_village_group) lf
              WHERE lf.name = v_loc
            )
          )
          AND (
            (v_old = '__BLANK__' AND (h.ward_village_group IS NULL OR btrim(h.ward_village_group) = ''))
            OR (
              v_old <> '__BLANK__'
              AND EXISTS (
                SELECT 1
                FROM unnest(regexp_split_to_array(COALESCE(h.ward_village_group, ''), '[,၊]')) AS tok
                WHERE btrim(tok) = v_old
              )
            )
          )
      ),
      computed AS (
        SELECT
          c.id,
          c.old_wvg,
          c.new_wvg,
          CASE
            WHEN v_old = '__BLANK__' THEN v_new_types_blank
            ELSE COALESCE(
              ARRAY(
                SELECT DISTINCT k.kind
                FROM unnest(regexp_split_to_array(COALESCE(c.new_wvg, ''), '[,၊]')) AS tok
                CROSS JOIN LATERAL (SELECT public.classify_wvg(btrim(tok)) AS kind) AS k
                WHERE btrim(tok) <> '' AND k.kind <> 'unknown'
                ORDER BY k.kind
              ),
              '{}'::text[]
            )
          END AS new_types,
          CASE
            WHEN v_old = '__BLANK__' THEN
              CONCAT_WS(
                ', ',
                NULLIF(btrim(COALESCE(c.house_no, '')), ''),
                c.new_wvg,
                NULLIF(btrim(COALESCE(c.township, '')), ''),
                NULLIF(btrim(COALESCE(c.district, '')), '')
              )
            WHEN c.old_address IS NULL OR btrim(c.old_address) = '' THEN c.old_address
            WHEN EXISTS (
              SELECT 1
              FROM unnest(regexp_split_to_array(c.old_address, '[,၊]')) WITH ORDINALITY AS a(tok, ord)
              WHERE btrim(a.tok) = v_old
                AND NOT (
                  a.ord = 1
                  AND NULLIF(btrim(COALESCE(c.house_no, '')), '') IS NOT NULL
                  AND btrim(a.tok) = btrim(c.house_no)
                )
                AND btrim(a.tok) IS DISTINCT FROM NULLIF(btrim(COALESCE(c.township, '')), '')
                AND btrim(a.tok) IS DISTINCT FROM NULLIF(btrim(COALESCE(c.district, '')), '')
            ) THEN (
              -- Preserve leading house_no token unconditionally when present;
              -- deduplicate replaced/subsequent address tokens keeping first occurrence.
              SELECT string_agg(da.val, ', ' ORDER BY da.ord, da.n_ord)
              FROM (
                SELECT DISTINCT ON (
                  e.is_house_no,
                  CASE WHEN e.is_house_no THEN '' ELSE e.val END
                )
                  e.val, e.ord, e.n_ord
                FROM (
                  SELECT
                    CASE
                      WHEN btrim(a.tok) = v_old
                        AND NOT (
                          a.ord = 1
                          AND NULLIF(btrim(COALESCE(c.house_no, '')), '') IS NOT NULL
                          AND btrim(a.tok) = btrim(c.house_no)
                        )
                        AND btrim(a.tok) IS DISTINCT FROM NULLIF(btrim(COALESCE(c.township, '')), '')
                        AND btrim(a.tok) IS DISTINCT FROM NULLIF(btrim(COALESCE(c.district, '')), '')
                      THEN nt.new_tok
                      ELSE btrim(a.tok)
                    END AS val,
                    a.ord,
                    COALESCE(nt.n_ord, 0) AS n_ord,
                    (
                      a.ord = 1
                      AND NULLIF(btrim(COALESCE(c.house_no, '')), '') IS NOT NULL
                      AND btrim(a.tok) = btrim(c.house_no)
                    ) AS is_house_no
                  FROM unnest(regexp_split_to_array(c.old_address, '[,၊]')) WITH ORDINALITY AS a(tok, ord)
                  LEFT JOIN LATERAL unnest(v_new_tokens) WITH ORDINALITY AS nt(new_tok, n_ord)
                    ON btrim(a.tok) = v_old
                   AND NOT (
                     a.ord = 1
                     AND NULLIF(btrim(COALESCE(c.house_no, '')), '') IS NOT NULL
                     AND btrim(a.tok) = btrim(c.house_no)
                   )
                   AND btrim(a.tok) IS DISTINCT FROM NULLIF(btrim(COALESCE(c.township, '')), '')
                   AND btrim(a.tok) IS DISTINCT FROM NULLIF(btrim(COALESCE(c.district, '')), '')
                  WHERE btrim(a.tok) <> ''
                ) e
                ORDER BY
                  e.is_house_no,
                  CASE WHEN e.is_house_no THEN '' ELSE e.val END,
                  e.ord,
                  e.n_ord
              ) da
            )
            ELSE c.old_address
          END AS new_address
        FROM candidates c
        WHERE c.new_wvg IS DISTINCT FROM c.old_wvg
      ),
      updated AS (
        UPDATE public.households h
        SET
          ward_village_group      = cp.new_wvg,
          ward_village_group_type = cp.new_types,
          address                 = cp.new_address,
          updated_at              = now()
        FROM computed cp
        WHERE h.id = cp.id
        RETURNING h.district, h.township, cp.old_wvg, h.household_no
      )
      SELECT
        COUNT(*)::bigint,
        COUNT(DISTINCT (u.district, u.township, u.old_wvg, u.household_no))
          FILTER (WHERE COALESCE(btrim(u.household_no), '') <> '')::bigint
      INTO v_affected_rows, v_affected_households
      FROM updated u;

      PERFORM set_config('app.bulk_operation', 'false', true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('app.bulk_operation', 'false', true);
      RAISE;
    END;

    IF v_affected_rows > 0 THEN
      INSERT INTO public.audit_logs (user_id, action, table_name, details)
      VALUES (
        auth.uid(),
        'BULK_UPDATE_COLUMN',
        'households',
        jsonb_build_object(
          'district', v_district,
          'township', v_township,
          'location_filter', v_loc,
          'column', v_col,
          'old_value', v_old,
          'new_value', v_new_wvg_blank,
          'affected_rows', v_affected_rows,
          'affected_households', v_affected_households,
          'reason', v_reason,
          'timestamp', now()
        )
      );
    END IF;

    RETURN jsonb_build_object(
      'dry_run', false,
      'column', v_col,
      'old_value', v_old,
      'new_value', v_new_wvg_blank,
      'affected_rows', v_affected_rows,
      'affected_households', v_affected_households,
      'reason', v_reason
    );
  END IF;

  -- Non-ward_village_group whitelisted columns: nationality, religious, occupation, resident_status
  IF v_dry_run THEN
    WITH matched AS (
      SELECT
        h.id,
        h.household_no,
        h.district,
        h.township,
        h.ward_village_group,
        CASE v_col
          WHEN 'nationality'     THEN h.nationality
          WHEN 'religious'       THEN h.religious
          WHEN 'occupation'      THEN h.occupation
          WHEN 'resident_status' THEN h.resident_status
        END AS old_val
      FROM public.households h
      WHERE (v_district IS NULL OR h.district = v_district)
        AND (v_township IS NULL OR h.township = v_township)
        AND (
          v_loc IS NULL
          OR EXISTS (
            SELECT 1
            FROM public.split_wvg(h.ward_village_group) lf
            WHERE lf.name = v_loc
          )
        )
        AND (
          (
            v_old = '__BLANK__'
            AND NULLIF(btrim(COALESCE(
              CASE v_col
                WHEN 'nationality'     THEN h.nationality
                WHEN 'religious'       THEN h.religious
                WHEN 'occupation'      THEN h.occupation
                WHEN 'resident_status' THEN h.resident_status
              END,
              ''
            )), '') IS NULL
          )
          OR (
            v_old <> '__BLANK__'
            AND NULLIF(btrim(COALESCE(
              CASE v_col
                WHEN 'nationality'     THEN h.nationality
                WHEN 'religious'       THEN h.religious
                WHEN 'occupation'      THEN h.occupation
                WHEN 'resident_status' THEN h.resident_status
              END,
              ''
            )), '') = v_old
          )
        )
    ),
    sample_rows AS (
      SELECT id, household_no, district, township, old_val
      FROM matched
      ORDER BY district, township, household_no, id
      LIMIT 20
    )
    SELECT
      (SELECT COUNT(*)::bigint FROM matched),
      (SELECT COUNT(DISTINCT (m.district, m.township, m.ward_village_group, m.household_no))
         FILTER (WHERE COALESCE(btrim(m.household_no), '') <> '')::bigint FROM matched),
      COALESCE(
        (SELECT jsonb_agg(
          jsonb_build_object(
            'id', s.id,
            'household_no', s.household_no,
            'district', s.district,
            'township', s.township,
            'old_value', s.old_val,
            'new_value', v_new
          )
        ) FROM sample_rows s),
        '[]'::jsonb
      )
    INTO v_affected_rows, v_affected_households, v_samples;

    RETURN jsonb_build_object(
      'dry_run', true,
      'column', v_col,
      'old_value', v_old,
      'new_value', v_new,
      'affected_rows', v_affected_rows,
      'affected_households', v_affected_households,
      'sample_changes', v_samples
    );
  END IF;

  BEGIN
    PERFORM set_config('app.bulk_operation', 'true', true);

    WITH updated AS (
      UPDATE public.households h
      SET
        nationality     = CASE WHEN v_col = 'nationality'     THEN v_new ELSE h.nationality END,
        religious       = CASE WHEN v_col = 'religious'       THEN v_new ELSE h.religious END,
        occupation      = CASE WHEN v_col = 'occupation'      THEN v_new ELSE h.occupation END,
        resident_status = CASE WHEN v_col = 'resident_status' THEN v_new ELSE h.resident_status END,
        updated_at      = now()
      WHERE (v_district IS NULL OR h.district = v_district)
        AND (v_township IS NULL OR h.township = v_township)
        AND (
          v_loc IS NULL
          OR EXISTS (
            SELECT 1
            FROM public.split_wvg(h.ward_village_group) lf
            WHERE lf.name = v_loc
          )
        )
        AND (
          (
            v_old = '__BLANK__'
            AND NULLIF(btrim(COALESCE(
              CASE v_col
                WHEN 'nationality'     THEN h.nationality
                WHEN 'religious'       THEN h.religious
                WHEN 'occupation'      THEN h.occupation
                WHEN 'resident_status' THEN h.resident_status
              END,
              ''
            )), '') IS NULL
          )
          OR (
            v_old <> '__BLANK__'
            AND NULLIF(btrim(COALESCE(
              CASE v_col
                WHEN 'nationality'     THEN h.nationality
                WHEN 'religious'       THEN h.religious
                WHEN 'occupation'      THEN h.occupation
                WHEN 'resident_status' THEN h.resident_status
              END,
              ''
            )), '') = v_old
          )
        )
      RETURNING h.district, h.township, h.ward_village_group, h.household_no
    )
    SELECT
      COUNT(*)::bigint,
      COUNT(DISTINCT (u.district, u.township, u.ward_village_group, u.household_no))
        FILTER (WHERE COALESCE(btrim(u.household_no), '') <> '')::bigint
    INTO v_affected_rows, v_affected_households
    FROM updated u;

    PERFORM set_config('app.bulk_operation', 'false', true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.bulk_operation', 'false', true);
    RAISE;
  END;

  IF v_affected_rows > 0 THEN
    INSERT INTO public.audit_logs (user_id, action, table_name, details)
    VALUES (
      auth.uid(),
      'BULK_UPDATE_COLUMN',
      'households',
      jsonb_build_object(
        'district', v_district,
        'township', v_township,
        'location_filter', v_loc,
        'column', v_col,
        'old_value', v_old,
        'new_value', v_new,
        'affected_rows', v_affected_rows,
        'affected_households', v_affected_households,
        'reason', v_reason,
        'timestamp', now()
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'dry_run', false,
    'column', v_col,
    'old_value', v_old,
    'new_value', v_new,
    'affected_rows', v_affected_rows,
    'affected_households', v_affected_households,
    'reason', v_reason
  );
END;
$$;

REVOKE ALL ON FUNCTION public.bulk_replace_column_value(text, text, text, text, text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bulk_replace_column_value(text, text, text, text, text, text, text, boolean) TO authenticated;


-- ── 3c. RPC: public.bulk_delete_by_location ─────────────────────────────────

CREATE OR REPLACE FUNCTION public.bulk_delete_by_location(
  p_district      text,
  p_township      text,
  p_location_name text,
  p_location_kind text,
  p_reason        text,
  p_dry_run       boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = 'public'
SET statement_timeout = '30s'
AS $$
DECLARE
  v_district            text;
  v_township            text;
  v_loc_name            text;
  v_loc_kind            text;
  v_reason              text;
  v_dry_run             boolean;
  v_scope               RECORD;
  v_affected_rows       bigint := 0;
  v_affected_households bigint := 0;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_2fa_verified() OR NOT public.is_user_active() THEN
    RAISE EXCEPTION 'Unauthorized: active 2FA session required' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(public.get_my_role(), '') NOT IN ('system', 'master', 'admin', 'regional') THEN
    RAISE EXCEPTION 'Forbidden: insufficient role for bulk location delete' USING ERRCODE = '42501';
  END IF;

  SELECT s.access_level, s.can_write
  INTO v_scope
  FROM public.current_user_household_scope() s;

  IF NOT FOUND OR v_scope.can_write IS NOT TRUE THEN
    RAISE EXCEPTION 'Forbidden: write access scope required for bulk location delete' USING ERRCODE = '42501';
  END IF;

  v_district := NULLIF(btrim(COALESCE(p_district, '')), '');
  v_township := NULLIF(btrim(COALESCE(p_township, '')), '');
  v_loc_name := NULLIF(btrim(COALESCE(p_location_name, '')), '');
  v_loc_kind := NULLIF(lower(btrim(COALESCE(p_location_kind, ''))), '');
  v_reason   := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_dry_run  := COALESCE(p_dry_run, true);

  IF v_township IS NULL THEN
    RAISE EXCEPTION 'Township is required for bulk location delete' USING ERRCODE = '22023';
  END IF;

  IF v_loc_name IS NULL THEN
    RAISE EXCEPTION 'Location name is required (deleting an entire township is forbidden)' USING ERRCODE = '22023';
  END IF;

  IF v_loc_kind IS NOT NULL AND v_loc_kind NOT IN ('ward', 'village', 'group') THEN
    RAISE EXCEPTION 'Invalid location kind (must be ward, village, group, or NULL)' USING ERRCODE = '22023';
  END IF;

  IF char_length(v_loc_name) > 200 OR char_length(COALESCE(v_reason, '')) > 500 THEN
    RAISE EXCEPTION 'Input parameter exceeds maximum allowed length' USING ERRCODE = '22023';
  END IF;

  IF NOT v_dry_run AND v_reason IS NULL THEN
    RAISE EXCEPTION 'A non-empty reason is required for live bulk deletes' USING ERRCODE = '22023';
  END IF;

  IF NOT public.can_write_household(v_district, v_township) THEN
    RAISE EXCEPTION 'Forbidden: selected area is outside your write scope' USING ERRCODE = '42501';
  END IF;

  IF v_dry_run THEN
    SELECT
      COUNT(*)::bigint,
      COUNT(DISTINCT (h.district, h.township, h.ward_village_group, h.household_no))
        FILTER (WHERE COALESCE(btrim(h.household_no), '') <> '')::bigint
    INTO v_affected_rows, v_affected_households
    FROM public.households h
    WHERE (v_district IS NULL OR h.district = v_district)
      AND h.township = v_township
      AND EXISTS (
        SELECT 1
        FROM public.split_wvg(h.ward_village_group) s
        WHERE s.name = v_loc_name
          AND (v_loc_kind IS NULL OR s.kind = v_loc_kind)
      );

    RETURN jsonb_build_object(
      'dry_run', true,
      'district', v_district,
      'township', v_township,
      'location_name', v_loc_name,
      'location_kind', v_loc_kind,
      'affected_rows', v_affected_rows,
      'affected_households', v_affected_households
    );
  END IF;

  BEGIN
    PERFORM set_config('app.bulk_operation', 'true', true);

    WITH deleted AS (
      DELETE FROM public.households h
      WHERE (v_district IS NULL OR h.district = v_district)
        AND h.township = v_township
        AND EXISTS (
          SELECT 1
          FROM public.split_wvg(h.ward_village_group) s
          WHERE s.name = v_loc_name
            AND (v_loc_kind IS NULL OR s.kind = v_loc_kind)
        )
      RETURNING h.district, h.township, h.ward_village_group, h.household_no
    )
    SELECT
      COUNT(*)::bigint,
      COUNT(DISTINCT (d.district, d.township, d.ward_village_group, d.household_no))
        FILTER (WHERE COALESCE(btrim(d.household_no), '') <> '')::bigint
    INTO v_affected_rows, v_affected_households
    FROM deleted d;

    PERFORM set_config('app.bulk_operation', 'false', true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.bulk_operation', 'false', true);
    RAISE;
  END;

  IF v_affected_rows > 0 THEN
    INSERT INTO public.audit_logs (user_id, action, table_name, details)
    VALUES (
      auth.uid(),
      'BULK_DELETE_LOCATION',
      'households',
      jsonb_build_object(
        'district', v_district,
        'township', v_township,
        'location_name', v_loc_name,
        'location_kind', v_loc_kind,
        'affected_rows', v_affected_rows,
        'affected_households', v_affected_households,
        'reason', v_reason,
        'timestamp', now()
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'dry_run', false,
    'district', v_district,
    'township', v_township,
    'location_name', v_loc_name,
    'location_kind', v_loc_kind,
    'affected_rows', v_affected_rows,
    'affected_households', v_affected_households,
    'reason', v_reason
  );
END;
$$;

REVOKE ALL ON FUNCTION public.bulk_delete_by_location(text, text, text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bulk_delete_by_location(text, text, text, text, text, boolean) TO authenticated;


-- ── 3d. RPC: public.rollback_upload_batch ───────────────────────────────────
-- SECURITY DEFINER so multi-area batches cannot be partially deleted under RLS.
-- Verifies auth, 2FA, active status, role, batch metadata scope, AND zero
-- out-of-scope household rows before deleting any row or marking rolled_back.

CREATE OR REPLACE FUNCTION public.rollback_upload_batch(
  p_batch_id uuid,
  p_reason   text,
  p_dry_run  boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = 'public'
SET statement_timeout = '30s'
AS $$
DECLARE
  v_reason              text;
  v_dry_run             boolean;
  v_scope               RECORD;
  v_batch               public.upload_batches%ROWTYPE;
  v_affected_rows       bigint := 0;
  v_affected_households bigint := 0;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_2fa_verified() OR NOT public.is_user_active() THEN
    RAISE EXCEPTION 'Unauthorized: active 2FA session required' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(public.get_my_role(), '') NOT IN ('system', 'master', 'admin', 'regional', 'ops') THEN
    RAISE EXCEPTION 'Forbidden: insufficient role for batch rollback' USING ERRCODE = '42501';
  END IF;

  SELECT s.access_level, s.allowed_districts, s.allowed_townships, s.can_write
  INTO v_scope
  FROM public.current_user_household_scope() s;

  IF NOT FOUND OR v_scope.can_write IS NOT TRUE THEN
    RAISE EXCEPTION 'Forbidden: write access scope required for batch rollback' USING ERRCODE = '42501';
  END IF;

  IF p_batch_id IS NULL THEN
    RAISE EXCEPTION 'Batch ID is required' USING ERRCODE = '22023';
  END IF;

  v_reason  := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_dry_run := COALESCE(p_dry_run, true);

  IF char_length(COALESCE(v_reason, '')) > 500 THEN
    RAISE EXCEPTION 'Reason exceeds maximum allowed length' USING ERRCODE = '22023';
  END IF;

  IF NOT v_dry_run AND v_reason IS NULL THEN
    RAISE EXCEPTION 'A non-empty reason is required to roll back an upload batch' USING ERRCODE = '22023';
  END IF;

  IF v_dry_run THEN
    SELECT *
    INTO v_batch
    FROM public.upload_batches b
    WHERE b.id = p_batch_id;
  ELSE
    SELECT *
    INTO v_batch
    FROM public.upload_batches b
    WHERE b.id = p_batch_id
    FOR UPDATE;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Upload batch not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_batch.status <> 'active' THEN
    RAISE EXCEPTION 'Upload batch has already been rolled back' USING ERRCODE = '22023';
  END IF;

  -- Check batch metadata scope (fail closed on NULL district/township for non-central callers)
  IF v_batch.district IS NOT NULL OR v_batch.township IS NOT NULL THEN
    IF NOT public.can_write_household(v_batch.district, v_batch.township) THEN
      RAISE EXCEPTION 'Forbidden: upload batch is outside your write scope' USING ERRCODE = '42501';
    END IF;
  ELSIF v_scope.access_level <> 'central' THEN
    RAISE EXCEPTION 'Forbidden: only central users can roll back unscoped batches' USING ERRCODE = '42501';
  END IF;

  -- Verify EVERY row belonging to this batch is within caller's write scope
  IF v_scope.access_level <> 'central' AND EXISTS (
    SELECT 1
    FROM public.households h
    WHERE h.upload_batch_id = p_batch_id
      AND NOT (
        (
          v_scope.access_level = 'district'
          AND COALESCE(h.district, '') <> ''
          AND h.district = ANY(COALESCE(v_scope.allowed_districts, '{}'::text[]))
        )
        OR (
          v_scope.access_level = 'township'
          AND COALESCE(h.township, '') <> ''
          AND h.township = ANY(COALESCE(v_scope.allowed_townships, '{}'::text[]))
        )
      )
  ) THEN
    RAISE EXCEPTION 'Forbidden: batch contains records outside your write scope' USING ERRCODE = '42501';
  END IF;

  IF v_dry_run THEN
    SELECT
      COUNT(*)::bigint,
      COUNT(DISTINCT (h.district, h.township, h.ward_village_group, h.household_no))
        FILTER (WHERE COALESCE(btrim(h.household_no), '') <> '')::bigint
    INTO v_affected_rows, v_affected_households
    FROM public.households h
    WHERE h.upload_batch_id = p_batch_id;

    RETURN jsonb_build_object(
      'dry_run', true,
      'batch_id', v_batch.id,
      'file_name', v_batch.file_name,
      'district', v_batch.district,
      'township', v_batch.township,
      'recorded_row_count', v_batch.row_count,
      'affected_rows', v_affected_rows,
      'affected_households', v_affected_households
    );
  END IF;

  BEGIN
    PERFORM set_config('app.bulk_operation', 'true', true);

    WITH deleted AS (
      DELETE FROM public.households h
      WHERE h.upload_batch_id = p_batch_id
      RETURNING h.district, h.township, h.ward_village_group, h.household_no
    )
    SELECT
      COUNT(*)::bigint,
      COUNT(DISTINCT (d.district, d.township, d.ward_village_group, d.household_no))
        FILTER (WHERE COALESCE(btrim(d.household_no), '') <> '')::bigint
    INTO v_affected_rows, v_affected_households
    FROM deleted d;

    UPDATE public.upload_batches
    SET
      status         = 'rolled_back',
      rolled_back_at = now(),
      rolled_back_by = auth.uid()
    WHERE id = p_batch_id;

    PERFORM set_config('app.bulk_operation', 'false', true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.bulk_operation', 'false', true);
    RAISE;
  END;

  INSERT INTO public.audit_logs (user_id, action, table_name, details)
  VALUES (
    auth.uid(),
    'ROLLBACK_UPLOAD_BATCH',
    'households',
    jsonb_build_object(
      'batch_id', v_batch.id,
      'file_name', v_batch.file_name,
      'district', v_batch.district,
      'township', v_batch.township,
      'recorded_row_count', v_batch.row_count,
      'affected_rows', v_affected_rows,
      'affected_households', v_affected_households,
      'reason', v_reason,
      'timestamp', now()
    )
  );

  RETURN jsonb_build_object(
    'dry_run', false,
    'batch_id', v_batch.id,
    'file_name', v_batch.file_name,
    'district', v_batch.district,
    'township', v_batch.township,
    'affected_rows', v_affected_rows,
    'affected_households', v_affected_households,
    'reason', v_reason
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rollback_upload_batch(uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rollback_upload_batch(uuid, text, boolean) TO authenticated;
