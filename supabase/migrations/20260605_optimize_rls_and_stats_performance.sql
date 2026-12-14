-- ═══════════════════════════════════════════════════════════════════════════
-- TPS — Optimize households RLS (InitPlan) & stats_breakdown single-pass SQL
--
-- Why this migration is needed:
--   1. Previously, households RLS called `can_access_household(district, township)`
--      with row-level arguments, forcing Postgres to run 2 SQL queries
--      (`is_2fa_verified()` + `profiles` lookup) per row (~32,650 queries on
--      16K rows), causing 8s statement timeouts on `stats_districts()` and
--      `stats_breakdown()`.
--   2. Replacing the per-row function call with a 0-argument STABLE SECURITY
--      DEFINER helper (`current_user_household_scope()`) inside uncorrelated
--      `(SELECT ...)` InitPlans evaluates auth + 2FA + profile scope ONCE per
--      statement (and unlocks index scans on district/township) while keeping
--      100% identical fail-closed security semantics.
--   3. `stats_breakdown` is also refactored to compute age once per row and
--      aggregate `total_stats` in a single `FILTER` pass instead of 24 subqueries.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.current_user_household_scope()
RETURNS TABLE(
  access_level text,
  allowed_districts text[],
  allowed_townships text[],
  can_write boolean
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

-- ── Replace households RLS policies with InitPlan-friendly scoped policies ──
-- Identical security semantics to can_access_household / can_write_household:
--   - Unauthenticated, non-2FA, inactive, or non-allowlisted role → 0 rows → FALSE
--   - central → all rows (read & write)
--   - district → allowed_districts (read & write)
--   - viewer → allowed_districts (read only)
--   - township → allowed_townships (read & write)
--   - sub_township → allowed_townships (read only)

DROP POLICY IF EXISTS "households_select_scoped" ON public.households;
CREATE POLICY "households_select_scoped"
  ON public.households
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

DROP POLICY IF EXISTS "households_insert_scoped" ON public.households;
CREATE POLICY "households_insert_scoped"
  ON public.households
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (SELECT s.can_write FROM public.current_user_household_scope() s) IS TRUE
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

DROP POLICY IF EXISTS "households_update_scoped" ON public.households;
CREATE POLICY "households_update_scoped"
  ON public.households
  FOR UPDATE
  TO authenticated
  USING (
    (SELECT s.can_write FROM public.current_user_household_scope() s) IS TRUE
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

DROP POLICY IF EXISTS "households_delete_scoped" ON public.households;
CREATE POLICY "households_delete_scoped"
  ON public.households
  FOR DELETE
  TO authenticated
  USING (
    (SELECT s.can_write FROM public.current_user_household_scope() s) IS TRUE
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

-- ── Optimize stats_breakdown: single DOB parse per row + single-pass total_stats ──
CREATE OR REPLACE FUNCTION public.stats_breakdown(
  p_district text DEFAULT NULL,
  p_township text DEFAULT NULL,
  p_ward     text DEFAULT NULL,
  p_village  text DEFAULT NULL,
  p_group    text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = 'public'
AS $$
  WITH
  vars AS (
    SELECT
      CASE
        WHEN COALESCE(p_township, '') <> '' THEN 'wvg'
        WHEN COALESCE(p_district, '') <> '' THEN 'township'
        ELSE 'district'
      END AS v_group_key,
      COALESCE(NULLIF(p_ward,''), NULLIF(p_village,''), NULLIF(p_group,'')) AS v_loc_name,
      CASE
        WHEN COALESCE(p_ward,'')    <> '' THEN 'ward'
        WHEN COALESCE(p_village,'') <> '' THEN 'village'
        WHEN COALESCE(p_group,'')   <> '' THEN 'group'
      END AS v_loc_kind
  ),
  base AS (
    SELECT
      h.id, h.household_no, h.gender, h.religious, h.nationality, h.resident_status,
      h.occupation, h.taang_land_id_no,
      h.district, h.township, h.ward_village_group,
      COALESCE(EXTRACT(year FROM age(public.parse_myanmar_date(h.date_of_birth)))::int, -1) AS age_yr
    FROM public.households h, vars
    WHERE (COALESCE(p_district,'') = '' OR h.district = p_district)
      AND (COALESCE(p_township,'') = '' OR h.township = p_township)
  ),
  expanded AS (
    SELECT
      b.id, b.household_no, b.gender, b.religious, b.nationality, b.resident_status,
      b.occupation, b.taang_land_id_no, b.age_yr,
      CASE
        WHEN v.v_group_key = 'wvg'      THEN s.name
        WHEN v.v_group_key = 'township' THEN b.township
        ELSE b.district
      END AS gname,
      CASE WHEN v.v_group_key = 'wvg' THEN s.kind ELSE NULL END AS gkind
    FROM base b
    CROSS JOIN vars v
    LEFT JOIN LATERAL public.split_wvg(b.ward_village_group) s
      ON v.v_group_key = 'wvg'
    WHERE
      CASE
        WHEN v.v_group_key = 'wvg' THEN s.name IS NOT NULL AND s.name <> ''
          AND (v.v_loc_name IS NULL OR (s.name = v.v_loc_name AND (v.v_loc_kind IS NULL OR s.kind = v.v_loc_kind)))
        ELSE COALESCE(
          CASE WHEN v.v_group_key = 'township' THEN b.township ELSE b.district END, ''
        ) <> ''
      END
  ),
  unique_people AS (
    SELECT DISTINCT ON (id)
      id, household_no, gender, religious, nationality, resident_status,
      occupation, taang_land_id_no, age_yr
    FROM expanded
  ),
  rel_total AS (
    SELECT
      COALESCE(jsonb_object_agg(religious, c), '{}'::jsonb) AS m,
      COALESCE(jsonb_agg(religious ORDER BY religious), '[]'::jsonb) AS keys
    FROM (
      SELECT religious, COUNT(*) c FROM unique_people
      WHERE religious IS NOT NULL AND religious <> '' GROUP BY religious
    ) x
  ),
  nat_total AS (
    SELECT
      COALESCE(jsonb_object_agg(nationality, c), '{}'::jsonb) AS m,
      COALESCE(jsonb_agg(nationality ORDER BY nationality), '[]'::jsonb) AS keys
    FROM (
      SELECT nationality, COUNT(*) c FROM unique_people
      WHERE nationality IS NOT NULL AND nationality <> '' GROUP BY nationality
    ) x
  ),
  occ_total AS (
    SELECT
      COALESCE(jsonb_object_agg(occupation, c), '{}'::jsonb) AS m,
      COALESCE(jsonb_agg(occupation ORDER BY occupation), '[]'::jsonb) AS keys
    FROM (
      SELECT occupation, COUNT(*) c FROM unique_people
      WHERE occupation IS NOT NULL AND occupation <> '' GROUP BY occupation
    ) x
  ),
  total_agg AS (
    SELECT
      COUNT(*) AS total,
      COUNT(*) FILTER (WHERE gender IN ('ကျား','က')) AS male,
      COUNT(*) FILTER (WHERE gender = 'မ') AS female,
      COUNT(DISTINCT household_no) FILTER (WHERE household_no <> '') AS households,
      COUNT(*) FILTER (WHERE age_yr >= 0 AND age_yr < 16 AND gender IN ('ကျား','က')) AS u16m,
      COUNT(*) FILTER (WHERE age_yr >= 0 AND age_yr < 16 AND gender = 'မ') AS u16f,
      COUNT(*) FILTER (WHERE age_yr >= 16 AND age_yr <= 60 AND gender IN ('ကျား','က')) AS b1660m,
      COUNT(*) FILTER (WHERE age_yr >= 16 AND age_yr <= 60 AND gender = 'မ') AS b1660f,
      COUNT(*) FILTER (WHERE age_yr > 60 AND gender IN ('ကျား','က')) AS a60m,
      COUNT(*) FILTER (WHERE age_yr > 60 AND gender = 'မ') AS a60f,
      COUNT(*) FILTER (WHERE age_yr < 0) AS unknown_age,
      COUNT(*) FILTER (WHERE resident_status = 'ပြည်နယ်ခြားသား') AS non_local,
      COUNT(*) FILTER (WHERE taang_land_id_no IS NOT NULL AND btrim(taang_land_id_no) <> '') AS with_id,
      COUNT(*) FILTER (WHERE age_yr >= 0 AND age_yr <= 4 AND gender IN ('ကျား','က')) AS ag0_4m,
      COUNT(*) FILTER (WHERE age_yr >= 0 AND age_yr <= 4 AND gender = 'မ') AS ag0_4f,
      COUNT(*) FILTER (WHERE age_yr >= 5 AND age_yr <= 13 AND gender IN ('ကျား','က')) AS ag5_13m,
      COUNT(*) FILTER (WHERE age_yr >= 5 AND age_yr <= 13 AND gender = 'မ') AS ag5_13f,
      COUNT(*) FILTER (WHERE age_yr >= 14 AND age_yr <= 17 AND gender IN ('ကျား','က')) AS ag14_17m,
      COUNT(*) FILTER (WHERE age_yr >= 14 AND age_yr <= 17 AND gender = 'မ') AS ag14_17f,
      COUNT(*) FILTER (WHERE age_yr >= 18 AND age_yr <= 25 AND gender IN ('ကျား','က')) AS ag18_25m,
      COUNT(*) FILTER (WHERE age_yr >= 18 AND age_yr <= 25 AND gender = 'မ') AS ag18_25f,
      COUNT(*) FILTER (WHERE age_yr >= 26 AND age_yr <= 59 AND gender IN ('ကျား','က')) AS ag26_59m,
      COUNT(*) FILTER (WHERE age_yr >= 26 AND age_yr <= 59 AND gender = 'မ') AS ag26_59f,
      COUNT(*) FILTER (WHERE age_yr >= 60 AND gender IN ('ကျား','က')) AS ag60pm,
      COUNT(*) FILTER (WHERE age_yr >= 60 AND gender = 'မ') AS ag60pf
    FROM unique_people
  ),
  total_stats AS (
    SELECT jsonb_build_object(
      'total',       t.total,
      'male',        t.male,
      'female',      t.female,
      'households',  t.households,
      'u16m',        t.u16m,
      'u16f',        t.u16f,
      'b1660m',      t.b1660m,
      'b1660f',      t.b1660f,
      'a60m',        t.a60m,
      'a60f',        t.a60f,
      'unknownAge',  t.unknown_age,
      'nonLocal',    t.non_local,
      'withId',      t.with_id,
      'relCounts',   (SELECT m FROM rel_total),
      'natCounts',   (SELECT m FROM nat_total),
      'occCounts',   (SELECT m FROM occ_total),
      'ag0_4m',      t.ag0_4m,
      'ag0_4f',      t.ag0_4f,
      'ag5_13m',     t.ag5_13m,
      'ag5_13f',     t.ag5_13f,
      'ag14_17m',    t.ag14_17m,
      'ag14_17f',    t.ag14_17f,
      'ag18_25m',    t.ag18_25m,
      'ag18_25f',    t.ag18_25f,
      'ag26_59m',    t.ag26_59m,
      'ag26_59f',    t.ag26_59f,
      'ag60pm',      t.ag60pm,
      'ag60pf',      t.ag60pf
    ) AS v_total
    FROM total_agg t
  ),
  per_group AS (
    SELECT
      gname,
      MIN(gkind) AS gkind,
      COUNT(*) AS total,
      COUNT(*) FILTER (WHERE gender IN ('ကျား','က')) AS male,
      COUNT(*) FILTER (WHERE gender = 'မ') AS female,
      COUNT(DISTINCT household_no) FILTER (WHERE household_no <> '') AS households,
      COUNT(*) FILTER (WHERE age_yr >= 0 AND age_yr < 16 AND gender IN ('ကျား','က')) AS u16m,
      COUNT(*) FILTER (WHERE age_yr >= 0 AND age_yr < 16 AND gender = 'မ') AS u16f,
      COUNT(*) FILTER (WHERE age_yr >= 16 AND age_yr <= 60 AND gender IN ('ကျား','က')) AS b1660m,
      COUNT(*) FILTER (WHERE age_yr >= 16 AND age_yr <= 60 AND gender = 'မ') AS b1660f,
      COUNT(*) FILTER (WHERE age_yr > 60 AND gender IN ('ကျား','က')) AS a60m,
      COUNT(*) FILTER (WHERE age_yr > 60 AND gender = 'မ') AS a60f,
      COUNT(*) FILTER (WHERE resident_status = 'ပြည်နယ်ခြားသား') AS non_local
    FROM expanded
    GROUP BY gname
  ),
  rel_per_group AS (
    SELECT gname, jsonb_object_agg(religious, c) AS m FROM (
      SELECT gname, religious, COUNT(*) c FROM expanded
      WHERE religious IS NOT NULL AND religious <> '' GROUP BY gname, religious
    ) x GROUP BY gname
  ),
  nat_per_group AS (
    SELECT gname, jsonb_object_agg(nationality, c) AS m FROM (
      SELECT gname, nationality, COUNT(*) c FROM expanded
      WHERE nationality IS NOT NULL AND nationality <> '' GROUP BY gname, nationality
    ) x GROUP BY gname
  ),
  group_stats AS (
    SELECT COALESCE(
      jsonb_agg(jsonb_build_object(
        'name',       g.gname,
        'kind',       g.gkind,
        'total',      g.total,
        'male',       g.male,
        'female',     g.female,
        'households', g.households,
        'u16m',       g.u16m,
        'u16f',       g.u16f,
        'b1660m',     g.b1660m,
        'b1660f',     g.b1660f,
        'a60m',       g.a60m,
        'a60f',       g.a60f,
        'nonLocal',   g.non_local,
        'relCounts',  COALESCE(r.m, '{}'::jsonb),
        'natCounts',  COALESCE(n.m, '{}'::jsonb)
      ) ORDER BY g.gname),
      '[]'::jsonb
    ) AS v_groups
    FROM per_group g
    LEFT JOIN rel_per_group r ON r.gname = g.gname
    LEFT JOIN nat_per_group n ON n.gname = g.gname
  )
  SELECT jsonb_build_object(
    'groupKey',         (SELECT v_group_key FROM vars),
    'totalStats',       (SELECT v_total FROM total_stats),
    'groupStats',       (SELECT v_groups FROM group_stats),
    'allReligions',     (SELECT keys FROM rel_total),
    'allNationalities', (SELECT keys FROM nat_total),
    'allOccupations',   (SELECT keys FROM occ_total)
  );
$$;

REVOKE ALL ON FUNCTION public.stats_breakdown(text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stats_breakdown(text, text, text, text, text) TO authenticated;
