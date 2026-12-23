import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { MapContainer, TileLayer, GeoJSON, CircleMarker, Tooltip, useMap } from 'react-leaflet';
import {
  Map as MapIcon,
  MapPin,
  Users,
  Home,
  User,
  ArrowLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Layers,
  Info,
  AlertTriangle,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import EmptyState from './EmptyState';
import {
  MAP_DEFAULT_CENTER,
  MAP_DEFAULT_ZOOM,
  GEOJSON_PATHS,
  TAANG_7_TOWNSHIPS,
  MAP_METRICS,
  CIRCLE_MIN_RADIUS,
  CIRCLE_MAX_RADIUS,
  formatNum,
  canonicalizeTaangTownship,
  getTaangTownshipMyanmar,
  getTownshipFeatureProps,
  getVillageTractFeatureProps,
  buildTownshipIndex,
  matchTownshipRecord,
  buildVillageTractIndex,
  matchVillageTractRecord,
  isValidGps,
  computeCircleRadius,
  buildChoroplethScale,
  fetchGeoJsonSafe,
  buildFeatureTooltipHtml,
} from '../lib/populationMapUtils';

// ── Leaflet viewport controller (smooth fitBounds on drill-down & zoom reset) ─
const MapViewController = ({ targetBounds, resetTrigger }) => {
  const map = useMap();

  useEffect(() => {
    if (targetBounds && typeof targetBounds.isValid === 'function' && targetBounds.isValid()) {
      map.fitBounds(targetBounds, { padding: [30, 30], maxZoom: 13, animate: true });
    }
  }, [map, targetBounds]);

  useEffect(() => {
    if (resetTrigger > 0) {
      map.setView(MAP_DEFAULT_CENTER, MAP_DEFAULT_ZOOM, { animate: true });
    }
  }, [map, resetTrigger]);

  return null;
};

// ── Compact KPI Tile matching TPS minimalist architect aesthetic ──────────────
const KpiTile = ({ label, value, detail, icon: Icon, accent = '#1A1A1A' }) => (
  <div
    style={{
      backgroundColor: '#FFFFFF',
      border: '1px solid #E5E7EB',
      padding: '18px 20px',
      display: 'flex',
      alignItems: 'center',
      gap: '14px',
      borderRadius: '0px',
    }}
  >
    <div
      style={{
        width: '38px',
        height: '38px',
        border: `1px solid ${accent}`,
        color: accent,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      {Icon && <Icon size={16} strokeWidth={1.6} />}
    </div>
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: '10px', color: '#737373', fontWeight: '600', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
        {label}
      </div>
      <div style={{ fontSize: '22px', fontWeight: '600', color: '#1A1A1A', lineHeight: 1.2, fontFamily: 'var(--font-mono)', marginTop: '2px' }}>
        {value}
      </div>
      {detail && (
        <div style={{ fontSize: '10.5px', color: '#6B7280', marginTop: '3px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {detail}
        </div>
      )}
    </div>
  </div>
);

// ── Level 3 Proportional Circle Size Legend ───────────────────────────────────
const CircleSizeLegend = ({ metricLabel, maxVal, getColor }) => {
  const sampleValues = useMemo(() => {
    if (!maxVal || maxVal <= 0) return [0];
    if (maxVal <= 10) return [maxVal];
    const mid = Math.max(1, Math.round(maxVal * 0.35));
    const small = Math.max(1, Math.round(maxVal * 0.08));
    return Array.from(new Set([small, mid, maxVal])).sort((a, b) => a - b);
  }, [maxVal]);

  return (
    <div>
      <div
        style={{
          fontSize: '10px',
          fontWeight: '700',
          color: '#1A1A1A',
          textTransform: 'uppercase',
          letterSpacing: '0.05em',
          marginBottom: '6px',
          paddingBottom: '5px',
          borderBottom: '1px solid #E5E7EB',
        }}
      >
        {metricLabel} (GPS Markers)
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
        {sampleValues.map((val) => {
          const r = computeCircleRadius(val, maxVal);
          const d = Math.round(r * 2);
          return (
            <div key={val} style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '10.5px', color: '#374151' }}>
              <div style={{ width: `${CIRCLE_MAX_RADIUS * 2}px`, display: 'flex', justifyContent: 'center', alignItems: 'center', flexShrink: 0 }}>
                <span
                  style={{
                    width: `${d}px`,
                    height: `${d}px`,
                    borderRadius: '9999px',
                    backgroundColor: getColor(val),
                    border: '1.5px solid #1A1A1A',
                    opacity: 0.85,
                    display: 'inline-block',
                  }}
                />
              </div>
              <span style={{ fontFamily: 'var(--font-mono)' }}>{formatNum(val)}</span>
            </div>
          );
        })}
      </div>
      <div style={{ fontSize: '9.5px', color: '#6B7280', marginTop: '7px', paddingTop: '5px', borderTop: '1px solid #F3F4F6' }}>
        Radius scaled {CIRCLE_MIN_RADIUS}px – {CIRCLE_MAX_RADIUS}px
      </div>
    </div>
  );
};

// ── Main 3-Level Interactive Population Map Component ────────────────────────
const PopulationMap = ({ user }) => {
  // Active metric
  const [activeMetric, setActiveMetric] = useState('total_population');

  // 3-level drill-down navigation state
  // Level 1: selectedTownship = null, selectedVt = null
  // Level 2: selectedTownship = { key, nameMm, bounds }, selectedVt = null
  // Level 3: selectedTownship = {...}, selectedVt = { vtPcode, vtName, isTown, feature, bounds }
  const [selectedTownship, setSelectedTownship] = useState(null);
  const [selectedVt, setSelectedVt] = useState(null);
  const [targetBounds, setTargetBounds] = useState(null);
  const [resetTrigger, setResetTrigger] = useState(0);
  const [unmappedDrawerOpen, setUnmappedDrawerOpen] = useState(true);

  // Level 1, 2, 3 RPC data states
  const [townshipStats, setTownshipStats] = useState([]);
  const [loadingL1, setLoadingL1] = useState(true);
  const [errorL1, setErrorL1] = useState(null);

  const [vtStats, setVtStats] = useState([]);
  const [loadingL2, setLoadingL2] = useState(false);
  const [errorL2, setErrorL2] = useState(null);

  const [villageStats, setVillageStats] = useState([]);
  const [loadingL3, setLoadingL3] = useState(false);
  const [errorL3, setErrorL3] = useState(null);

  // GeoJSON asset states (loaded asynchronously from public/data/)
  const [townshipGeo, setTownshipGeo] = useState({ status: 'loading', data: null, error: null });
  const [vtGeo, setVtGeo] = useState({ status: 'idle', data: null, error: null });

  const geoJsonLayerRef = useRef(null);

  const currentLevel = selectedVt ? 3 : selectedTownship ? 2 : 1;

  // ── 1. RPC Fetchers ──────────────────────────────────────────────────────
  const fetchTownships = useCallback(async () => {
    setLoadingL1(true);
    setErrorL1(null);
    try {
      const { data, error } = await supabase.rpc('get_population_by_taang_township');
      if (error) throw error;
      setTownshipStats(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error('get_population_by_taang_township error:', err);
      setErrorL1(err?.message || 'Could not load 7-township population statistics.');
    } finally {
      setLoadingL1(false);
    }
  }, []);

  const fetchVillageTracts = useCallback(async (townshipName) => {
    if (!townshipName) return;
    setLoadingL2(true);
    setErrorL2(null);
    try {
      const { data, error } = await supabase.rpc('get_population_by_village_tract', {
        p_township_name: townshipName,
      });
      if (error) throw error;
      setVtStats(Array.isArray(data) ? data : []);
    } catch (err) {
      console.error('get_population_by_village_tract error:', err);
      setErrorL2(err?.message || 'Could not load village tract statistics.');
      setVtStats([]);
    } finally {
      setLoadingL2(false);
    }
  }, []);

  const fetchVillagesWards = useCallback(async (vtPcode) => {
    if (!vtPcode) return;
    setLoadingL3(true);
    setErrorL3(null);
    try {
      const { data, error } = await supabase.rpc('get_population_by_village_ward', {
        p_vt_pcode: vtPcode,
      });
      if (error) throw error;
      const rows = Array.isArray(data) ? data : [];
      setVillageStats(rows);

      // If no polygon bounds were available, fit map to valid GPS markers
      const gpsPoints = rows.filter((r) => isValidGps(r.lat, r.lng)).map((r) => [Number(r.lat), Number(r.lng)]);
      if (gpsPoints.length > 0) {
        setTargetBounds((prev) => prev || L.latLngBounds(gpsPoints));
      }
    } catch (err) {
      console.error('get_population_by_village_ward error:', err);
      setErrorL3(err?.message || 'Could not load village/ward statistics.');
      setVillageStats([]);
    } finally {
      setLoadingL3(false);
    }
  }, []);

  // ── 2. Async GeoJSON Loaders (from public/data/) ─────────────────────────
  const loadTownshipGeo = useCallback(async (signal) => {
    setTownshipGeo({ status: 'loading', data: null, error: null });
    try {
      const res = await fetchGeoJsonSafe(GEOJSON_PATHS.townships, signal);
      if (signal?.aborted) return;
      setTownshipGeo({ status: res.status, data: res.data, error: res.error || null });
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setTownshipGeo({ status: 'error', data: null, error: err?.message || 'Failed to load Township GeoJSON.' });
    }
  }, []);

  const ensureVtGeo = useCallback(async () => {
    if (vtGeo.status === 'ok' || vtGeo.status === 'loading') return;
    setVtGeo({ status: 'loading', data: null, error: null });
    try {
      const res = await fetchGeoJsonSafe(GEOJSON_PATHS.villageTracts);
      setVtGeo({ status: res.status, data: res.data, error: res.error || null });
    } catch (err) {
      setVtGeo({ status: 'error', data: null, error: err?.message || 'Failed to load Village Tract GeoJSON.' });
    }
  }, [vtGeo.status]);

  useEffect(() => {
    const controller = new AbortController();
    fetchTownships();
    loadTownshipGeo(controller.signal);
    return () => controller.abort();
  }, [fetchTownships, loadTownshipGeo]);

  // ── 3. Derived Indexes & GeoJSON Filters ─────────────────────────────────
  const townshipIndex = useMemo(() => buildTownshipIndex(townshipStats), [townshipStats]);
  const vtIndex = useMemo(() => buildVillageTractIndex(vtStats), [vtStats]);

  // Display all 7 Ta'ang townships in Level 1 table (with 0s for townships not yet uploaded,
  // unless user is restricted to a single township)
  const level1Rows = useMemo(() => {
    const isRestrictedTownship = user?.access_level === 'township' || user?.access_level === 'sub_township';
    if (isRestrictedTownship) {
      return townshipStats;
    }
    const merged = TAANG_7_TOWNSHIPS.map((t) => {
      const found = townshipIndex.get(t.key.toLowerCase());
      return found || {
        township_name: t.key,
        township_name_mm: t.mm,
        total_population: 0,
        male_count: 0,
        female_count: 0,
        household_count: 0,
      };
    });
    // Include any extra townships returned by DB outside the 7 canonical names
    const knownKeys = new Set(TAANG_7_TOWNSHIPS.map((t) => t.key.toLowerCase()));
    for (const row of townshipStats) {
      const k = canonicalizeTaangTownship(row.township_name || '').toLowerCase();
      if (k && !knownKeys.has(k)) merged.push(row);
    }
    return merged.sort((a, b) => (Number(b[activeMetric]) || 0) - (Number(a[activeMetric]) || 0));
  }, [townshipStats, townshipIndex, user?.access_level, activeMetric]);

  const filteredVtGeo = useMemo(() => {
    if (!selectedTownship || vtGeo.status !== 'ok' || !vtGeo.data) return null;
    const targetKey = selectedTownship.key.toLowerCase();
    const features = vtGeo.data.features.filter((f) => {
      const { township } = getVillageTractFeatureProps(f);
      return township.toLowerCase() === targetKey;
    });
    return { type: 'FeatureCollection', features };
  }, [selectedTownship, vtGeo]);

  const level3BackdropGeo = useMemo(() => {
    if (!selectedVt) return null;
    if (selectedVt.feature) {
      return { type: 'FeatureCollection', features: [selectedVt.feature] };
    }
    if (filteredVtGeo?.features?.length) {
      const match = filteredVtGeo.features.find((f) => {
        const props = getVillageTractFeatureProps(f);
        return props.vtPcode && props.vtPcode.toUpperCase() === String(selectedVt.vtPcode || '').toUpperCase();
      });
      if (match) return { type: 'FeatureCollection', features: [match] };
    }
    return null;
  }, [selectedVt, filteredVtGeo]);

  // Split Level 3 villages into GPS-mapped vs unmapped (no lat/lng)
  const { mappedVillages, unmappedVillages } = useMemo(() => {
    const mapped = [];
    const unmapped = [];
    for (const row of villageStats) {
      if (isValidGps(row.lat, row.lng)) mapped.push(row);
      else unmapped.push(row);
    }
    return { mappedVillages: mapped, unmappedVillages: unmapped };
  }, [villageStats]);

  // Active level records & KPI totals
  const activeRecords = currentLevel === 3 ? villageStats : currentLevel === 2 ? vtStats : townshipStats;

  const kpiSummary = useMemo(() => {
    const totals = activeRecords.reduce(
      (acc, r) => {
        acc.population += Number(r.total_population) || 0;
        acc.households += Number(r.household_count) || 0;
        acc.male += Number(r.male_count) || 0;
        acc.female += Number(r.female_count) || 0;
        return acc;
      },
      { population: 0, households: 0, male: 0, female: 0 }
    );
    const malePct = totals.population > 0 ? ((totals.male / totals.population) * 100).toFixed(1) : '0.0';
    const femalePct = totals.population > 0 ? ((totals.female / totals.population) * 100).toFixed(1) : '0.0';
    const sexRatio = totals.female > 0 ? ((totals.male / totals.female) * 100).toFixed(1) : '—';
    const avgHhSize = totals.households > 0 ? (totals.population / totals.households).toFixed(2) : '—';
    return { ...totals, malePct, femalePct, sexRatio, avgHhSize };
  }, [activeRecords]);

  // Dynamic color & radius scale for current level & active metric
  const choroplethScale = useMemo(() => {
    const values = activeRecords.map((r) => Number(r?.[activeMetric]) || 0);
    return buildChoroplethScale(values);
  }, [activeRecords, activeMetric]);

  const activeMetricMeta = useMemo(
    () => MAP_METRICS.find((m) => m.key === activeMetric) || MAP_METRICS[0],
    [activeMetric]
  );

  // ── 4. 3-Level Drill-Down & Breadcrumb Handlers ──────────────────────────
  const drillToTownship = useCallback(
    (info) => {
      if (!info?.key) return;
      setSelectedTownship(info);
      setSelectedVt(null);
      setVillageStats([]);
      setErrorL3(null);
      if (info.bounds) setTargetBounds(info.bounds);
      fetchVillageTracts(info.key);
      ensureVtGeo();
    },
    [fetchVillageTracts, ensureVtGeo]
  );

  const drillToVillageTract = useCallback(
    (vtInfo) => {
      if (!vtInfo?.vtPcode) return;
      setSelectedVt(vtInfo);
      setUnmappedDrawerOpen(true);
      if (vtInfo.bounds) setTargetBounds(vtInfo.bounds);
      else setTargetBounds(null);
      fetchVillagesWards(vtInfo.vtPcode);
    },
    [fetchVillagesWards]
  );

  const backToLevel1 = useCallback(() => {
    setSelectedTownship(null);
    setSelectedVt(null);
    setVtStats([]);
    setVillageStats([]);
    setErrorL2(null);
    setErrorL3(null);
    setTargetBounds(null);
    setResetTrigger((n) => n + 1);
  }, []);

  const backToLevel2 = useCallback(() => {
    setSelectedVt(null);
    setVillageStats([]);
    setErrorL3(null);
    if (selectedTownship?.bounds) {
      setTargetBounds(selectedTownship.bounds);
    } else {
      setTargetBounds(null);
    }
  }, [selectedTownship]);

  const handleRefresh = useCallback(() => {
    if (currentLevel === 3 && selectedVt?.vtPcode) {
      fetchVillagesWards(selectedVt.vtPcode);
    } else if (currentLevel === 2 && selectedTownship?.key) {
      fetchVillageTracts(selectedTownship.key);
    } else {
      fetchTownships();
    }
  }, [currentLevel, selectedVt, selectedTownship, fetchVillagesWards, fetchVillageTracts, fetchTownships]);

  // Companion table row drill-down (works both with and without GeoJSON polygons)
  const handleTableRowClick = useCallback(
    (row) => {
      if (currentLevel === 1) {
        const key = canonicalizeTaangTownship(row.township_name || row.township_name_mm || '');
        if (!key) return;
        let bounds = null;
        if (townshipGeo.status === 'ok' && townshipGeo.data) {
          const feat = townshipGeo.data.features.find(
            (f) => getTownshipFeatureProps(f).canonical.toLowerCase() === key.toLowerCase()
          );
          if (feat) {
            try { bounds = L.geoJSON(feat).getBounds(); } catch { bounds = null; }
          }
        }
        drillToTownship({
          key,
          nameMm: row.township_name_mm || getTaangTownshipMyanmar(key),
          bounds,
        });
      } else if (currentLevel === 2) {
        const vtPcode = String(row.vt_pcode || '').trim();
        if (!vtPcode) return;
        let matchedFeature = null;
        let bounds = null;
        if (filteredVtGeo?.features?.length) {
          matchedFeature = filteredVtGeo.features.find((f) => {
            const matched = matchVillageTractRecord(f, vtIndex);
            return matched && matched.vt_pcode === vtPcode;
          }) || null;
          if (matchedFeature) {
            try { bounds = L.geoJSON(matchedFeature).getBounds(); } catch { bounds = null; }
          }
        }
        drillToVillageTract({
          vtPcode,
          vtName: row.vt_name || vtPcode,
          isTown: Boolean(row.is_town),
          feature: matchedFeature,
          bounds,
        });
      }
    },
    [currentLevel, townshipGeo, filteredVtGeo, vtIndex, drillToTownship, drillToVillageTract]
  );

  // ── 5. Leaflet Polygon Styling & Interactions (Levels 1 & 2) ─────────────
  const stylePolygon = useCallback(
    (feature) => {
      if (currentLevel === 3) {
        return {
          fillColor: '#9CA3AF',
          fillOpacity: 0.08,
          weight: 2,
          dashArray: '6 4',
          color: '#1A1A1A',
        };
      }
      const record = currentLevel === 2
        ? matchVillageTractRecord(feature, vtIndex)
        : matchTownshipRecord(feature, townshipIndex);
      const val = Number(record?.[activeMetric]) || 0;
      return {
        fillColor: choroplethScale.getColor(val),
        weight: 1.3,
        opacity: 1,
        color: '#374151',
        fillOpacity: val > 0 ? 0.76 : 0.45,
      };
    },
    [currentLevel, vtIndex, townshipIndex, activeMetric, choroplethScale]
  );

  const onEachPolygon = useCallback(
    (feature, layer) => {
      if (currentLevel === 3) return;

      if (currentLevel === 1) {
        const { canonical, nameEn, nameMm, pcode } = getTownshipFeatureProps(feature);
        const record = matchTownshipRecord(feature, townshipIndex);
        const title = nameEn || record?.township_name || 'Township';
        const subtitle = nameMm || record?.township_name_mm || '';

        layer.bindTooltip(
          buildFeatureTooltipHtml({
            title,
            subtitle,
            pcode,
            badge: 'Township',
            record,
            activeMetricKey: activeMetric,
          }),
          { sticky: true, direction: 'auto', opacity: 0.97, className: 'tps-map-tooltip' }
        );

        layer.on({
          mouseover: (e) => {
            e.target.setStyle({ weight: 3, color: '#111827', fillOpacity: 0.9 });
            if (!L.Browser.ie && !L.Browser.opera && !L.Browser.edge) e.target.bringToFront();
          },
          mouseout: (e) => {
            if (geoJsonLayerRef.current) geoJsonLayerRef.current.resetStyle(e.target);
          },
          click: (e) => {
            if (!canonical) return;
            const bounds = typeof e.target.getBounds === 'function' ? e.target.getBounds() : null;
            drillToTownship({
              key: canonical,
              nameMm: subtitle || getTaangTownshipMyanmar(canonical),
              bounds,
            });
          },
        });
      } else if (currentLevel === 2) {
        const { vtPcode, nameEn, nameMm, isTown } = getVillageTractFeatureProps(feature);
        const record = matchVillageTractRecord(feature, vtIndex);
        const resolvedCode = record?.vt_pcode || vtPcode || nameEn || nameMm;
        const title = nameEn || record?.vt_name || vtPcode || 'Village Tract';
        const subtitle = nameMm || (record?.vt_name && record.vt_name !== title ? record.vt_name : '');

        layer.bindTooltip(
          buildFeatureTooltipHtml({
            title,
            subtitle,
            pcode: vtPcode || record?.vt_pcode || '',
            badge: isTown || record?.is_town ? 'Town' : 'Village Tract',
            record,
            activeMetricKey: activeMetric,
          }),
          { sticky: true, direction: 'auto', opacity: 0.97, className: 'tps-map-tooltip' }
        );

        layer.on({
          mouseover: (e) => {
            e.target.setStyle({ weight: 3, color: '#111827', fillOpacity: 0.9 });
            if (!L.Browser.ie && !L.Browser.opera && !L.Browser.edge) e.target.bringToFront();
          },
          mouseout: (e) => {
            if (geoJsonLayerRef.current) geoJsonLayerRef.current.resetStyle(e.target);
          },
          click: (e) => {
            if (!resolvedCode) return;
            const bounds = typeof e.target.getBounds === 'function' ? e.target.getBounds() : null;
            drillToVillageTract({
              vtPcode: resolvedCode,
              vtName: record?.vt_name || nameEn || nameMm || resolvedCode,
              isTown: Boolean(isTown || record?.is_town),
              feature,
              bounds,
            });
          },
        });
      }
    },
    [currentLevel, townshipIndex, vtIndex, activeMetric, drillToTownship, drillToVillageTract]
  );

  // Active polygon layer to render inside MapContainer
  const activePolygonData = useMemo(() => {
    if (currentLevel === 1) {
      return townshipGeo.status === 'ok' ? townshipGeo.data : null;
    }
    if (currentLevel === 2) {
      if (filteredVtGeo?.features?.length) return filteredVtGeo;
      // Fallback: show selected Township outline if VT GeoJSON is missing
      if (townshipGeo.status === 'ok' && townshipGeo.data && selectedTownship?.key) {
        const match = townshipGeo.data.features.filter(
          (f) => getTownshipFeatureProps(f).canonical.toLowerCase() === selectedTownship.key.toLowerCase()
        );
        if (match.length > 0) return { type: 'FeatureCollection', features: match };
      }
      return null;
    }
    // Level 3: lightly outlined selected Village Tract boundary backdrop
    return level3BackdropGeo;
  }, [currentLevel, townshipGeo, filteredVtGeo, selectedTownship, level3BackdropGeo]);

  const geoLayerKey = `L${currentLevel}-${selectedTownship?.key || 'all'}-${selectedVt?.vtPcode || 'none'}-${activeMetric}-${activeRecords.length}-${vtGeo.status}`;

  const isBusy = loadingL1 || loadingL2 || loadingL3;
  const activeRpcError = currentLevel === 3 ? errorL3 : currentLevel === 2 ? errorL2 : errorL1;

  // Decide whether to show the Leaflet MapCanvas or the missing-GeoJSON setup card
  // Note: At Level 3, if we have valid GPS points we can render the map even without GeoJSON!
  const showMissingGeoCard =
    (townshipGeo.status === 'missing' || townshipGeo.status === 'error') &&
    !(currentLevel === 3 && mappedVillages.length > 0);

  const scopeBadgeText = useMemo(() => {
    if (user?.access_level === 'township' || user?.access_level === 'sub_township') {
      return (user.allowed_townships || []).join(', ') || 'Township Scope';
    }
    if (user?.access_level === 'district' || user?.access_level === 'viewer') {
      return (user.allowed_districts || []).join(', ') || 'District Scope';
    }
    return '7 Ta\'ang Administrative Townships';
  }, [user]);

  return (
    <div className="flex flex-col gap-6 p-6 sm:p-8 xl:p-10 max-w-7xl xl:max-w-[1440px] mx-auto bg-white">
      <style>{`
        .tps-map-tooltip.leaflet-tooltip {
          border-radius: 0px;
          border: 1px solid #1A1A1A;
          background-color: #FFFFFF;
          box-shadow: 0 8px 20px rgba(0, 0, 0, 0.14);
          padding: 8px 10px;
        }
        .leaflet-container {
          font-family: 'Inter', 'Pyidaungsu', system-ui, sans-serif;
          background: #F3F4F6;
        }
      `}</style>

      {/* ── Page Header ─────────────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <MapIcon size={18} color="#1A1A1A" strokeWidth={1.8} />
            <h2 style={{ fontSize: '20px', margin: 0, color: '#1A1A1A', fontWeight: '500', letterSpacing: '0.02em' }}>
              POPULATION MAP
            </h2>
            <span
              style={{
                fontSize: '9.5px',
                fontWeight: '700',
                padding: '2px 7px',
                border: '1px solid #1A1A1A',
                backgroundColor: '#1A1A1A',
                color: '#FFFFFF',
                letterSpacing: '0.06em',
                textTransform: 'uppercase',
              }}
            >
              Level {currentLevel} / 3
            </span>
          </div>
          <p style={{ margin: 0, color: '#737373', fontSize: '11px', fontWeight: '500', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            3-Level Drill-Down Choropleth &amp; GPS Village Map · {scopeBadgeText}
          </p>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={isBusy}
          className="w-full sm:w-auto flex items-center justify-center gap-1.5"
          style={{
            fontSize: '11px',
            border: '1px solid #E5E7EB',
            background: '#FFFFFF',
            color: '#4B5563',
            padding: '7px 14px',
            cursor: isBusy ? 'wait' : 'pointer',
            textTransform: 'uppercase',
            letterSpacing: '0.05em',
            flexShrink: 0,
          }}
        >
          <RefreshCw size={12} className={isBusy ? 'animate-spin' : ''} />
          Refresh Data
        </button>
      </div>

      {/* ── Summary KPI Strip (dynamically scoped to Level 1 / 2 / 3) ──────── */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <KpiTile
          label="Total Population"
          value={formatNum(kpiSummary.population)}
          detail={
            currentLevel === 3
              ? selectedVt.vtName
              : currentLevel === 2
                ? `${selectedTownship.key} (${selectedTownship.nameMm})`
                : `${townshipStats.length} of 7 townships reporting`
          }
          icon={Users}
          accent="#1D4ED8"
        />
        <KpiTile
          label="Total Households"
          value={formatNum(kpiSummary.households)}
          detail={`Avg ${kpiSummary.avgHhSize} persons / household`}
          icon={Home}
          accent="#8D6E63"
        />
        <KpiTile
          label="Male / Female"
          value={`${kpiSummary.malePct}% / ${kpiSummary.femalePct}%`}
          detail={`M: ${formatNum(kpiSummary.male)} · F: ${formatNum(kpiSummary.female)}`}
          icon={User}
          accent="#4A6572"
        />
        <KpiTile
          label={currentLevel === 3 ? 'GPS Coverage' : 'Sex Ratio'}
          value={
            currentLevel === 3
              ? `${mappedVillages.length} / ${villageStats.length}`
              : kpiSummary.sexRatio === '—'
                ? '—'
                : `${kpiSummary.sexRatio}`
          }
          detail={
            currentLevel === 3
              ? `${unmappedVillages.length} village${unmappedVillages.length === 1 ? '' : 's'} missing GPS`
              : kpiSummary.sexRatio === '—'
                ? 'No records in current view'
                : 'Males per 100 females'
          }
          icon={currentLevel === 3 ? MapPin : Layers}
          accent="#0F766E"
        />
      </div>

      {/* ── Breadcrumb + Back Button + Metric Switcher ─────────────────────── */}
      <div
        style={{
          backgroundColor: '#FFFFFF',
          border: '1px solid #E5E7EB',
          padding: '14px 16px',
        }}
        className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3"
      >
        {/* Left: Back button & interactive 3-level Breadcrumb */}
        <div className="flex flex-wrap items-center gap-2">
          {currentLevel > 1 && (
            <button
              type="button"
              onClick={currentLevel === 3 ? backToLevel2 : backToLevel1}
              className="flex items-center gap-1.5 hover:bg-[#333333] transition-colors"
              style={{
                padding: '6px 12px',
                backgroundColor: '#1A1A1A',
                color: '#FFFFFF',
                border: '1px solid #1A1A1A',
                fontSize: '11px',
                fontWeight: '600',
                letterSpacing: '0.04em',
                textTransform: 'uppercase',
                cursor: 'pointer',
              }}
            >
              <ArrowLeft size={13} />
              {currentLevel === 3 ? `Back to ${selectedTownship?.key}` : 'Back to All 7 Townships'}
            </button>
          )}

          <nav aria-label="Map hierarchy breadcrumb" className="flex items-center gap-1.5 text-xs text-gray-600 flex-wrap">
            <button
              type="button"
              onClick={currentLevel > 1 ? backToLevel1 : undefined}
              style={{
                border: 'none',
                background: 'none',
                padding: 0,
                fontSize: '12px',
                fontWeight: currentLevel === 1 ? '700' : '500',
                color: currentLevel === 1 ? '#111827' : '#4B5563',
                cursor: currentLevel > 1 ? 'pointer' : 'default',
                textDecoration: currentLevel > 1 ? 'underline' : 'none',
              }}
            >
              All 7 Townships
            </button>

            {selectedTownship && (
              <>
                <ChevronRight size={14} className="text-gray-400" />
                <button
                  type="button"
                  onClick={currentLevel === 3 ? backToLevel2 : undefined}
                  style={{
                    border: 'none',
                    background: 'none',
                    padding: 0,
                    fontSize: '12px',
                    fontWeight: currentLevel === 2 ? '700' : '500',
                    color: currentLevel === 2 ? '#111827' : '#4B5563',
                    cursor: currentLevel === 3 ? 'pointer' : 'default',
                    textDecoration: currentLevel === 3 ? 'underline' : 'none',
                  }}
                >
                  {selectedTownship.key}
                  {selectedTownship.nameMm && selectedTownship.nameMm !== selectedTownship.key
                    ? ` (${selectedTownship.nameMm})`
                    : ''}
                </button>
              </>
            )}

            {selectedVt && (
              <>
                <ChevronRight size={14} className="text-gray-400" />
                <span style={{ fontSize: '12px', fontWeight: '700', color: '#111827' }}>
                  {selectedVt.vtName}
                </span>
              </>
            )}
          </nav>
        </div>

        {/* Right: Metric Switcher */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span style={{ fontSize: '10px', fontWeight: '600', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.05em', marginRight: '4px' }}>
            Metric:
          </span>
          {MAP_METRICS.map((m) => {
            const active = activeMetric === m.key;
            return (
              <button
                key={m.key}
                type="button"
                onClick={() => setActiveMetric(m.key)}
                style={{
                  padding: '6px 11px',
                  fontSize: '11px',
                  fontWeight: active ? '600' : '500',
                  border: active ? '1px solid #1A1A1A' : '1px solid #E5E7EB',
                  backgroundColor: active ? '#1A1A1A' : '#FFFFFF',
                  color: active ? '#FFFFFF' : '#4B5563',
                  cursor: 'pointer',
                  letterSpacing: '0.02em',
                }}
              >
                {m.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* ── RPC Error Banner (with Retry) ──────────────────────────────────── */}
      {activeRpcError && (
        <div style={{ border: '1px solid #FECACA', backgroundColor: '#FEF2F2' }}>
          <EmptyState
            type={!navigator.onLine ? 'offline' : 'error'}
            message="Failed to fetch aggregated population data for this map level."
            detail={activeRpcError}
            action={{ label: 'Retry', onClick: handleRefresh }}
            compact
          />
        </div>
      )}

      {/* ── Map Canvas Card ────────────────────────────────────────────────── */}
      <div
        style={{
          position: 'relative',
          border: '1px solid #E5E7EB',
          backgroundColor: '#FFFFFF',
          overflow: 'hidden',
        }}
      >
        {showMissingGeoCard ? (
          <div className="p-6 sm:p-10 flex flex-col items-center justify-center text-center min-h-[380px] bg-[#FAFAFA]">
            <div
              style={{
                width: '48px',
                height: '48px',
                border: '1px solid #1A1A1A',
                backgroundColor: '#FFFFFF',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                marginBottom: '14px',
              }}
            >
              {townshipGeo.status === 'error' ? (
                <AlertTriangle size={22} color="#B91C1C" />
              ) : (
                <MapIcon size={22} color="#1A1A1A" />
              )}
            </div>
            <h3 style={{ fontSize: '15px', fontWeight: '600', color: '#1A1A1A', margin: '0 0 8px 0' }}>
              {townshipGeo.status === 'error'
                ? 'Could Not Parse GeoJSON Boundary File'
                : 'Ta\'ang 7-Township GeoJSON Boundary Files Required'}
            </h3>
            <p style={{ fontSize: '12px', color: '#4B5563', maxWidth: '600px', margin: '0 0 16px 0', lineHeight: 1.6 }}>
              {townshipGeo.status === 'error'
                ? townshipGeo.error
                : 'Place the Ta\'ang 7-Township and Village Tract GeoJSON files in public/data/ to render the Choropleth polygon layers. Meanwhile, live 3-level drill-down data is already active in the KPI strip and clickable summary table below.'}
            </p>
            <div
              style={{
                textAlign: 'left',
                backgroundColor: '#FFFFFF',
                border: '1px solid #E5E7EB',
                padding: '14px 18px',
                maxWidth: '580px',
                width: '100%',
                fontSize: '11.5px',
                color: '#1F2937',
              }}
            >
              <div style={{ fontWeight: '700', fontSize: '10px', textTransform: 'uppercase', letterSpacing: '0.06em', color: '#737373', marginBottom: '8px' }}>
                Required File Paths
              </div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '11px', marginBottom: '4px' }}>
                1. public/data/taang_7_townships.json
              </div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '11px', marginBottom: '10px' }}>
                2. public/data/taang_village_tracts.json
              </div>
              <div style={{ fontSize: '11px', color: '#6B7280', borderTop: '1px solid #F3F4F6', paddingTop: '8px', lineHeight: 1.55 }}>
                Expected properties:{' '}
                <code style={{ fontFamily: 'var(--font-mono)' }}>taang_township</code> (one of{' '}
                <em>Namhsan, Namkham, Manton, Namtu, Mongwee, Mongbaw, Mongngawt</em>) in both files, plus{' '}
                <code style={{ fontFamily: 'var(--font-mono)' }}>VT_PCODE</code>,{' '}
                <code style={{ fontFamily: 'var(--font-mono)' }}>VT</code>, and optional{' '}
                <code style={{ fontFamily: 'var(--font-mono)' }}>VT_MMR</code> in{' '}
                <code style={{ fontFamily: 'var(--font-mono)' }}>taang_village_tracts.json</code>.
              </div>
            </div>
            <button
              type="button"
              onClick={() => loadTownshipGeo()}
              style={{
                marginTop: '16px',
                padding: '8px 16px',
                backgroundColor: '#1A1A1A',
                color: '#FFFFFF',
                border: '1px solid #1A1A1A',
                fontSize: '11px',
                fontWeight: '600',
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
                cursor: 'pointer',
              }}
            >
              Reload GeoJSON Files
            </button>
          </div>
        ) : (
          <div className="relative w-full h-[460px] sm:h-[560px] xl:h-[640px]">
            <MapContainer
              center={MAP_DEFAULT_CENTER}
              zoom={MAP_DEFAULT_ZOOM}
              scrollWheelZoom
              style={{ width: '100%', height: '100%', zIndex: 1 }}
            >
              <TileLayer
                attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              />
              <MapViewController targetBounds={targetBounds} resetTrigger={resetTrigger} />

              {/* Levels 1 & 2 Choropleth Polygons, or Level 3 light boundary backdrop */}
              {activePolygonData && (
                <GeoJSON
                  ref={geoJsonLayerRef}
                  key={geoLayerKey}
                  data={activePolygonData}
                  style={stylePolygon}
                  onEachFeature={onEachPolygon}
                />
              )}

              {/* Level 3: Proportional GPS CircleMarkers for Villages & Wards */}
              {currentLevel === 3 &&
                mappedVillages.map((row, idx) => {
                  const metricVal = Number(row[activeMetric]) || 0;
                  const radius = computeCircleRadius(metricVal, choroplethScale.maxVal);
                  const fillColor = choroplethScale.getColor(metricVal);
                  const lat = Number(row.lat);
                  const lng = Number(row.lng);
                  const tooltipHtml = buildFeatureTooltipHtml({
                    title: row.village_name || row.village_pcode || 'Village',
                    pcode: row.village_pcode || '',
                    badge: row.is_ward ? 'Ward' : 'Village',
                    coordsText: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
                    record: row,
                    activeMetricKey: activeMetric,
                  });

                  return (
                    <CircleMarker
                      key={`${row.village_pcode || row.village_name}-${idx}`}
                      center={[lat, lng]}
                      radius={radius}
                      pathOptions={{
                        fillColor,
                        fillOpacity: 0.85,
                        color: row.is_ward ? '#111827' : '#7C2D12',
                        weight: row.is_ward ? 2 : 1.5,
                      }}
                      eventHandlers={{
                        mouseover: (e) => {
                          e.target.setStyle({ weight: 3, fillOpacity: 0.96 });
                          e.target.bringToFront();
                        },
                        mouseout: (e) => {
                          e.target.setStyle({
                            weight: row.is_ward ? 2 : 1.5,
                            fillOpacity: 0.85,
                          });
                        },
                      }}
                    >
                      <Tooltip sticky direction="auto" opacity={0.97} className="tps-map-tooltip">
                        <div dangerouslySetInnerHTML={{ __html: tooltipHtml }} />
                      </Tooltip>
                    </CircleMarker>
                  );
                })}
            </MapContainer>

            {/* Missing Village Tract GeoJSON non-blocking notice during Level 2 */}
            {currentLevel === 2 && vtGeo.status === 'missing' && (
              <div
                style={{
                  position: 'absolute',
                  top: '12px',
                  left: '50%',
                  transform: 'translateX(-50%)',
                  zIndex: 450,
                  backgroundColor: '#FFFBEB',
                  border: '1px solid #F59E0B',
                  padding: '8px 14px',
                  fontSize: '11px',
                  color: '#92400E',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  maxWidth: '90%',
                  boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
                }}
              >
                <Info size={14} className="shrink-0" />
                <span>
                  <code style={{ fontFamily: 'var(--font-mono)' }}>public/data/taang_village_tracts.json</code> not found. Click any Village Tract in the table below to drill down to Level 3.
                </span>
              </div>
            )}

            {/* Loading Spinner Overlay */}
            {(isBusy || townshipGeo.status === 'loading' || vtGeo.status === 'loading') && (
              <div
                style={{
                  position: 'absolute',
                  top: '12px',
                  right: '12px',
                  zIndex: 460,
                  backgroundColor: 'rgba(255,255,255,0.95)',
                  border: '1px solid #1A1A1A',
                  padding: '7px 12px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  fontSize: '11px',
                  fontWeight: '600',
                  color: '#1A1A1A',
                  letterSpacing: '0.05em',
                  textTransform: 'uppercase',
                }}
              >
                <span className="w-3.5 h-3.5 border-2 border-gray-300 border-t-gray-900 rounded-full animate-spin inline-block" />
                Loading Level {currentLevel}...
              </div>
            )}

            {/* Level 3: Collapsible "Unmapped Villages (No GPS)" Side Drawer */}
            {currentLevel === 3 && unmappedVillages.length > 0 && (
              <div
                style={{
                  position: 'absolute',
                  top: '12px',
                  left: '52px',
                  zIndex: 455,
                  width: '260px',
                  maxWidth: 'calc(100% - 68px)',
                  backgroundColor: 'rgba(255, 255, 255, 0.97)',
                  border: '1px solid #1A1A1A',
                  boxShadow: '0 6px 18px rgba(0,0,0,0.12)',
                }}
              >
                <button
                  type="button"
                  onClick={() => setUnmappedDrawerOpen((v) => !v)}
                  style={{
                    width: '100%',
                    border: 'none',
                    backgroundColor: '#FFFBEB',
                    borderBottom: unmappedDrawerOpen ? '1px solid #FDE68A' : 'none',
                    padding: '8px 10px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                    fontSize: '10.5px',
                    fontWeight: '700',
                    color: '#92400E',
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                  }}
                >
                  <span className="flex items-center gap-1.5">
                    <MapPin size={12} />
                    Unmapped (No GPS): {unmappedVillages.length}
                  </span>
                  {unmappedDrawerOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>
                {unmappedDrawerOpen && (
                  <div style={{ maxHeight: '220px', overflowY: 'auto', padding: '6px 10px' }}>
                    <div style={{ fontSize: '10px', color: '#6B7280', marginBottom: '6px' }}>
                      Add lat/lng in <code style={{ fontFamily: 'var(--font-mono)' }}>geo_village_coords</code> to plot these points:
                    </div>
                    {unmappedVillages.map((v, i) => (
                      <div
                        key={`${v.village_pcode || v.village_name}-${i}`}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '8px',
                          padding: '5px 0',
                          borderTop: i > 0 ? '1px solid #F3F4F6' : 'none',
                          fontSize: '11px',
                        }}
                      >
                        <span style={{ color: '#1F2937', fontWeight: '500', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {v.village_name}
                        </span>
                        <span style={{ fontFamily: 'var(--font-mono)', fontWeight: '600', color: '#111827', flexShrink: 0 }}>
                          {formatNum(v[activeMetric])}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Floating Bottom-Right Legend (Color Range for L1–L2, Circle Scale for L3) */}
            <div
              style={{
                position: 'absolute',
                bottom: '16px',
                right: '16px',
                zIndex: 450,
                backgroundColor: 'rgba(255, 255, 255, 0.96)',
                border: '1px solid #1A1A1A',
                padding: '10px 12px',
                minWidth: '160px',
                boxShadow: '0 4px 14px rgba(0, 0, 0, 0.12)',
              }}
            >
              {currentLevel === 3 ? (
                <CircleSizeLegend
                  metricLabel={activeMetricMeta.label}
                  maxVal={choroplethScale.maxVal}
                  getColor={choroplethScale.getColor}
                />
              ) : (
                <>
                  <div
                    style={{
                      fontSize: '10px',
                      fontWeight: '700',
                      color: '#1A1A1A',
                      textTransform: 'uppercase',
                      letterSpacing: '0.05em',
                      marginBottom: '6px',
                      paddingBottom: '5px',
                      borderBottom: '1px solid #E5E7EB',
                    }}
                  >
                    {activeMetricMeta.label}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    {choroplethScale.legendItems.map((item) => (
                      <div key={item.label} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '10.5px', color: '#374151' }}>
                        <span
                          style={{
                            width: '14px',
                            height: '14px',
                            backgroundColor: item.color,
                            border: '1px solid #9CA3AF',
                            display: 'inline-block',
                            flexShrink: 0,
                          }}
                        />
                        <span style={{ fontFamily: 'var(--font-mono)' }}>{item.label}</span>
                      </div>
                    ))}
                  </div>
                  <div style={{ fontSize: '9.5px', color: '#6B7280', marginTop: '7px', paddingTop: '5px', borderTop: '1px solid #F3F4F6' }}>
                    {currentLevel === 1 ? 'Click a township to drill down' : 'Click a village tract for GPS points'}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* ── Level 3 Missing-GPS Notice Banner (when map card is hidden) ────── */}
      {currentLevel === 3 && showMissingGeoCard && unmappedVillages.length > 0 && (
        <div
          style={{
            border: '1px solid #FDE68A',
            backgroundColor: '#FFFBEB',
            padding: '10px 14px',
            fontSize: '11.5px',
            color: '#92400E',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <MapPin size={14} className="shrink-0" />
          <span>
            <strong>{unmappedVillages.length}</strong> village/ward record{unmappedVillages.length === 1 ? '' : 's'} in{' '}
            <strong>{selectedVt?.vtName}</strong> do not have GPS coordinates yet. All counts remain visible in the table below.
          </span>
        </div>
      )}

      {/* ── Companion 3-Level Interactive Table ────────────────────────────── */}
      <div style={{ border: '1px solid #E5E7EB', backgroundColor: '#FFFFFF' }}>
        <div
          style={{
            padding: '12px 16px',
            borderBottom: '1px solid #E5E7EB',
            backgroundColor: '#FAFAFA',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '8px',
          }}
        >
          <span style={{ fontSize: '11px', fontWeight: '700', color: '#1A1A1A', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            {currentLevel === 3
              ? `LEVEL 3 — WARDS & VILLAGES IN ${selectedVt?.vtName} (${villageStats.length})`
              : currentLevel === 2
                ? `LEVEL 2 — VILLAGE TRACTS & TOWNS IN ${selectedTownship?.key} (${vtStats.length})`
                : `LEVEL 1 — 7 TA'ANG TOWNSHIPS SUMMARY (${level1Rows.length})`}
          </span>
          {currentLevel < 3 && (
            <span style={{ fontSize: '10.5px', color: '#6B7280' }}>
              {currentLevel === 1
                ? 'Click any township row to view Village Tracts & Towns'
                : 'Click any row to view Wards & Villages (Level 3)'}
            </span>
          )}
        </div>

        <div className="tps-responsive-table" style={{ marginBottom: 0, border: 'none' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: '620px' }}>
            <thead>
              <tr style={{ backgroundColor: '#FAFAFA', borderBottom: '1px solid #E5E7EB' }}>
                <th style={{ padding: '10px 14px', textAlign: 'left', fontSize: '10px', fontWeight: '600', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.05em' }}>#</th>
                <th style={{ padding: '10px 14px', textAlign: 'left', fontSize: '10px', fontWeight: '600', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  {currentLevel === 3 ? 'Ward / Village' : currentLevel === 2 ? 'Village Tract / Town' : 'Ta\'ang Township'}
                </th>
                <th style={{ padding: '10px 14px', textAlign: 'left', fontSize: '10px', fontWeight: '600', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  {currentLevel === 3 ? 'Type / GPS' : currentLevel === 2 ? 'VT P-Code' : 'Myanmar Name'}
                </th>
                <th style={{ padding: '10px 14px', textAlign: 'right', fontSize: '10px', fontWeight: '600', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Population</th>
                <th style={{ padding: '10px 14px', textAlign: 'right', fontSize: '10px', fontWeight: '600', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Households</th>
                <th style={{ padding: '10px 14px', textAlign: 'right', fontSize: '10px', fontWeight: '600', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Male</th>
                <th style={{ padding: '10px 14px', textAlign: 'right', fontSize: '10px', fontWeight: '600', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Female</th>
              </tr>
            </thead>
            <tbody>
              {isBusy && (currentLevel === 1 ? level1Rows.length === 0 : activeRecords.length === 0) ? (
                <tr>
                  <td colSpan={7} style={{ padding: '24px', textAlign: 'center', fontSize: '12px', color: '#6B7280' }}>
                    Loading aggregated records...
                  </td>
                </tr>
              ) : (currentLevel === 1 ? level1Rows : activeRecords).length === 0 ? (
                <tr>
                  <td colSpan={7} style={{ padding: '24px', textAlign: 'center', fontSize: '12px', color: '#6B7280' }}>
                    No records found for this level.
                  </td>
                </tr>
              ) : (
                (currentLevel === 1 ? level1Rows : activeRecords).map((row, idx) => {
                  const primaryName =
                    currentLevel === 3
                      ? row.village_name
                      : currentLevel === 2
                        ? row.vt_name
                        : row.township_name;
                  const hasGps = currentLevel === 3 && isValidGps(row.lat, row.lng);

                  return (
                    <tr
                      key={`${primaryName}-${idx}`}
                      onClick={currentLevel < 3 ? () => handleTableRowClick(row) : undefined}
                      className={currentLevel < 3 ? 'hover:bg-gray-50 transition-colors' : ''}
                      style={{
                        borderBottom: '1px solid #F3F4F6',
                        cursor: currentLevel < 3 ? 'pointer' : 'default',
                      }}
                    >
                      <td style={{ padding: '10px 14px', fontSize: '11.5px', fontFamily: 'var(--font-mono)', color: '#6B7280' }}>
                        {idx + 1}
                      </td>
                      <td style={{ padding: '10px 14px', fontSize: '12px', fontWeight: '600', color: '#1A1A1A' }}>
                        {primaryName || '—'}
                      </td>
                      <td style={{ padding: '10px 14px', fontSize: '11px', color: '#4B5563' }}>
                        {currentLevel === 1 ? (
                          row.township_name_mm || '—'
                        ) : currentLevel === 2 ? (
                          <span style={{ fontFamily: 'var(--font-mono)' }}>{row.vt_pcode || '—'}</span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              style={{
                                fontSize: '9.5px',
                                fontWeight: '700',
                                padding: '1px 5px',
                                border: '1px solid #D1D5DB',
                                backgroundColor: row.is_ward ? '#EFF6FF' : '#F9FAFB',
                                color: row.is_ward ? '#1D4ED8' : '#374151',
                                textTransform: 'uppercase',
                              }}
                            >
                              {row.is_ward ? 'Ward' : 'Village'}
                            </span>
                            {hasGps ? (
                              <span style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#065F46' }}>
                                {Number(row.lat).toFixed(4)}, {Number(row.lng).toFixed(4)}
                              </span>
                            ) : (
                              <span style={{ fontSize: '10px', color: '#B45309' }}>No GPS</span>
                            )}
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'right', fontSize: '12px', fontFamily: 'var(--font-mono)', fontWeight: activeMetric === 'total_population' ? '700' : '500', color: '#111827' }}>
                        {formatNum(row.total_population)}
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'right', fontSize: '12px', fontFamily: 'var(--font-mono)', fontWeight: activeMetric === 'household_count' ? '700' : '400', color: '#374151' }}>
                        {formatNum(row.household_count)}
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'right', fontSize: '12px', fontFamily: 'var(--font-mono)', fontWeight: activeMetric === 'male_count' ? '700' : '400', color: '#374151' }}>
                        {formatNum(row.male_count)}
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'right', fontSize: '12px', fontFamily: 'var(--font-mono)', fontWeight: activeMetric === 'female_count' ? '700' : '400', color: '#374151' }}>
                        {formatNum(row.female_count)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export default PopulationMap;
