-- ═══════════════════════════════════════════════════════════════════════════
-- TPS — Align Age-60 Boundary, Finer Functional Age Bands, Smart Card ID
--       Counts by Age Band, and Standard 5-Year Age Pyramid Cohorts
--
-- Base:
--   Built on `supabase/migrations/20260609_fix_household_composite_key_counts.sql`
--   (NOT `20260607`) so all later live improvements are preserved:
--     - `20260607`: Smart Card by nationality (`withIdMale`, `withIdFemale`,
--       `natIdCounts`, `natIdMaleCounts`, `natIdFemaleCounts`)
--     - `20260608`: 7-arg submission-date filters (`p_year`, `p_half`)
--     - `20260609`: Composite household key
--       `COUNT(DISTINCT (district, township, ward_village_group, household_no))`
--
-- Changes applied identically in BOTH execution paths (fast path & wvg path)
-- and in both `total_agg` and `per_group` where applicable:
--   1. Align age-60 boundary across Summary Table (1) and Functional Age Groups:
--        - `b1660m` / `b1660f`: `age_yr >= 16 AND age_yr <= 59` (was `<= 60`)
--        - `a60m`   / `a60f`:   `age_yr >= 60` (was `> 60`)
--   2. Add finer functional adult & senior bands (existing keys preserved):
--        - `ag26_44m/f` (26–44), `ag45_59m/f` (45–59)
--        - `ag60_74m/f` (60–74), `ag75pm/f`   (75+)
--   3. Add `totalStats.ageIdCounts` (male/female `has_id` per band):
--        `0_4`, `5_13`, `14_17`, `18_25`, `26_44`, `45_59`, `26_59`,
--        `60_74`, `75p`, `60p`
--   4. Add `totalStats.pyramid5yr` (16 standard 5-year cohorts: `0–4` .. `75+`)
--      aggregated in a single pass over the materialized CTE (no extra table scan).
--
-- Security:
--   - `SECURITY INVOKER` (default — enforces existing InitPlan RLS on `households`)
--   - `SET search_path = 'public'`
--   - `SET statement_timeout = '30s'`
--   - `REVOKE ALL ... FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated;`
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.stats_breakdown(
  p_district text DEFAULT NULL,
  p_township text DEFAULT NULL,
  p_ward     text DEFAULT NULL,
  p_village  text DEFAULT NULL,
  p_group    text DEFAULT NULL,
  p_year     int  DEFAULT NULL,
  p_half     text DEFAULT NULL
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
  v_half      text;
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

  v_half := CASE
    WHEN upper(COALESCE(p_half, '')) IN ('H1', 'H2') THEN upper(p_half)
    ELSE NULL
  END;

  IF v_group_key <> 'wvg' THEN
    -- Fast path: district or township grouping (1 row per person; no split_wvg or DISTINCT ON sort needed)
    WITH
    expanded AS MATERIALIZED (
      SELECT
        h.district, h.township, h.ward_village_group,
        h.household_no, h.gender, h.religious, h.nationality, h.resident_status,
        h.occupation,
        (
          h.taang_land_id_no IS NOT NULL
          AND btrim(h.taang_land_id_no) <> ''
          AND btrim(h.taang_land_id_no) NOT IN ('-', '—', 'N/A', 'NA', 'မရှိ')
        ) AS has_id,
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
        SELECT
          replace(btrim(translate(COALESCE(h.date_of_birth, ''), '၀၁၂၃၄၅၆၇၈၉', '0123456789')), '-', '.') AS s,
          CASE
            WHEN p_year IS NULL AND v_half IS NULL THEN NULL
            ELSE regexp_replace(btrim(translate(COALESCE(h.submission_date, ''), '၀၁၂၃၄၅၆၇၈၉', '0123456789')), '[/-]', '.', 'g')
          END AS sub_s
      ) ds
      CROSS JOIN LATERAL (
        SELECT
          CASE WHEN ds.s ~ '^[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4}$' THEN split_part(ds.s, '.', 1)::int END AS dy,
          CASE WHEN ds.s ~ '^[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4}$' THEN split_part(ds.s, '.', 2)::int END AS mo,
          CASE WHEN ds.s ~ '^[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4}$' THEN split_part(ds.s, '.', 3)::int END AS yr,
          CASE
            WHEN ds.sub_s IS NULL THEN NULL
            WHEN ds.sub_s ~ '^[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4}$' THEN split_part(ds.sub_s, '.', 3)::int
            WHEN ds.sub_s ~ '^[0-9]{4}\.[0-9]{1,2}\.[0-9]{1,2}$' THEN split_part(ds.sub_s, '.', 1)::int
            ELSE NULL
          END AS sub_yr,
          CASE
            WHEN ds.sub_s IS NULL THEN NULL
            WHEN ds.sub_s ~ '^[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4}$' THEN split_part(ds.sub_s, '.', 2)::int
            WHEN ds.sub_s ~ '^[0-9]{4}\.[0-9]{1,2}\.[0-9]{1,2}$' THEN split_part(ds.sub_s, '.', 2)::int
            ELSE NULL
          END AS sub_mo
      ) d
      WHERE (COALESCE(p_district, '') = '' OR h.district = p_district)
        AND (COALESCE(p_township, '') = '' OR h.township = p_township)
        AND COALESCE(CASE WHEN v_group_key = 'township' THEN h.township ELSE h.district END, '') <> ''
        AND (p_year IS NULL OR d.sub_yr = p_year)
        AND (
          v_half IS NULL
          OR (v_half = 'H1' AND d.sub_mo BETWEEN 1 AND 6)
          OR (v_half = 'H2' AND d.sub_mo BETWEEN 7 AND 12)
        )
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
        COALESCE(jsonb_agg(nationality ORDER BY nationality), '[]'::jsonb) AS keys,
        COALESCE(jsonb_object_agg(nationality, cid) FILTER (WHERE cid > 0), '{}'::jsonb) AS id_m,
        COALESCE(jsonb_object_agg(nationality, cid_m) FILTER (WHERE cid_m > 0), '{}'::jsonb) AS id_male,
        COALESCE(jsonb_object_agg(nationality, cid_f) FILTER (WHERE cid_f > 0), '{}'::jsonb) AS id_female
      FROM (
        SELECT
          nationality,
          COUNT(*) AS c,
          COUNT(*) FILTER (WHERE has_id) AS cid,
          COUNT(*) FILTER (WHERE has_id AND gender IN ('ကျား','က')) AS cid_m,
          COUNT(*) FILTER (WHERE has_id AND gender = 'မ') AS cid_f
        FROM expanded
        WHERE nationality IS NOT NULL AND nationality <> ''
        GROUP BY nationality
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
    pyramid_5yr AS (
      SELECT jsonb_agg(
        jsonb_build_object(
          'label', CASE WHEN b.bucket = 15 THEN '75+' ELSE (b.bucket * 5)::text || '–' || (b.bucket * 5 + 4)::text END,
          'm',     COALESCE(a.m, 0),
          'f',     COALESCE(a.f, 0),
          'idM',   COALESCE(a.id_m, 0),
          'idF',   COALESCE(a.id_f, 0)
        ) ORDER BY b.bucket
      ) AS arr
      FROM generate_series(0, 15) AS b(bucket)
      LEFT JOIN (
        SELECT
          LEAST(age_yr / 5, 15) AS bucket,
          COUNT(*) FILTER (WHERE gender IN ('ကျား','က')) AS m,
          COUNT(*) FILTER (WHERE gender = 'မ') AS f,
          COUNT(*) FILTER (WHERE has_id AND gender IN ('ကျား','က')) AS id_m,
          COUNT(*) FILTER (WHERE has_id AND gender = 'မ') AS id_f
        FROM expanded
        WHERE age_yr >= 0
        GROUP BY LEAST(age_yr / 5, 15)
      ) a ON a.bucket = b.bucket
    ),
    total_agg AS (
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE gender IN ('ကျား','က')) AS male,
        COUNT(*) FILTER (WHERE gender = 'မ') AS female,
        COUNT(DISTINCT (district, township, ward_village_group, household_no)) FILTER (WHERE COALESCE(household_no, '') <> '') AS households,
        COUNT(*) FILTER (WHERE age_yr >= 0 AND age_yr < 16 AND gender IN ('ကျား','က')) AS u16m,
        COUNT(*) FILTER (WHERE age_yr >= 0 AND age_yr < 16 AND gender = 'မ') AS u16f,
        COUNT(*) FILTER (WHERE age_yr >= 16 AND age_yr <= 59 AND gender IN ('ကျား','က')) AS b1660m,
        COUNT(*) FILTER (WHERE age_yr >= 16 AND age_yr <= 59 AND gender = 'မ') AS b1660f,
        COUNT(*) FILTER (WHERE age_yr >= 60 AND gender IN ('ကျား','က')) AS a60m,
        COUNT(*) FILTER (WHERE age_yr >= 60 AND gender = 'မ') AS a60f,
        COUNT(*) FILTER (WHERE age_yr < 0) AS unknown_age,
        COUNT(*) FILTER (WHERE resident_status = 'ပြည်နယ်ခြားသား') AS non_local,
        COUNT(*) FILTER (WHERE has_id) AS with_id,
        COUNT(*) FILTER (WHERE has_id AND gender IN ('ကျား','က')) AS with_id_m,
        COUNT(*) FILTER (WHERE has_id AND gender = 'မ') AS with_id_f,
        -- Functional age bands (backward-compatible + split adult/senior bands)
        COUNT(*) FILTER (WHERE age_yr >= 0  AND age_yr <= 4  AND gender IN ('ကျား','က')) AS ag0_4m,
        COUNT(*) FILTER (WHERE age_yr >= 0  AND age_yr <= 4  AND gender = 'မ') AS ag0_4f,
        COUNT(*) FILTER (WHERE age_yr >= 5  AND age_yr <= 13 AND gender IN ('ကျား','က')) AS ag5_13m,
        COUNT(*) FILTER (WHERE age_yr >= 5  AND age_yr <= 13 AND gender = 'မ') AS ag5_13f,
        COUNT(*) FILTER (WHERE age_yr >= 14 AND age_yr <= 17 AND gender IN ('ကျား','က')) AS ag14_17m,
        COUNT(*) FILTER (WHERE age_yr >= 14 AND age_yr <= 17 AND gender = 'မ') AS ag14_17f,
        COUNT(*) FILTER (WHERE age_yr >= 18 AND age_yr <= 25 AND gender IN ('ကျား','က')) AS ag18_25m,
        COUNT(*) FILTER (WHERE age_yr >= 18 AND age_yr <= 25 AND gender = 'မ') AS ag18_25f,
        COUNT(*) FILTER (WHERE age_yr >= 26 AND age_yr <= 44 AND gender IN ('ကျား','က')) AS ag26_44m,
        COUNT(*) FILTER (WHERE age_yr >= 26 AND age_yr <= 44 AND gender = 'မ') AS ag26_44f,
        COUNT(*) FILTER (WHERE age_yr >= 45 AND age_yr <= 59 AND gender IN ('ကျား','က')) AS ag45_59m,
        COUNT(*) FILTER (WHERE age_yr >= 45 AND age_yr <= 59 AND gender = 'မ') AS ag45_59f,
        COUNT(*) FILTER (WHERE age_yr >= 26 AND age_yr <= 59 AND gender IN ('ကျား','က')) AS ag26_59m,
        COUNT(*) FILTER (WHERE age_yr >= 26 AND age_yr <= 59 AND gender = 'မ') AS ag26_59f,
        COUNT(*) FILTER (WHERE age_yr >= 60 AND age_yr <= 74 AND gender IN ('ကျား','က')) AS ag60_74m,
        COUNT(*) FILTER (WHERE age_yr >= 60 AND age_yr <= 74 AND gender = 'မ') AS ag60_74f,
        COUNT(*) FILTER (WHERE age_yr >= 75 AND gender IN ('ကျား','က')) AS ag75pm,
        COUNT(*) FILTER (WHERE age_yr >= 75 AND gender = 'မ') AS ag75pf,
        COUNT(*) FILTER (WHERE age_yr >= 60 AND gender IN ('ကျား','က')) AS ag60pm,
        COUNT(*) FILTER (WHERE age_yr >= 60 AND gender = 'မ') AS ag60pf,
        -- Smart Card (has_id) counts per functional age band
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 0  AND age_yr <= 4  AND gender IN ('ကျား','က')) AS id_0_4m,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 0  AND age_yr <= 4  AND gender = 'မ') AS id_0_4f,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 5  AND age_yr <= 13 AND gender IN ('ကျား','က')) AS id_5_13m,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 5  AND age_yr <= 13 AND gender = 'မ') AS id_5_13f,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 14 AND age_yr <= 17 AND gender IN ('ကျား','က')) AS id_14_17m,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 14 AND age_yr <= 17 AND gender = 'မ') AS id_14_17f,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 18 AND age_yr <= 25 AND gender IN ('ကျား','က')) AS id_18_25m,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 18 AND age_yr <= 25 AND gender = 'မ') AS id_18_25f,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 26 AND age_yr <= 44 AND gender IN ('ကျား','က')) AS id_26_44m,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 26 AND age_yr <= 44 AND gender = 'မ') AS id_26_44f,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 45 AND age_yr <= 59 AND gender IN ('ကျား','က')) AS id_45_59m,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 45 AND age_yr <= 59 AND gender = 'မ') AS id_45_59f,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 26 AND age_yr <= 59 AND gender IN ('ကျား','က')) AS id_26_59m,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 26 AND age_yr <= 59 AND gender = 'မ') AS id_26_59f,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 60 AND age_yr <= 74 AND gender IN ('ကျား','က')) AS id_60_74m,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 60 AND age_yr <= 74 AND gender = 'မ') AS id_60_74f,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 75 AND gender IN ('ကျား','က')) AS id_75pm,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 75 AND gender = 'မ') AS id_75pf,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 60 AND gender IN ('ကျား','က')) AS id_60pm,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 60 AND gender = 'မ') AS id_60pf
      FROM expanded
    ),
    per_group AS (
      SELECT
        gname,
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE gender IN ('ကျား','က')) AS male,
        COUNT(*) FILTER (WHERE gender = 'မ') AS female,
        COUNT(DISTINCT (district, township, ward_village_group, household_no)) FILTER (WHERE COALESCE(household_no, '') <> '') AS households,
        COUNT(*) FILTER (WHERE age_yr >= 0 AND age_yr < 16 AND gender IN ('ကျား','က')) AS u16m,
        COUNT(*) FILTER (WHERE age_yr >= 0 AND age_yr < 16 AND gender = 'မ') AS u16f,
        COUNT(*) FILTER (WHERE age_yr >= 16 AND age_yr <= 59 AND gender IN ('ကျား','က')) AS b1660m,
        COUNT(*) FILTER (WHERE age_yr >= 16 AND age_yr <= 59 AND gender = 'မ') AS b1660f,
        COUNT(*) FILTER (WHERE age_yr >= 60 AND gender IN ('ကျား','က')) AS a60m,
        COUNT(*) FILTER (WHERE age_yr >= 60 AND gender = 'မ') AS a60f,
        COUNT(*) FILTER (WHERE resident_status = 'ပြည်နယ်ခြားသား') AS non_local,
        COUNT(*) FILTER (WHERE has_id) AS with_id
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
          'withId',     g.with_id,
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
        'total',             t.total,
        'male',              t.male,
        'female',            t.female,
        'households',        t.households,
        'u16m',              t.u16m,
        'u16f',              t.u16f,
        'b1660m',            t.b1660m,
        'b1660f',            t.b1660f,
        'a60m',              t.a60m,
        'a60f',              t.a60f,
        'unknownAge',        t.unknown_age,
        'nonLocal',          t.non_local,
        'withId',            t.with_id,
        'withIdMale',        t.with_id_m,
        'withIdFemale',      t.with_id_f,
        'relCounts',         (SELECT m FROM rel_total),
        'natCounts',         (SELECT m FROM nat_total),
        'natIdCounts',       (SELECT id_m FROM nat_total),
        'natIdMaleCounts',   (SELECT id_male FROM nat_total),
        'natIdFemaleCounts', (SELECT id_female FROM nat_total),
        'occCounts',         (SELECT m FROM occ_total),
        'ag0_4m',            t.ag0_4m,
        'ag0_4f',            t.ag0_4f,
        'ag5_13m',           t.ag5_13m,
        'ag5_13f',           t.ag5_13f,
        'ag14_17m',          t.ag14_17m,
        'ag14_17f',          t.ag14_17f,
        'ag18_25m',          t.ag18_25m,
        'ag18_25f',          t.ag18_25f,
        'ag26_44m',          t.ag26_44m,
        'ag26_44f',          t.ag26_44f,
        'ag45_59m',          t.ag45_59m,
        'ag45_59f',          t.ag45_59f,
        'ag26_59m',          t.ag26_59m,
        'ag26_59f',          t.ag26_59f,
        'ag60_74m',          t.ag60_74m,
        'ag60_74f',          t.ag60_74f,
        'ag75pm',            t.ag75pm,
        'ag75pf',            t.ag75pf,
        'ag60pm',            t.ag60pm,
        'ag60pf',            t.ag60pf,
        'ageIdCounts',       jsonb_build_object(
          '0_4',   jsonb_build_object('m', t.id_0_4m,   'f', t.id_0_4f),
          '5_13',  jsonb_build_object('m', t.id_5_13m,  'f', t.id_5_13f),
          '14_17', jsonb_build_object('m', t.id_14_17m, 'f', t.id_14_17f),
          '18_25', jsonb_build_object('m', t.id_18_25m, 'f', t.id_18_25f),
          '26_44', jsonb_build_object('m', t.id_26_44m, 'f', t.id_26_44f),
          '45_59', jsonb_build_object('m', t.id_45_59m, 'f', t.id_45_59f),
          '26_59', jsonb_build_object('m', t.id_26_59m, 'f', t.id_26_59f),
          '60_74', jsonb_build_object('m', t.id_60_74m, 'f', t.id_60_74f),
          '75p',   jsonb_build_object('m', t.id_75pm,   'f', t.id_75pf),
          '60p',   jsonb_build_object('m', t.id_60pm,   'f', t.id_60pf)
        ),
        'pyramid5yr',        COALESCE((SELECT arr FROM pyramid_5yr), '[]'::jsonb)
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
        h.id, h.district, h.township, h.ward_village_group,
        h.household_no, h.gender, h.religious, h.nationality, h.resident_status,
        h.occupation,
        (
          h.taang_land_id_no IS NOT NULL
          AND btrim(h.taang_land_id_no) <> ''
          AND btrim(h.taang_land_id_no) NOT IN ('-', '—', 'N/A', 'NA', 'မရှိ')
        ) AS has_id,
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
        SELECT
          replace(btrim(translate(COALESCE(h.date_of_birth, ''), '၀၁၂၃၄၅၆၇၈၉', '0123456789')), '-', '.') AS s,
          CASE
            WHEN p_year IS NULL AND v_half IS NULL THEN NULL
            ELSE regexp_replace(btrim(translate(COALESCE(h.submission_date, ''), '၀၁၂၃၄၅၆၇၈၉', '0123456789')), '[/-]', '.', 'g')
          END AS sub_s
      ) ds
      CROSS JOIN LATERAL (
        SELECT
          CASE WHEN ds.s ~ '^[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4}$' THEN split_part(ds.s, '.', 1)::int END AS dy,
          CASE WHEN ds.s ~ '^[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4}$' THEN split_part(ds.s, '.', 2)::int END AS mo,
          CASE WHEN ds.s ~ '^[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4}$' THEN split_part(ds.s, '.', 3)::int END AS yr,
          CASE
            WHEN ds.sub_s IS NULL THEN NULL
            WHEN ds.sub_s ~ '^[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4}$' THEN split_part(ds.sub_s, '.', 3)::int
            WHEN ds.sub_s ~ '^[0-9]{4}\.[0-9]{1,2}\.[0-9]{1,2}$' THEN split_part(ds.sub_s, '.', 1)::int
            ELSE NULL
          END AS sub_yr,
          CASE
            WHEN ds.sub_s IS NULL THEN NULL
            WHEN ds.sub_s ~ '^[0-9]{1,2}\.[0-9]{1,2}\.[0-9]{4}$' THEN split_part(ds.sub_s, '.', 2)::int
            WHEN ds.sub_s ~ '^[0-9]{4}\.[0-9]{1,2}\.[0-9]{1,2}$' THEN split_part(ds.sub_s, '.', 2)::int
            ELSE NULL
          END AS sub_mo
      ) d
      CROSS JOIN LATERAL public.split_wvg(h.ward_village_group) s
      WHERE (COALESCE(p_district, '') = '' OR h.district = p_district)
        AND h.township = p_township
        AND s.name IS NOT NULL AND s.name <> ''
        AND (v_loc_name IS NULL OR (s.name = v_loc_name AND (v_loc_kind IS NULL OR s.kind = v_loc_kind)))
        AND (p_year IS NULL OR d.sub_yr = p_year)
        AND (
          v_half IS NULL
          OR (v_half = 'H1' AND d.sub_mo BETWEEN 1 AND 6)
          OR (v_half = 'H2' AND d.sub_mo BETWEEN 7 AND 12)
        )
    ),
    unique_people AS MATERIALIZED (
      SELECT DISTINCT ON (id)
        id, district, township, ward_village_group,
        household_no, gender, religious, nationality, resident_status,
        occupation, has_id, age_yr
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
        COALESCE(jsonb_agg(nationality ORDER BY nationality), '[]'::jsonb) AS keys,
        COALESCE(jsonb_object_agg(nationality, cid) FILTER (WHERE cid > 0), '{}'::jsonb) AS id_m,
        COALESCE(jsonb_object_agg(nationality, cid_m) FILTER (WHERE cid_m > 0), '{}'::jsonb) AS id_male,
        COALESCE(jsonb_object_agg(nationality, cid_f) FILTER (WHERE cid_f > 0), '{}'::jsonb) AS id_female
      FROM (
        SELECT
          nationality,
          COUNT(*) AS c,
          COUNT(*) FILTER (WHERE has_id) AS cid,
          COUNT(*) FILTER (WHERE has_id AND gender IN ('ကျား','က')) AS cid_m,
          COUNT(*) FILTER (WHERE has_id AND gender = 'မ') AS cid_f
        FROM unique_people
        WHERE nationality IS NOT NULL AND nationality <> ''
        GROUP BY nationality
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
    pyramid_5yr AS (
      SELECT jsonb_agg(
        jsonb_build_object(
          'label', CASE WHEN b.bucket = 15 THEN '75+' ELSE (b.bucket * 5)::text || '–' || (b.bucket * 5 + 4)::text END,
          'm',     COALESCE(a.m, 0),
          'f',     COALESCE(a.f, 0),
          'idM',   COALESCE(a.id_m, 0),
          'idF',   COALESCE(a.id_f, 0)
        ) ORDER BY b.bucket
      ) AS arr
      FROM generate_series(0, 15) AS b(bucket)
      LEFT JOIN (
        SELECT
          LEAST(age_yr / 5, 15) AS bucket,
          COUNT(*) FILTER (WHERE gender IN ('ကျား','က')) AS m,
          COUNT(*) FILTER (WHERE gender = 'မ') AS f,
          COUNT(*) FILTER (WHERE has_id AND gender IN ('ကျား','က')) AS id_m,
          COUNT(*) FILTER (WHERE has_id AND gender = 'မ') AS id_f
        FROM unique_people
        WHERE age_yr >= 0
        GROUP BY LEAST(age_yr / 5, 15)
      ) a ON a.bucket = b.bucket
    ),
    total_agg AS (
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE gender IN ('ကျား','က')) AS male,
        COUNT(*) FILTER (WHERE gender = 'မ') AS female,
        COUNT(DISTINCT (district, township, ward_village_group, household_no)) FILTER (WHERE COALESCE(household_no, '') <> '') AS households,
        COUNT(*) FILTER (WHERE age_yr >= 0 AND age_yr < 16 AND gender IN ('ကျား','က')) AS u16m,
        COUNT(*) FILTER (WHERE age_yr >= 0 AND age_yr < 16 AND gender = 'မ') AS u16f,
        COUNT(*) FILTER (WHERE age_yr >= 16 AND age_yr <= 59 AND gender IN ('ကျား','က')) AS b1660m,
        COUNT(*) FILTER (WHERE age_yr >= 16 AND age_yr <= 59 AND gender = 'မ') AS b1660f,
        COUNT(*) FILTER (WHERE age_yr >= 60 AND gender IN ('ကျား','က')) AS a60m,
        COUNT(*) FILTER (WHERE age_yr >= 60 AND gender = 'မ') AS a60f,
        COUNT(*) FILTER (WHERE age_yr < 0) AS unknown_age,
        COUNT(*) FILTER (WHERE resident_status = 'ပြည်နယ်ခြားသား') AS non_local,
        COUNT(*) FILTER (WHERE has_id) AS with_id,
        COUNT(*) FILTER (WHERE has_id AND gender IN ('ကျား','က')) AS with_id_m,
        COUNT(*) FILTER (WHERE has_id AND gender = 'မ') AS with_id_f,
        -- Functional age bands (backward-compatible + split adult/senior bands)
        COUNT(*) FILTER (WHERE age_yr >= 0  AND age_yr <= 4  AND gender IN ('ကျား','က')) AS ag0_4m,
        COUNT(*) FILTER (WHERE age_yr >= 0  AND age_yr <= 4  AND gender = 'မ') AS ag0_4f,
        COUNT(*) FILTER (WHERE age_yr >= 5  AND age_yr <= 13 AND gender IN ('ကျား','က')) AS ag5_13m,
        COUNT(*) FILTER (WHERE age_yr >= 5  AND age_yr <= 13 AND gender = 'မ') AS ag5_13f,
        COUNT(*) FILTER (WHERE age_yr >= 14 AND age_yr <= 17 AND gender IN ('ကျား','က')) AS ag14_17m,
        COUNT(*) FILTER (WHERE age_yr >= 14 AND age_yr <= 17 AND gender = 'မ') AS ag14_17f,
        COUNT(*) FILTER (WHERE age_yr >= 18 AND age_yr <= 25 AND gender IN ('ကျား','က')) AS ag18_25m,
        COUNT(*) FILTER (WHERE age_yr >= 18 AND age_yr <= 25 AND gender = 'မ') AS ag18_25f,
        COUNT(*) FILTER (WHERE age_yr >= 26 AND age_yr <= 44 AND gender IN ('ကျား','က')) AS ag26_44m,
        COUNT(*) FILTER (WHERE age_yr >= 26 AND age_yr <= 44 AND gender = 'မ') AS ag26_44f,
        COUNT(*) FILTER (WHERE age_yr >= 45 AND age_yr <= 59 AND gender IN ('ကျား','က')) AS ag45_59m,
        COUNT(*) FILTER (WHERE age_yr >= 45 AND age_yr <= 59 AND gender = 'မ') AS ag45_59f,
        COUNT(*) FILTER (WHERE age_yr >= 26 AND age_yr <= 59 AND gender IN ('ကျား','က')) AS ag26_59m,
        COUNT(*) FILTER (WHERE age_yr >= 26 AND age_yr <= 59 AND gender = 'မ') AS ag26_59f,
        COUNT(*) FILTER (WHERE age_yr >= 60 AND age_yr <= 74 AND gender IN ('ကျား','က')) AS ag60_74m,
        COUNT(*) FILTER (WHERE age_yr >= 60 AND age_yr <= 74 AND gender = 'မ') AS ag60_74f,
        COUNT(*) FILTER (WHERE age_yr >= 75 AND gender IN ('ကျား','က')) AS ag75pm,
        COUNT(*) FILTER (WHERE age_yr >= 75 AND gender = 'မ') AS ag75pf,
        COUNT(*) FILTER (WHERE age_yr >= 60 AND gender IN ('ကျား','က')) AS ag60pm,
        COUNT(*) FILTER (WHERE age_yr >= 60 AND gender = 'မ') AS ag60pf,
        -- Smart Card (has_id) counts per functional age band
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 0  AND age_yr <= 4  AND gender IN ('ကျား','က')) AS id_0_4m,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 0  AND age_yr <= 4  AND gender = 'မ') AS id_0_4f,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 5  AND age_yr <= 13 AND gender IN ('ကျား','က')) AS id_5_13m,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 5  AND age_yr <= 13 AND gender = 'မ') AS id_5_13f,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 14 AND age_yr <= 17 AND gender IN ('ကျား','က')) AS id_14_17m,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 14 AND age_yr <= 17 AND gender = 'မ') AS id_14_17f,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 18 AND age_yr <= 25 AND gender IN ('ကျား','က')) AS id_18_25m,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 18 AND age_yr <= 25 AND gender = 'မ') AS id_18_25f,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 26 AND age_yr <= 44 AND gender IN ('ကျား','က')) AS id_26_44m,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 26 AND age_yr <= 44 AND gender = 'မ') AS id_26_44f,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 45 AND age_yr <= 59 AND gender IN ('ကျား','က')) AS id_45_59m,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 45 AND age_yr <= 59 AND gender = 'မ') AS id_45_59f,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 26 AND age_yr <= 59 AND gender IN ('ကျား','က')) AS id_26_59m,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 26 AND age_yr <= 59 AND gender = 'မ') AS id_26_59f,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 60 AND age_yr <= 74 AND gender IN ('ကျား','က')) AS id_60_74m,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 60 AND age_yr <= 74 AND gender = 'မ') AS id_60_74f,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 75 AND gender IN ('ကျား','က')) AS id_75pm,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 75 AND gender = 'မ') AS id_75pf,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 60 AND gender IN ('ကျား','က')) AS id_60pm,
        COUNT(*) FILTER (WHERE has_id AND age_yr >= 60 AND gender = 'မ') AS id_60pf
      FROM unique_people
    ),
    per_group AS (
      SELECT
        gname,
        MIN(gkind) AS gkind,
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE gender IN ('ကျား','က')) AS male,
        COUNT(*) FILTER (WHERE gender = 'မ') AS female,
        COUNT(DISTINCT (district, township, ward_village_group, household_no)) FILTER (WHERE COALESCE(household_no, '') <> '') AS households,
        COUNT(*) FILTER (WHERE age_yr >= 0 AND age_yr < 16 AND gender IN ('ကျား','က')) AS u16m,
        COUNT(*) FILTER (WHERE age_yr >= 0 AND age_yr < 16 AND gender = 'မ') AS u16f,
        COUNT(*) FILTER (WHERE age_yr >= 16 AND age_yr <= 59 AND gender IN ('ကျား','က')) AS b1660m,
        COUNT(*) FILTER (WHERE age_yr >= 16 AND age_yr <= 59 AND gender = 'မ') AS b1660f,
        COUNT(*) FILTER (WHERE age_yr >= 60 AND gender IN ('ကျား','က')) AS a60m,
        COUNT(*) FILTER (WHERE age_yr >= 60 AND gender = 'မ') AS a60f,
        COUNT(*) FILTER (WHERE resident_status = 'ပြည်နယ်ခြားသား') AS non_local,
        COUNT(*) FILTER (WHERE has_id) AS with_id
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
          'withId',     g.with_id,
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
        'total',             t.total,
        'male',              t.male,
        'female',            t.female,
        'households',        t.households,
        'u16m',              t.u16m,
        'u16f',              t.u16f,
        'b1660m',            t.b1660m,
        'b1660f',            t.b1660f,
        'a60m',              t.a60m,
        'a60f',              t.a60f,
        'unknownAge',        t.unknown_age,
        'nonLocal',          t.non_local,
        'withId',            t.with_id,
        'withIdMale',        t.with_id_m,
        'withIdFemale',      t.with_id_f,
        'relCounts',         (SELECT m FROM rel_total),
        'natCounts',         (SELECT m FROM nat_total),
        'natIdCounts',       (SELECT id_m FROM nat_total),
        'natIdMaleCounts',   (SELECT id_male FROM nat_total),
        'natIdFemaleCounts', (SELECT id_female FROM nat_total),
        'occCounts',         (SELECT m FROM occ_total),
        'ag0_4m',            t.ag0_4m,
        'ag0_4f',            t.ag0_4f,
        'ag5_13m',           t.ag5_13m,
        'ag5_13f',           t.ag5_13f,
        'ag14_17m',          t.ag14_17m,
        'ag14_17f',          t.ag14_17f,
        'ag18_25m',          t.ag18_25m,
        'ag18_25f',          t.ag18_25f,
        'ag26_44m',          t.ag26_44m,
        'ag26_44f',          t.ag26_44f,
        'ag45_59m',          t.ag45_59m,
        'ag45_59f',          t.ag45_59f,
        'ag26_59m',          t.ag26_59m,
        'ag26_59f',          t.ag26_59f,
        'ag60_74m',          t.ag60_74m,
        'ag60_74f',          t.ag60_74f,
        'ag75pm',            t.ag75pm,
        'ag75pf',            t.ag75pf,
        'ag60pm',            t.ag60pm,
        'ag60pf',            t.ag60pf,
        'ageIdCounts',       jsonb_build_object(
          '0_4',   jsonb_build_object('m', t.id_0_4m,   'f', t.id_0_4f),
          '5_13',  jsonb_build_object('m', t.id_5_13m,  'f', t.id_5_13f),
          '14_17', jsonb_build_object('m', t.id_14_17m, 'f', t.id_14_17f),
          '18_25', jsonb_build_object('m', t.id_18_25m, 'f', t.id_18_25f),
          '26_44', jsonb_build_object('m', t.id_26_44m, 'f', t.id_26_44f),
          '45_59', jsonb_build_object('m', t.id_45_59m, 'f', t.id_45_59f),
          '26_59', jsonb_build_object('m', t.id_26_59m, 'f', t.id_26_59f),
          '60_74', jsonb_build_object('m', t.id_60_74m, 'f', t.id_60_74f),
          '75p',   jsonb_build_object('m', t.id_75pm,   'f', t.id_75pf),
          '60p',   jsonb_build_object('m', t.id_60pm,   'f', t.id_60pf)
        ),
        'pyramid5yr',        COALESCE((SELECT arr FROM pyramid_5yr), '[]'::jsonb)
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

REVOKE ALL ON FUNCTION public.stats_breakdown(text, text, text, text, text, int, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stats_breakdown(text, text, text, text, text, int, text) TO authenticated;
