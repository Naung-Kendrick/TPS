-- ═══════════════════════════════════════════════════════════════════════════
-- TPS — Eliminate 7s statement timeout on stats_breakdown (37K+ rows)
--
-- Root cause identified via EXPLAIN (ANALYZE, BUFFERS) on 37,178 rows:
--   1. `parse_myanmar_date(text)` was PL/pgSQL with `BEGIN ... EXCEPTION`,
--      which creates a Postgres subtransaction savepoint per row (~5-6s on
--      37K rows). Replacing it with pure SQL + `make_date` with calendar
--      bounds eliminates subtransaction overhead (~50x faster).
--   2. `unique_people` ran `SELECT DISTINCT ON (id)` (full sort spilling
--      3,306 temp disk pages) even when `p_township` is NULL and no
--      `split_wvg` fan-out occurred.
--   3. Also sets `SET search_path = 'public'` and `SET statement_timeout = '30s'`
--      on `stats_breakdown` while keeping all `anon`/`PUBLIC` grants revoked.
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.parse_myanmar_date(d text)
RETURNS date
LANGUAGE sql
IMMUTABLE
SET search_path = 'public'
AS $$
  WITH cleaned AS (
    SELECT regexp_match(
      btrim(translate(COALESCE(d, ''), '၀၁၂၃၄၅၆၇၈၉', '0123456789')),
      '^([0-9]{1,2})[.\-]([0-9]{1,2})[.\-]([0-9]{4})$'
    ) AS m
  ),
  parts AS (
    SELECT m[1]::int AS dy, m[2]::int AS mo, m[3]::int AS yr
    FROM cleaned
    WHERE m IS NOT NULL
  )
  SELECT CASE
    WHEN yr BETWEEN 1900 AND 2100
     AND mo BETWEEN 1 AND 12
     AND dy >= 1
     AND dy <= CASE
       WHEN mo IN (1, 3, 5, 7, 8, 10, 12) THEN 31
       WHEN mo IN (4, 6, 9, 11) THEN 30
       WHEN (yr % 4 = 0 AND yr % 100 <> 0) OR (yr % 400 = 0) THEN 29
       ELSE 28
     END
    THEN make_date(yr, mo, dy)
    ELSE NULL
  END
  FROM parts;
$$;

REVOKE ALL ON FUNCTION public.parse_myanmar_date(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.parse_myanmar_date(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.stats_breakdown(
  p_district text DEFAULT NULL,
  p_township text DEFAULT NULL,
  p_ward     text DEFAULT NULL,
  p_village  text DEFAULT NULL,
  p_group    text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = 'public'
SET statement_timeout = '30s'
AS $$
DECLARE
  v_group_key text;
  v_loc_name  text;
  v_loc_kind  text;
  v_result    jsonb;
BEGIN
  v_group_key := CASE
    WHEN COALESCE(p_township, '') <> '' THEN 'wvg'
    WHEN COALESCE(p_district, '') <> '' THEN 'township'
    ELSE 'district'
  END;

  v_loc_name := COALESCE(NULLIF(p_ward, ''), NULLIF(p_village, ''), NULLIF(p_group, ''));
  v_loc_kind := CASE
    WHEN COALESCE(p_ward, '')    <> '' THEN 'ward'
    WHEN COALESCE(p_village, '') <> '' THEN 'village'
    WHEN COALESCE(p_group, '')   <> '' THEN 'group'
    ELSE NULL
  END;

  IF v_group_key <> 'wvg' THEN
    -- Fast path: district or township grouping (1 row per person; no split_wvg or DISTINCT ON sort needed)
    WITH
    expanded AS MATERIALIZED (
      SELECT
        h.household_no, h.gender, h.religious, h.nationality, h.resident_status,
        h.occupation, h.taang_land_id_no,
        COALESCE(
          EXTRACT(year FROM age(
            CASE
              WHEN d.yr BETWEEN 1900 AND 2100
               AND d.mo BETWEEN 1 AND 12
               AND d.dy >= 1
               AND d.dy <= CASE
                 WHEN d.mo IN (1, 3, 5, 7, 8, 10, 12) THEN 31
                 WHEN d.mo IN (4, 6, 9, 11) THEN 30
                 WHEN (d.yr % 4 = 0 AND d.yr % 100 <> 0) OR (d.yr % 400 = 0) THEN 29
                 ELSE 28
               END
              THEN make_date(d.yr, d.mo, d.dy)
              ELSE NULL
            END
          ))::int,
          -1
        ) AS age_yr,
        CASE WHEN v_group_key = 'township' THEN h.township ELSE h.district END AS gname
      FROM public.households h
      CROSS JOIN LATERAL (
        SELECT replace(btrim(translate(COALESCE(h.date_of_birth, ''), '၀၁၂၃၄၅၆၇၈၉', '0123456789')), '-', '.') AS s
      ) ds
      CROSS JOIN LATERAL (
        SELECT
          CASE WHEN ds.s ~ '^[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4}$' THEN split_part(ds.s, '.', 1)::int END AS dy,
          CASE WHEN ds.s ~ '^[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4}$' THEN split_part(ds.s, '.', 2)::int END AS mo,
          CASE WHEN ds.s ~ '^[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4}$' THEN split_part(ds.s, '.', 3)::int END AS yr
      ) d
      WHERE (COALESCE(p_district, '') = '' OR h.district = p_district)
        AND (COALESCE(p_township, '') = '' OR h.township = p_township)
        AND COALESCE(CASE WHEN v_group_key = 'township' THEN h.township ELSE h.district END, '') <> ''
    ),
    rel_total AS (
      SELECT
        COALESCE(jsonb_object_agg(religious, c), '{}'::jsonb) AS m,
        COALESCE(jsonb_agg(religious ORDER BY religious), '[]'::jsonb) AS keys
      FROM (
        SELECT religious, COUNT(*) c FROM expanded
        WHERE religious IS NOT NULL AND religious <> '' GROUP BY religious
      ) x
    ),
    nat_total AS (
      SELECT
        COALESCE(jsonb_object_agg(nationality, c), '{}'::jsonb) AS m,
        COALESCE(jsonb_agg(nationality ORDER BY nationality), '[]'::jsonb) AS keys
      FROM (
        SELECT nationality, COUNT(*) c FROM expanded
        WHERE nationality IS NOT NULL AND nationality <> '' GROUP BY nationality
      ) x
    ),
    occ_total AS (
      SELECT
        COALESCE(jsonb_object_agg(occupation, c), '{}'::jsonb) AS m,
        COALESCE(jsonb_agg(occupation ORDER BY occupation), '[]'::jsonb) AS keys
      FROM (
        SELECT occupation, COUNT(*) c FROM expanded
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
      FROM expanded
    ),
    per_group AS (
      SELECT
        gname,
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
          'kind',       NULL,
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
      'groupKey', v_group_key,
      'totalStats', jsonb_build_object(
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
      ),
      'groupStats',       (SELECT v_groups FROM group_stats),
      'allReligions',     (SELECT keys FROM rel_total),
      'allNationalities', (SELECT keys FROM nat_total),
      'allOccupations',   (SELECT keys FROM occ_total)
    )
    INTO v_result
    FROM total_agg t;
  ELSE
    -- Ward / Village / Group level (filtered to one township, expands comma-separated ward_village_group)
    WITH
    expanded AS MATERIALIZED (
      SELECT
        h.id, h.household_no, h.gender, h.religious, h.nationality, h.resident_status,
        h.occupation, h.taang_land_id_no,
        COALESCE(
          EXTRACT(year FROM age(
            CASE
              WHEN d.yr BETWEEN 1900 AND 2100
               AND d.mo BETWEEN 1 AND 12
               AND d.dy >= 1
               AND d.dy <= CASE
                 WHEN d.mo IN (1, 3, 5, 7, 8, 10, 12) THEN 31
                 WHEN d.mo IN (4, 6, 9, 11) THEN 30
                 WHEN (d.yr % 4 = 0 AND d.yr % 100 <> 0) OR (d.yr % 400 = 0) THEN 29
                 ELSE 28
               END
              THEN make_date(d.yr, d.mo, d.dy)
              ELSE NULL
            END
          ))::int,
          -1
        ) AS age_yr,
        s.name AS gname,
        s.kind AS gkind
      FROM public.households h
      CROSS JOIN LATERAL (
        SELECT replace(btrim(translate(COALESCE(h.date_of_birth, ''), '၀၁၂၃၄၅၆၇၈၉', '0123456789')), '-', '.') AS s
      ) ds
      CROSS JOIN LATERAL (
        SELECT
          CASE WHEN ds.s ~ '^[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4}$' THEN split_part(ds.s, '.', 1)::int END AS dy,
          CASE WHEN ds.s ~ '^[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4}$' THEN split_part(ds.s, '.', 2)::int END AS mo,
          CASE WHEN ds.s ~ '^[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4}$' THEN split_part(ds.s, '.', 3)::int END AS yr
      ) d
      CROSS JOIN LATERAL public.split_wvg(h.ward_village_group) s
      WHERE (COALESCE(p_district, '') = '' OR h.district = p_district)
        AND h.township = p_township
        AND s.name IS NOT NULL AND s.name <> ''
        AND (v_loc_name IS NULL OR (s.name = v_loc_name AND (v_loc_kind IS NULL OR s.kind = v_loc_kind)))
    ),
    unique_people AS MATERIALIZED (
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
      'groupKey', v_group_key,
      'totalStats', jsonb_build_object(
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
      ),
      'groupStats',       (SELECT v_groups FROM group_stats),
      'allReligions',     (SELECT keys FROM rel_total),
      'allNationalities', (SELECT keys FROM nat_total),
      'allOccupations',   (SELECT keys FROM occ_total)
    )
    INTO v_result
    FROM total_agg t;
  END IF;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.stats_breakdown(text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stats_breakdown(text, text, text, text, text) TO authenticated;
