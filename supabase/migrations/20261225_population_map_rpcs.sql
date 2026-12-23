-- ═══════════════════════════════════════════════════════════════════════════
-- TPS — 3-Level Interactive Population Map for the 7 Ta'ang Townships
--       Level 1: 7 Ta'ang Townships (Polygon Choropleth)
--       Level 2: Village Tracts & Towns (Polygon Choropleth)
--       Level 3: Wards & Villages (Proportional GPS CircleMarkers)
--
-- Security design (follows AGENTS.md strictly):
--   1. ZERO raw citizen PII is returned to the frontend; all counts are
--      aggregated server-side in PostgreSQL.
--   2. All 3 RPCs are `SECURITY INVOKER` (default), so existing InitPlan RLS
--      on `public.households` strictly enforces `central` / `district` /
--      `viewer` / `township` / `sub_township` scope per account.
--   3. All 3 RPCs explicitly verify `auth.uid() IS NOT NULL`,
--      `public.is_2fa_verified()`, and `public.is_user_active()`.
--   4. All functions pin `SET search_path = 'public'`, set
--      `SET statement_timeout = '30s'`, and explicitly
--      `REVOKE ALL ... FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated;`.
--   5. Adds optional nullable geo/GPS columns on `public.households` plus a
--      read-only (RLS-protected) `public.geo_village_coords` lookup table so
--      admins can maintain Village/Ward GPS points cleanly without touching
--      50,000+ citizen rows.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── 1. Optional P-Code & GPS columns on public.households ───────────────────

ALTER TABLE public.households
  ADD COLUMN IF NOT EXISTS township_pcode      text,
  ADD COLUMN IF NOT EXISTS village_tract_pcode text,
  ADD COLUMN IF NOT EXISTS village_pcode       text,
  ADD COLUMN IF NOT EXISTS lat                 double precision,
  ADD COLUMN IF NOT EXISTS lng                 double precision;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.households'::regclass
      AND conname = 'households_lat_range_check'
  ) THEN
    ALTER TABLE public.households
      ADD CONSTRAINT households_lat_range_check
      CHECK (lat IS NULL OR (lat >= -90 AND lat <= 90));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.households'::regclass
      AND conname = 'households_lng_range_check'
  ) THEN
    ALTER TABLE public.households
      ADD CONSTRAINT households_lng_range_check
      CHECK (lng IS NULL OR (lng >= -180 AND lng <= 180));
  END IF;
END$$;

CREATE INDEX IF NOT EXISTS idx_households_township_pcode
  ON public.households (township_pcode)
  WHERE township_pcode IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_households_village_tract_pcode
  ON public.households (village_tract_pcode)
  WHERE village_tract_pcode IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_households_village_pcode
  ON public.households (village_pcode)
  WHERE village_pcode IS NOT NULL;


-- ── 2. Optional Village/Ward GPS Coordinate Reference Table ─────────────────
-- Stores non-PII administrative centroid coordinates managed via SQL Editor /
-- Supabase Dashboard (service_role). Active 2FA-verified users have SELECT only.

CREATE TABLE IF NOT EXISTS public.geo_village_coords (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  taang_township text NOT NULL,
  vt_pcode       text,
  vt_name        text,
  village_pcode  text,
  village_name   text NOT NULL,
  is_ward        boolean NOT NULL DEFAULT false,
  lat            double precision NOT NULL CHECK (lat >= -90 AND lat <= 90),
  lng            double precision NOT NULL CHECK (lng >= -180 AND lng <= 180),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT geo_village_coords_unique_loc UNIQUE (taang_township, village_name)
);

CREATE INDEX IF NOT EXISTS idx_geo_village_coords_vt_pcode
  ON public.geo_village_coords (vt_pcode)
  WHERE vt_pcode IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_geo_village_coords_village_pcode
  ON public.geo_village_coords (village_pcode)
  WHERE village_pcode IS NOT NULL;

ALTER TABLE public.geo_village_coords ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.geo_village_coords FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.geo_village_coords TO authenticated;
GRANT ALL ON TABLE public.geo_village_coords TO service_role;

DROP POLICY IF EXISTS geo_village_coords_select_active_2fa ON public.geo_village_coords;
CREATE POLICY geo_village_coords_select_active_2fa
  ON public.geo_village_coords
  FOR SELECT
  TO authenticated
  USING (public.is_2fa_verified() AND public.is_user_active());


-- ── 3. Canonical 7 Ta'ang Township Name Resolvers ───────────────────────────

CREATE OR REPLACE FUNCTION public.resolve_taang_township(p_township text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = 'public'
AS $$
  SELECT CASE lower(btrim(regexp_replace(COALESCE(p_township, ''), '\s+', ' ', 'g')))
    WHEN 'နမ့်ဆန် မြို့နယ်'  THEN 'Namhsan'
    WHEN 'နမ့်ဆန်'           THEN 'Namhsan'
    WHEN 'namhsan'            THEN 'Namhsan'
    WHEN 'namhsan township'   THEN 'Namhsan'
    WHEN 'mmr015016'          THEN 'Namhsan'

    WHEN 'နမ့်ခမ်း မြို့နယ်'  THEN 'Namkham'
    WHEN 'နမ့်ခမ်း'           THEN 'Namkham'
    WHEN 'namkham'            THEN 'Namkham'
    WHEN 'namkham township'   THEN 'Namkham'
    WHEN 'namhkan'            THEN 'Namkham'
    WHEN 'nanhkan'            THEN 'Namkham'
    WHEN 'mmr015010'          THEN 'Namkham'

    WHEN 'မန်တုံ မြို့နယ်'    THEN 'Manton'
    WHEN 'မန်တုံ'             THEN 'Manton'
    WHEN 'manton'             THEN 'Manton'
    WHEN 'manton township'    THEN 'Manton'
    WHEN 'mantong'            THEN 'Manton'
    WHEN 'mmr015019'          THEN 'Manton'

    WHEN 'နမ္မတူ မြို့နယ်'    THEN 'Namtu'
    WHEN 'နမ္မတူ'             THEN 'Namtu'
    WHEN 'namtu'              THEN 'Namtu'
    WHEN 'namtu township'     THEN 'Namtu'
    WHEN 'mmr015015'          THEN 'Namtu'

    WHEN 'မိုင်းဝီး မြို့နယ်'  THEN 'Mongwee'
    WHEN 'မိုင်းဝီး'           THEN 'Mongwee'
    WHEN 'mongwee'            THEN 'Mongwee'
    WHEN 'mong wee'           THEN 'Mongwee'
    WHEN 'mongwee township'   THEN 'Mongwee'

    WHEN 'မိုင်းဘော် မြို့နယ်' THEN 'Mongbaw'
    WHEN 'မိုင်းဘော်'          THEN 'Mongbaw'
    WHEN 'mongbaw'            THEN 'Mongbaw'
    WHEN 'mong baw'           THEN 'Mongbaw'
    WHEN 'mongbaw township'   THEN 'Mongbaw'

    WHEN 'မိုင်းငေါ့ မြို့နယ်' THEN 'Mongngawt'
    WHEN 'မိုင်းငေါ့'          THEN 'Mongngawt'
    WHEN 'mongngawt'          THEN 'Mongngawt'
    WHEN 'mong ngawt'         THEN 'Mongngawt'
    WHEN 'mongngawt township' THEN 'Mongngawt'
    ELSE NULL
  END;
$$;

REVOKE ALL ON FUNCTION public.resolve_taang_township(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_taang_township(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.resolve_taang_township_mm(p_canonical text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = 'public'
AS $$
  SELECT CASE btrim(COALESCE(p_canonical, ''))
    WHEN 'Namhsan'   THEN 'နမ့်ဆန် မြို့နယ်'
    WHEN 'Namkham'   THEN 'နမ့်ခမ်း မြို့နယ်'
    WHEN 'Manton'    THEN 'မန်တုံ မြို့နယ်'
    WHEN 'Namtu'     THEN 'နမ္မတူ မြို့နယ်'
    WHEN 'Mongwee'   THEN 'မိုင်းဝီး မြို့နယ်'
    WHEN 'Mongbaw'   THEN 'မိုင်းဘော် မြို့နယ်'
    WHEN 'Mongngawt' THEN 'မိုင်းငေါ့ မြို့နယ်'
    ELSE btrim(COALESCE(p_canonical, ''))
  END;
$$;

REVOKE ALL ON FUNCTION public.resolve_taang_township_mm(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_taang_township_mm(text) TO authenticated;


-- ── 4. RPC 1 (Level 1): Aggregated Population by 7 Ta'ang Townships ─────────

CREATE OR REPLACE FUNCTION public.get_population_by_taang_township()
RETURNS TABLE(
  township_name    text,
  township_name_mm text,
  total_population bigint,
  male_count       bigint,
  female_count     bigint,
  household_count  bigint
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = 'public'
SET statement_timeout = '30s'
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_2fa_verified() OR NOT public.is_user_active() THEN
    RAISE EXCEPTION 'Unauthorized: active 2FA session required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH scoped AS (
    SELECT
      COALESCE(
        public.resolve_taang_township(h.township),
        public.resolve_taang_township(h.township_pcode),
        btrim(h.township)
      ) AS canonical_ts,
      btrim(h.township) AS raw_ts,
      h.district,
      h.township,
      h.ward_village_group,
      h.household_no,
      h.gender
    FROM public.households h
    WHERE COALESCE(btrim(h.township), '') <> ''
       OR COALESCE(btrim(h.township_pcode), '') <> ''
  )
  SELECT
    s.canonical_ts AS township_name,
    COALESCE(
      NULLIF(public.resolve_taang_township_mm(s.canonical_ts), s.canonical_ts),
      MIN(NULLIF(s.raw_ts, ''))
    ) AS township_name_mm,
    COUNT(*)::bigint AS total_population,
    COUNT(*) FILTER (WHERE s.gender IN ('ကျား', 'က'))::bigint AS male_count,
    COUNT(*) FILTER (WHERE s.gender = 'မ')::bigint AS female_count,
    COUNT(DISTINCT (s.district, s.township, s.ward_village_group, s.household_no))
      FILTER (WHERE COALESCE(btrim(s.household_no), '') <> '')::bigint AS household_count
  FROM scoped s
  GROUP BY s.canonical_ts
  ORDER BY total_population DESC, township_name ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_population_by_taang_township() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_population_by_taang_township() TO authenticated;


-- ── 5. RPC 2 (Level 2): Aggregated Population by Village Tract / Town ───────
-- Drop any previous overload signature before creating the 3-level signature.

DROP FUNCTION IF EXISTS public.get_population_by_village_tract(text);

CREATE OR REPLACE FUNCTION public.get_population_by_village_tract(
  p_township_name text
)
RETURNS TABLE(
  vt_pcode         text,
  vt_name          text,
  is_town          boolean,
  total_population bigint,
  male_count       bigint,
  female_count     bigint,
  household_count  bigint
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = 'public'
SET statement_timeout = '30s'
AS $$
DECLARE
  v_input     text;
  v_canonical text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_2fa_verified() OR NOT public.is_user_active() THEN
    RAISE EXCEPTION 'Unauthorized: active 2FA session required' USING ERRCODE = '42501';
  END IF;

  v_input := btrim(COALESCE(p_township_name, ''));
  IF v_input = '' OR char_length(v_input) > 120 THEN
    RAISE EXCEPTION 'Invalid p_township_name parameter' USING ERRCODE = '22023';
  END IF;

  v_canonical := COALESCE(public.resolve_taang_township(v_input), v_input);

  RETURN QUERY
  WITH matched_rows AS (
    SELECT
      h.id,
      h.district,
      h.township,
      h.ward_village_group,
      h.household_no,
      h.gender,
      NULLIF(btrim(h.village_tract_pcode), '') AS raw_vt_pcode
    FROM public.households h
    WHERE COALESCE(
            public.resolve_taang_township(h.township),
            public.resolve_taang_township(h.township_pcode),
            btrim(h.township)
          ) = v_canonical
       OR btrim(COALESCE(h.township, '')) = v_input
  ),
  -- Classify each person into ONE Village Tract (rural `group`) or `Town` (urban `ward`)
  -- so rural village+group rows are never double-counted and urban wards roll up under Town.
  classified AS (
    SELECT
      m.id,
      m.district,
      m.township,
      m.ward_village_group,
      m.household_no,
      m.gender,
      CASE
        WHEN m.raw_vt_pcode IS NOT NULL THEN m.raw_vt_pcode
        WHEN grp.name IS NOT NULL       THEN 'VT:' || v_canonical || ':' || grp.name
        WHEN wrd.name IS NOT NULL       THEN 'TOWN:' || v_canonical
        WHEN vlg.name IS NOT NULL       THEN 'VT:' || v_canonical || ':' || vlg.name
        ELSE 'VT:' || v_canonical || ':Unassigned'
      END AS resolved_vt_pcode,
      CASE
        WHEN grp.name IS NOT NULL THEN grp.name
        WHEN wrd.name IS NOT NULL THEN v_canonical || ' Town (မြို့ပေါ်ရပ်ကွက်များ)'
        WHEN vlg.name IS NOT NULL THEN vlg.name
        ELSE COALESCE(NULLIF(btrim(m.ward_village_group), ''), 'Unassigned')
      END AS resolved_vt_name,
      (grp.name IS NULL AND wrd.name IS NOT NULL) AS resolved_is_town
    FROM matched_rows m
    LEFT JOIN LATERAL (
      SELECT s.name FROM public.split_wvg(m.ward_village_group) s
      WHERE s.kind = 'group' AND COALESCE(s.name, '') <> ''
      ORDER BY s.name LIMIT 1
    ) grp ON TRUE
    LEFT JOIN LATERAL (
      SELECT s.name FROM public.split_wvg(m.ward_village_group) s
      WHERE s.kind = 'ward' AND COALESCE(s.name, '') <> ''
      ORDER BY s.name LIMIT 1
    ) wrd ON grp.name IS NULL
    LEFT JOIN LATERAL (
      SELECT s.name FROM public.split_wvg(m.ward_village_group) s
      WHERE s.kind = 'village' AND COALESCE(s.name, '') <> ''
      ORDER BY s.name LIMIT 1
    ) vlg ON grp.name IS NULL AND wrd.name IS NULL
  )
  SELECT
    c.resolved_vt_pcode AS vt_pcode,
    MIN(c.resolved_vt_name) AS vt_name,
    BOOL_OR(c.resolved_is_town) AS is_town,
    COUNT(*)::bigint AS total_population,
    COUNT(*) FILTER (WHERE c.gender IN ('ကျား', 'က'))::bigint AS male_count,
    COUNT(*) FILTER (WHERE c.gender = 'မ')::bigint AS female_count,
    COUNT(DISTINCT (c.district, c.township, c.ward_village_group, c.household_no))
      FILTER (WHERE COALESCE(btrim(c.household_no), '') <> '')::bigint AS household_count
  FROM classified c
  GROUP BY c.resolved_vt_pcode
  ORDER BY total_population DESC, vt_name ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_population_by_village_tract(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_population_by_village_tract(text) TO authenticated;


-- ── 6. RPC 3 (Level 3): Aggregated Population by Village / Ward + GPS ───────

CREATE OR REPLACE FUNCTION public.get_population_by_village_ward(
  p_vt_pcode text
)
RETURNS TABLE(
  village_pcode    text,
  village_name     text,
  is_ward          boolean,
  lat              double precision,
  lng              double precision,
  total_population bigint,
  male_count       bigint,
  female_count     bigint,
  household_count  bigint
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = 'public'
SET statement_timeout = '30s'
AS $$
DECLARE
  v_code       text;
  v_town_ts    text := NULL;
  v_group_ts   text := NULL;
  v_group_name text := NULL;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_2fa_verified() OR NOT public.is_user_active() THEN
    RAISE EXCEPTION 'Unauthorized: active 2FA session required' USING ERRCODE = '42501';
  END IF;

  v_code := btrim(COALESCE(p_vt_pcode, ''));
  IF v_code = '' OR char_length(v_code) > 200 THEN
    RAISE EXCEPTION 'Invalid p_vt_pcode parameter' USING ERRCODE = '22023';
  END IF;

  -- Parse synthetic keys generated by get_population_by_village_tract:
  --   1) 'TOWN:<CanonicalTownship>'
  --   2) 'VT:<CanonicalTownship>:<GroupName>'
  --   3) Real MIMU VT_PCODE (e.g. 'MMR015015007') or raw Myanmar group name
  IF v_code LIKE 'TOWN:%' THEN
    v_town_ts := substring(v_code FROM 6);
  ELSIF v_code LIKE 'VT:%:%' THEN
    v_group_ts := split_part(v_code, ':', 2);
    v_group_name := substring(v_code FROM (4 + char_length(v_group_ts) + 1));
  END IF;

  RETURN QUERY
  WITH matched_rows AS (
    SELECT
      h.id,
      COALESCE(
        public.resolve_taang_township(h.township),
        public.resolve_taang_township(h.township_pcode),
        btrim(h.township)
      ) AS canonical_ts,
      h.district,
      h.township,
      h.ward_village_group,
      h.household_no,
      h.gender,
      NULLIF(btrim(h.village_pcode), '') AS raw_v_pcode,
      h.lat AS row_lat,
      h.lng AS row_lng
    FROM public.households h
    WHERE (
      CASE
        WHEN v_town_ts IS NOT NULL THEN
          COALESCE(
            public.resolve_taang_township(h.township),
            public.resolve_taang_township(h.township_pcode),
            btrim(h.township)
          ) = v_town_ts
          AND EXISTS (
            SELECT 1 FROM public.split_wvg(h.ward_village_group) s
            WHERE s.kind = 'ward' AND COALESCE(s.name, '') <> ''
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.split_wvg(h.ward_village_group) s
            WHERE s.kind = 'group' AND COALESCE(s.name, '') <> ''
          )
        WHEN v_group_ts IS NOT NULL AND v_group_name IS NOT NULL THEN
          COALESCE(
            public.resolve_taang_township(h.township),
            public.resolve_taang_township(h.township_pcode),
            btrim(h.township)
          ) = v_group_ts
          AND (
            EXISTS (
              SELECT 1 FROM public.split_wvg(h.ward_village_group) s
              WHERE s.name = v_group_name
            )
            OR (v_group_name = 'Unassigned' AND COALESCE(btrim(h.ward_village_group), '') = '')
          )
        ELSE
          btrim(COALESCE(h.village_tract_pcode, '')) = v_code
          OR EXISTS (
            SELECT 1 FROM public.split_wvg(h.ward_village_group) s
            WHERE s.name = v_code
          )
      END
    )
  ),
  extracted AS (
    SELECT
      m.canonical_ts,
      m.district,
      m.township,
      m.ward_village_group,
      m.household_no,
      m.gender,
      m.raw_v_pcode,
      m.row_lat,
      m.row_lng,
      COALESCE(
        wrd.name,
        vlg.name,
        grp.name,
        NULLIF(btrim(m.ward_village_group), ''),
        'Unassigned'
      ) AS loc_name,
      (wrd.name IS NOT NULL) AS loc_is_ward
    FROM matched_rows m
    LEFT JOIN LATERAL (
      SELECT s.name FROM public.split_wvg(m.ward_village_group) s
      WHERE s.kind = 'ward' AND COALESCE(s.name, '') <> ''
      ORDER BY s.name LIMIT 1
    ) wrd ON TRUE
    LEFT JOIN LATERAL (
      SELECT s.name FROM public.split_wvg(m.ward_village_group) s
      WHERE s.kind = 'village' AND COALESCE(s.name, '') <> ''
      ORDER BY s.name LIMIT 1
    ) vlg ON wrd.name IS NULL
    LEFT JOIN LATERAL (
      SELECT s.name FROM public.split_wvg(m.ward_village_group) s
      WHERE s.kind = 'group' AND COALESCE(s.name, '') <> ''
      ORDER BY s.name LIMIT 1
    ) grp ON wrd.name IS NULL AND vlg.name IS NULL
  ),
  grouped AS (
    SELECT
      COALESCE(e.raw_v_pcode, 'VLG:' || e.canonical_ts || ':' || e.loc_name) AS v_code_out,
      e.canonical_ts,
      MIN(e.loc_name) AS v_name_out,
      BOOL_OR(e.loc_is_ward) AS v_is_ward,
      AVG(e.row_lat) FILTER (WHERE e.row_lat IS NOT NULL AND e.row_lng IS NOT NULL) AS avg_lat,
      AVG(e.row_lng) FILTER (WHERE e.row_lat IS NOT NULL AND e.row_lng IS NOT NULL) AS avg_lng,
      COUNT(*)::bigint AS total_pop,
      COUNT(*) FILTER (WHERE e.gender IN ('ကျား', 'က'))::bigint AS male_cnt,
      COUNT(*) FILTER (WHERE e.gender = 'မ')::bigint AS female_cnt,
      COUNT(DISTINCT (e.district, e.township, e.ward_village_group, e.household_no))
        FILTER (WHERE COALESCE(btrim(e.household_no), '') <> '')::bigint AS hh_cnt
    FROM extracted e
    GROUP BY COALESCE(e.raw_v_pcode, 'VLG:' || e.canonical_ts || ':' || e.loc_name), e.canonical_ts
  )
  SELECT
    g.v_code_out AS village_pcode,
    g.v_name_out AS village_name,
    COALESCE(gc.is_ward, g.v_is_ward) AS is_ward,
    COALESCE(g.avg_lat, gc.lat) AS lat,
    COALESCE(g.avg_lng, gc.lng) AS lng,
    g.total_pop AS total_population,
    g.male_cnt AS male_count,
    g.female_cnt AS female_count,
    g.hh_cnt AS household_count
  FROM grouped g
  LEFT JOIN public.geo_village_coords gc
    ON (gc.village_pcode IS NOT NULL AND gc.village_pcode = g.v_code_out)
    OR (gc.taang_township = g.canonical_ts AND gc.village_name = g.v_name_out)
  ORDER BY g.total_pop DESC, g.v_name_out ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_population_by_village_ward(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_population_by_village_ward(text) TO authenticated;
