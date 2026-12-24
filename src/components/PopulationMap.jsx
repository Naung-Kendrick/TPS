import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { MapContainer, TileLayer, GeoJSON, CircleMarker, Marker, Tooltip, useMap } from 'react-leaflet';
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
  X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import EmptyState from './EmptyState';
import {
  MAP_DEFAULT_CENTER,
  MAP_DEFAULT_ZOOM,
  TOWNSHIP_DRILL_ZOOM,
  GEOJSON_PATHS,
  TAANG_7_TOWNSHIPS,
  MAP_TILE_LAYERS,
  MAP_METRICS,
  NO_DATA_COLOR,
  TOWNSHIP_ZERO_RADIUS,
  TOWNSHIP_MIN_RADIUS,
  TOWNSHIP_MAX_RADIUS,
  CIRCLE_MIN_RADIUS,
  CIRCLE_MAX_RADIUS,
  escapeHtml,
  formatNum,
  canonicalizeTaangTownship,
  getTaangTownshipMyanmar,
  getTaangTownshipCoords,
  getTownshipFeatureProps,
  getVillageTractFeatureProps,
  buildTownshipIndex,
  matchTownshipRecord,
  buildVillageTractIndex,
  matchVillageTractRecord,
  isValidGps,
  computeTownshipBubbleRadius,
  computeCircleRadius,
  buildChoroplethScale,
  fetchGeoJsonSafe,
  buildFeatureTooltipHtml,
} from '../lib/populationMapUtils';

// ── Leaflet viewport controller (fitBounds, smooth flyTo, and zoom reset) ────
const MapViewController = ({ targetBounds, flyTarget, resetTrigger }) => {
  const map = useMap();

  useEffect(() => {
    if (targetBounds && typeof targetBounds.isValid === 'function' && targetBounds.isValid()) {
      map.fitBounds(targetBounds, { padding: [32, 32], maxZoom: 13, animate: true });
    }
  }, [map, targetBounds]);

  useEffect(() => {
    if (flyTarget?.center && Array.isArray(flyTarget.center)) {
      map.flyTo(flyTarget.center, flyTarget.zoom || TOWNSHIP_DRILL_ZOOM, { duration: 0.85 });
    }
  }, [map, flyTarget]);

  useEffect(() => {
    if (resetTrigger > 0) {
      map.flyTo(MAP_DEFAULT_CENTER, MAP_DEFAULT_ZOOM, { duration: 0.75 });
    }
  }, [map, resetTrigger]);

  return null;
};

// ── Non-interactive permanent label icon for GPS Bubble Heatmap mode ─────────
function createBubbleLabelIcon(name, valueText, hasData, radiusPx) {
  const topOffset = Math.max(12, Math.round(radiusPx) + 4);
  return L.divIcon({
    className: 'tps-bubble-label-wrapper',
    html: `<div style="transform:translate(-50%, ${topOffset}px);display:inline-flex;align-items:center;gap:5px;white-space:nowrap;background:rgba(255,255,255,0.95);border:1px solid ${hasData ? '#1A1A1A' : '#9CA3AF'};padding:2px 6px;box-shadow:0 2px 6px rgba(0,0,0,0.16);font-family:Inter,'Pyidaungsu',sans-serif;pointer-events:none;">
      <span style="font-size:10.5px;font-weight:700;color:${hasData ? '#111827' : '#6B7280'};">${escapeHtml(name)}</span>
      <span style="font-size:10px;font-family:'JetBrains Mono',monospace;font-weight:700;color:${hasData ? '#B91C1C' : '#9CA3AF'};">${escapeHtml(valueText)}</span>
    </div>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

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

// ── Proportional Circle Legend (shared by Level 1 Bubble Mode & Level 3 GPS) ─
const CircleScaleLegend = ({ title, maxVal, getColor, radiusFn, maxDisplayDiameter = 44, zeroLabel = null, footnote }) => {
  const sampleValues = useMemo(() => {
    if (!maxVal || maxVal <= 0) return [];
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
        {title}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
        {zeroLabel && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '10.5px', color: '#4B5563' }}>
            <div style={{ width: `${maxDisplayDiameter}px`, display: 'flex', justifyContent: 'center', alignItems: 'center', flexShrink: 0 }}>
              <span
                style={{
                  width: '12px',
                  height: '12px',
                  borderRadius: '9999px',
                  backgroundColor: NO_DATA_COLOR,
                  border: '1px solid #9CA3AF',
                  display: 'inline-block',
                }}
              />
            </div>
            <span style={{ fontFamily: 'var(--font-mono)' }}>{zeroLabel}</span>
          </div>
        )}
        {sampleValues.map((val) => {
          const r = radiusFn(val, maxVal);
          const displayD = Math.max(10, Math.min(maxDisplayDiameter, Math.round(r * 1.15)));
          return (
            <div key={val} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '10.5px', color: '#374151' }}>
              <div style={{ width: `${maxDisplayDiameter}px`, display: 'flex', justifyContent: 'center', alignItems: 'center', flexShrink: 0 }}>
                <span
                  style={{
                    width: `${displayD}px`,
                    height: `${displayD}px`,
                    borderRadius: '9999px',
                    backgroundColor: getColor(val),
                    border: '1.5px solid #1A1A1A',
                    opacity: 0.88,
                    display: 'inline-block',
                  }}
                />
              </div>
              <span style={{ fontFamily: 'var(--font-mono)' }}>{formatNum(val)}</span>
            </div>
          );
        })}
      </div>
      {footnote && (
        <div style={{ fontSize: '9.5px', color: '#6B7280', marginTop: '7px', paddingTop: '5px', borderTop: '1px solid #F3F4F6' }}>
          {footnote}
        </div>
      )}
    </div>
  );
};

// ── Main 3-Level Interactive Population Map Component ────────────────────────
const PopulationMap = ({ user }) => {
  // Active metric & basemap tile layer
  const [activeMetric, setActiveMetric] = useState('total_population');
  const [tileKey, setTileKey] = useState('standard');
  const [bannerDismissed, setBannerDismissed] = useState(false);

  // 3-level drill-down state
  const [selectedTownship, setSelectedTownship] = useState(null);
  const [selectedVt, setSelectedVt] = useState(null);
  const [targetBounds, setTargetBounds] = useState(null);
  const [flyTarget, setFlyTarget] = useState(null);
  const [resetTrigger, setResetTrigger] = useState(0);
  const [vtDrawerOpen, setVtDrawerOpen] = useState(true);
  const [unmappedDrawerOpen, setUnmappedDrawerOpen] = useState(true);

  // RPC states
  const [townshipStats, setTownshipStats] = useState([]);
  const [loadingL1, setLoadingL1] = useState(true);
  const [errorL1, setErrorL1] = useState(null);

  const [vtStats, setVtStats] = useState([]);
  const [loadingL2, setLoadingL2] = useState(false);
  const [errorL2, setErrorL2] = useState(null);

  const [villageStats, setVillageStats] = useState([]);
  const [loadingL3, setLoadingL3] = useState(false);
  const [errorL3, setErrorL3] = useState(null);

  // Optional MIMU GeoJSON boundary states (auto-upgrades Bubble Mode -> Polygon Mode when present)
  const [townshipGeo, setTownshipGeo] = useState({ status: 'loading', data: null, error: null });
  const [vtGeo, setVtGeo] = useState({ status: 'idle', data: null, error: null });

  const geoJsonLayerRef = useRef(null);

  const currentLevel = selectedVt ? 3 : selectedTownship ? 2 : 1;
  const activeTile = useMemo(
    () => MAP_TILE_LAYERS.find((t) => t.key === tileKey) || MAP_TILE_LAYERS[0],
    [tileKey]
  );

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

      const gpsPoints = rows.filter((r) => isValidGps(r.lat, r.lng)).map((r) => [Number(r.lat), Number(r.lng)]);
      if (gpsPoints.length === 1) {
        setFlyTarget({ center: gpsPoints[0], zoom: 13, ts: Date.now() });
      } else if (gpsPoints.length > 1) {
        setTargetBounds(L.latLngBounds(gpsPoints));
      }
    } catch (err) {
      console.error('get_population_by_village_ward error:', err);
      setErrorL3(err?.message || 'Could not load village/ward statistics.');
      setVillageStats([]);
    } finally {
      setLoadingL3(false);
    }
  }, []);

  // ── 2. Async GeoJSON Loaders (never blocks map rendering) ────────────────
  const loadTownshipGeo = useCallback(async (signal) => {
    setTownshipGeo({ status: 'loading', data: null, error: null });
    try {
      const res = await fetchGeoJsonSafe(GEOJSON_PATHS.townships, signal);
      if (signal?.aborted) return;
      setTownshipGeo({ status: res.status, data: res.data, error: res.error || null });
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setTownshipGeo({ status: 'missing', data: null, error: null });
    }
  }, []);

  const ensureVtGeo = useCallback(async () => {
    if (vtGeo.status === 'ok' || vtGeo.status === 'loading') return;
    setVtGeo({ status: 'loading', data: null, error: null });
    try {
      const res = await fetchGeoJsonSafe(GEOJSON_PATHS.villageTracts);
      setVtGeo({ status: res.status, data: res.data, error: res.error || null });
    } catch {
      setVtGeo({ status: 'missing', data: null, error: null });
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

  // All 7 Ta'ang townships (or scoped subset for single-township admins)
  const level1Rows = useMemo(() => {
    const isRestrictedTownship = user?.access_level === 'township' || user?.access_level === 'sub_township';
    if (isRestrictedTownship) {
      const allowedKeys = new Set(
        (user.allowed_townships || []).map((t) => canonicalizeTaangTownship(t).toLowerCase()).filter(Boolean)
      );
      if (townshipStats.length > 0) return townshipStats;
      return TAANG_7_TOWNSHIPS.filter((t) => allowedKeys.has(t.key.toLowerCase())).map((t) => ({
        township_name: t.key,
        township_name_mm: t.mm,
        total_population: 0,
        male_count: 0,
        female_count: 0,
        household_count: 0,
      }));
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

    const knownKeys = new Set(TAANG_7_TOWNSHIPS.map((t) => t.key.toLowerCase()));
    for (const row of townshipStats) {
      const k = canonicalizeTaangTownship(row.township_name || '').toLowerCase();
      if (k && !knownKeys.has(k)) merged.push(row);
    }
    return merged.sort((a, b) => (Number(b[activeMetric]) || 0) - (Number(a[activeMetric]) || 0));
  }, [townshipStats, townshipIndex, user?.access_level, user?.allowed_townships, activeMetric]);

  const hasTownshipPolygons = townshipGeo.status === 'ok' && Boolean(townshipGeo.data?.features?.length);

  const filteredVtGeo = useMemo(() => {
    if (!selectedTownship || vtGeo.status !== 'ok' || !vtGeo.data) return null;
    const targetKey = selectedTownship.key.toLowerCase();
    const features = vtGeo.data.features.filter((f) => {
      const { township } = getVillageTractFeatureProps(f);
      return township.toLowerCase() === targetKey;
    });
    return { type: 'FeatureCollection', features };
  }, [selectedTownship, vtGeo]);

  const hasVtPolygons = Boolean(filteredVtGeo?.features?.length);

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

  // Dynamic choropleth/bubble color & radius scale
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
      const coords = info.coords || getTaangTownshipCoords(info.key);
      setSelectedTownship({ ...info, coords });
      setSelectedVt(null);
      setVillageStats([]);
      setErrorL3(null);
      setVtDrawerOpen(true);

      if (info.bounds) {
        setFlyTarget(null);
        setTargetBounds(info.bounds);
      } else if (coords) {
        setTargetBounds(null);
        setFlyTarget({ center: coords, zoom: TOWNSHIP_DRILL_ZOOM, ts: Date.now() });
      }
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
      if (vtInfo.bounds) {
        setFlyTarget(null);
        setTargetBounds(vtInfo.bounds);
      } else {
        setTargetBounds(null);
      }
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
    setFlyTarget(null);
    setResetTrigger((n) => n + 1);
  }, []);

  const backToLevel2 = useCallback(() => {
    setSelectedVt(null);
    setVillageStats([]);
    setErrorL3(null);
    if (selectedTownship?.bounds) {
      setFlyTarget(null);
      setTargetBounds(selectedTownship.bounds);
    } else if (selectedTownship?.coords) {
      setTargetBounds(null);
      setFlyTarget({ center: selectedTownship.coords, zoom: TOWNSHIP_DRILL_ZOOM, ts: Date.now() });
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

  const handleTableRowClick = useCallback(
    (row) => {
      if (currentLevel === 1) {
        const key = canonicalizeTaangTownship(row.township_name || row.township_name_mm || '');
        if (!key) return;
        let bounds = null;
        if (hasTownshipPolygons) {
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
          coords: getTaangTownshipCoords(key),
          bounds,
        });
      } else if (currentLevel === 2) {
        const vtPcode = String(row.vt_pcode || '').trim();
        if (!vtPcode) return;
        let matchedFeature = null;
        let bounds = null;
        if (hasVtPolygons) {
          matchedFeature =
            filteredVtGeo.features.find((f) => {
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
    [currentLevel, hasTownshipPolygons, townshipGeo, hasVtPolygons, filteredVtGeo, vtIndex, drillToTownship, drillToVillageTract]
  );

  // ── 5. Leaflet Polygon Styling & Interactions (when GeoJSON exists) ──────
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
              coords: getTaangTownshipCoords(canonical),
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

  // Active polygon GeoJSON (when present)
  const activePolygonData = useMemo(() => {
    if (currentLevel === 1) return hasTownshipPolygons ? townshipGeo.data : null;
    if (currentLevel === 2) {
      if (hasVtPolygons) return filteredVtGeo;
      if (hasTownshipPolygons && selectedTownship?.key) {
        const match = townshipGeo.data.features.filter(
          (f) => getTownshipFeatureProps(f).canonical.toLowerCase() === selectedTownship.key.toLowerCase()
        );
        if (match.length > 0) return { type: 'FeatureCollection', features: match };
      }
      return null;
    }
    return level3BackdropGeo;
  }, [currentLevel, hasTownshipPolygons, townshipGeo, hasVtPolygons, filteredVtGeo, selectedTownship, level3BackdropGeo]);

  const geoLayerKey = `L${currentLevel}-${selectedTownship?.key || 'all'}-${selectedVt?.vtPcode || 'none'}-${activeMetric}-${activeRecords.length}-${vtGeo.status}`;

  const isBubbleFallbackL1 = currentLevel === 1 && !hasTownshipPolygons;
  const isBubbleFallbackL2 = currentLevel === 2 && !hasVtPolygons;
  const showModeBanner =
    !bannerDismissed &&
    townshipGeo.status !== 'loading' &&
    (!hasTownshipPolygons || (currentLevel === 2 && vtGeo.status === 'missing'));

  const isBusy = loadingL1 || loadingL2 || loadingL3;
  const activeRpcError = currentLevel === 3 ? errorL3 : currentLevel === 2 ? errorL2 : errorL1;

  const scopeBadgeText = useMemo(() => {
    if (user?.access_level === 'township' || user?.access_level === 'sub_township') {
      return (user.allowed_townships || []).join(', ') || 'Township Scope';
    }
    if (user?.access_level === 'district' || user?.access_level === 'viewer') {
      return (user.allowed_districts || []).join(', ') || 'District Scope';
    }
    return "7 Ta'ang Administrative Townships";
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
        .tps-bubble-label-wrapper {
          background: transparent !important;
          border: none !important;
        }
        .leaflet-container {
          font-family: 'Inter', 'Pyidaungsu', system-ui, sans-serif;
          background: #E5E7EB;
        }
      `}</style>

      {/* ── Page Header ─────────────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2 mb-1">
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
            <span
              style={{
                fontSize: '9.5px',
                fontWeight: '600',
                padding: '2px 7px',
                border: '1px solid #D1D5DB',
                backgroundColor: '#F9FAFB',
                color: '#4B5563',
                letterSpacing: '0.04em',
                textTransform: 'uppercase',
              }}
            >
              {hasTownshipPolygons ? 'Polygon Choropleth' : 'GPS Bubble Heatmap'}
            </span>
          </div>
          <p style={{ margin: 0, color: '#737373', fontSize: '11px', fontWeight: '500', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            3-Level Drill-Down Heatmap &amp; GPS Map · {scopeBadgeText}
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

      {/* ── Breadcrumb + Back Button + Metric & Tile Switchers ─────────────── */}
      <div
        style={{
          backgroundColor: '#FFFFFF',
          border: '1px solid #E5E7EB',
          padding: '14px 16px',
        }}
        className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3"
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

        {/* Right: Metric Switcher + Map Tile Switcher */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-wrap items-center gap-1">
            <span style={{ fontSize: '10px', fontWeight: '600', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.05em', marginRight: '3px' }}>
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
                    padding: '5px 10px',
                    fontSize: '11px',
                    fontWeight: active ? '600' : '500',
                    border: active ? '1px solid #1A1A1A' : '1px solid #E5E7EB',
                    backgroundColor: active ? '#1A1A1A' : '#FFFFFF',
                    color: active ? '#FFFFFF' : '#4B5563',
                    cursor: 'pointer',
                  }}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1 border-l border-gray-200 pl-3">
            <span style={{ fontSize: '10px', fontWeight: '600', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.05em', marginRight: '3px' }}>
              Map:
            </span>
            {MAP_TILE_LAYERS.map((t) => {
              const active = tileKey === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setTileKey(t.key)}
                  style={{
                    padding: '5px 9px',
                    fontSize: '10.5px',
                    fontWeight: active ? '600' : '500',
                    border: active ? '1px solid #1A1A1A' : '1px solid #E5E7EB',
                    backgroundColor: active ? '#F3F4F6' : '#FFFFFF',
                    color: active ? '#111827' : '#6B7280',
                    cursor: 'pointer',
                  }}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* ── Non-blocking, Dismissible Mode Info Banner ─────────────────────── */}
      {showModeBanner && (
        <div
          style={{
            border: '1px solid #BFDBFE',
            backgroundColor: '#EFF6FF',
            padding: '9px 14px',
            fontSize: '11.5px',
            color: '#1E3A8A',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
          }}
        >
          <div className="flex items-center gap-2">
            <Info size={14} className="shrink-0 text-blue-700" />
            <span>
              <strong>GPS Bubble Heatmap Mode:</strong> Showing live interactive markers for all 7 Ta&apos;ang townships.
              Place <code style={{ fontFamily: 'var(--font-mono)', fontSize: '11px' }}>public/data/taang_7_townships.json</code> and{' '}
              <code style={{ fontFamily: 'var(--font-mono)', fontSize: '11px' }}>public/data/taang_village_tracts.json</code> to automatically upgrade to Polygon Choropleth Mode.
            </span>
          </div>
          <button
            type="button"
            aria-label="Dismiss map mode notice"
            onClick={() => setBannerDismissed(true)}
            style={{
              border: 'none',
              background: 'none',
              padding: '2px',
              color: '#1E40AF',
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}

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

      {/* ── Live Interactive Leaflet Map Canvas (ALWAYS RENDERED) ──────────── */}
      <div
        style={{
          position: 'relative',
          border: '1px solid #E5E7EB',
          backgroundColor: '#FFFFFF',
          overflow: 'hidden',
        }}
      >
        <div className="relative w-full h-[560px] xl:h-[620px]" style={{ minHeight: '550px' }}>
          <MapContainer
            center={MAP_DEFAULT_CENTER}
            zoom={MAP_DEFAULT_ZOOM}
            scrollWheelZoom
            style={{ width: '100%', height: '100%', minHeight: '550px', zIndex: 1 }}
          >
            <TileLayer
              key={activeTile.key}
              attribution={activeTile.attribution}
              url={activeTile.url}
              maxZoom={activeTile.maxZoom}
            />
            <MapViewController targetBounds={targetBounds} flyTarget={flyTarget} resetTrigger={resetTrigger} />

            {/* Polygon Choropleth Layer (Levels 1 & 2 when GeoJSON exists, or Level 3 boundary backdrop) */}
            {activePolygonData && (
              <GeoJSON
                ref={geoJsonLayerRef}
                key={geoLayerKey}
                data={activePolygonData}
                style={stylePolygon}
                onEachFeature={onEachPolygon}
              />
            )}

            {/* LEVEL 1 FALLBACK: Proportional GPS Bubble Heatmap for the 7 Ta'ang Townships */}
            {isBubbleFallbackL1 &&
              level1Rows.map((row) => {
                const key = canonicalizeTaangTownship(row.township_name || row.township_name_mm || '');
                const coords = getTaangTownshipCoords(key);
                if (!coords) return null;

                const metricVal = Number(row[activeMetric]) || 0;
                const hasData = metricVal > 0;
                const radius = computeTownshipBubbleRadius(metricVal, choroplethScale.maxVal);
                const fillColor = choroplethScale.getColor(metricVal);
                const nameMm = row.township_name_mm || getTaangTownshipMyanmar(key);
                const tooltipHtml = buildFeatureTooltipHtml({
                  title: key,
                  subtitle: nameMm !== key ? nameMm : '',
                  badge: hasData ? 'Click to Drill Down' : 'No Data Yet',
                  coordsText: `${coords[0].toFixed(4)}, ${coords[1].toFixed(4)}`,
                  record: row,
                  activeMetricKey: activeMetric,
                });

                return (
                  <React.Fragment key={`ts-bubble-${key}`}>
                    <CircleMarker
                      center={coords}
                      radius={radius}
                      pathOptions={{
                        fillColor,
                        fillOpacity: hasData ? 0.8 : 0.65,
                        color: hasData ? '#7C2D12' : '#6B7280',
                        weight: hasData ? 2 : 1.5,
                      }}
                      eventHandlers={{
                        mouseover: (e) => {
                          e.target.setStyle({ weight: 3.5, color: '#111827', fillOpacity: 0.94 });
                          e.target.bringToFront();
                        },
                        mouseout: (e) => {
                          e.target.setStyle({
                            weight: hasData ? 2 : 1.5,
                            color: hasData ? '#7C2D12' : '#6B7280',
                            fillOpacity: hasData ? 0.8 : 0.65,
                          });
                        },
                        click: () => {
                          drillToTownship({
                            key,
                            nameMm,
                            coords,
                            bounds: null,
                          });
                        },
                      }}
                    >
                      <Tooltip sticky direction="auto" opacity={0.97} className="tps-map-tooltip">
                        <div dangerouslySetInnerHTML={{ __html: tooltipHtml }} />
                      </Tooltip>
                    </CircleMarker>

                    {/* Permanent clean label showing Township Name & active metric count */}
                    <Marker
                      position={coords}
                      interactive={false}
                      icon={createBubbleLabelIcon(key, formatNum(metricVal), hasData, radius)}
                    />
                  </React.Fragment>
                );
              })}

            {/* LEVEL 2 FALLBACK: Focused Township Anchor Ring when VT GeoJSON is absent */}
            {isBubbleFallbackL2 && selectedTownship?.coords && (
              <>
                <CircleMarker
                  center={selectedTownship.coords}
                  radius={34}
                  pathOptions={{
                    fillColor: '#EA580C',
                    fillOpacity: 0.16,
                    color: '#1A1A1A',
                    weight: 2,
                    dashArray: '6 4',
                  }}
                >
                  <Tooltip sticky direction="auto" opacity={0.97} className="tps-map-tooltip">
                    <div
                      dangerouslySetInnerHTML={{
                        __html: buildFeatureTooltipHtml({
                          title: selectedTownship.key,
                          subtitle: selectedTownship.nameMm,
                          badge: `${vtStats.length} Village Tracts / Towns`,
                          coordsText: `${selectedTownship.coords[0].toFixed(4)}, ${selectedTownship.coords[1].toFixed(4)}`,
                          record: {
                            total_population: kpiSummary.population,
                            household_count: kpiSummary.households,
                            male_count: kpiSummary.male,
                            female_count: kpiSummary.female,
                          },
                          activeMetricKey: activeMetric,
                        }),
                      }}
                    />
                  </Tooltip>
                </CircleMarker>
                <Marker
                  position={selectedTownship.coords}
                  interactive={false}
                  icon={createBubbleLabelIcon(
                    selectedTownship.key,
                    `${vtStats.length} Tracts`,
                    kpiSummary.population > 0,
                    34
                  )}
                />
              </>
            )}

            {/* LEVEL 3: Proportional GPS CircleMarkers for Wards & Villages */}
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

          {/* Loading Spinner Overlay */}
          {isBusy && (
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

          {/* LEVEL 2 FALLBACK: Interactive Clickable Village Tracts Panel overlaid on Map */}
          {isBubbleFallbackL2 && (
            <div
              style={{
                position: 'absolute',
                top: '12px',
                left: '52px',
                zIndex: 455,
                width: '285px',
                maxWidth: 'calc(100% - 68px)',
                backgroundColor: 'rgba(255, 255, 255, 0.97)',
                border: '1px solid #1A1A1A',
                boxShadow: '0 6px 18px rgba(0,0,0,0.14)',
              }}
            >
              <button
                type="button"
                onClick={() => setVtDrawerOpen((v) => !v)}
                style={{
                  width: '100%',
                  border: 'none',
                  backgroundColor: '#FAFAFA',
                  borderBottom: vtDrawerOpen ? '1px solid #E5E7EB' : 'none',
                  padding: '8px 10px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  cursor: 'pointer',
                  fontSize: '10.5px',
                  fontWeight: '700',
                  color: '#1A1A1A',
                  textTransform: 'uppercase',
                  letterSpacing: '0.04em',
                }}
              >
                <span className="flex items-center gap-1.5">
                  <Layers size={12} />
                  {selectedTownship?.key} Tracts ({vtStats.length})
                </span>
                {vtDrawerOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>
              {vtDrawerOpen && (
                <div style={{ maxHeight: '280px', overflowY: 'auto' }}>
                  {loadingL2 ? (
                    <div style={{ padding: '12px', fontSize: '11px', color: '#6B7280' }}>Loading tracts...</div>
                  ) : vtStats.length === 0 ? (
                    <div style={{ padding: '12px', fontSize: '11px', color: '#6B7280' }}>No records in this township yet.</div>
                  ) : (
                    vtStats.map((vt, i) => {
                      const val = Number(vt[activeMetric]) || 0;
                      return (
                        <button
                          key={`${vt.vt_pcode}-${i}`}
                          type="button"
                          onClick={() => handleTableRowClick(vt)}
                          className="w-full text-left hover:bg-gray-100 transition-colors"
                          style={{
                            border: 'none',
                            borderTop: i > 0 ? '1px solid #F3F4F6' : 'none',
                            backgroundColor: 'transparent',
                            padding: '7px 10px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '8px',
                            cursor: 'pointer',
                            fontSize: '11px',
                          }}
                        >
                          <span className="flex items-center gap-1.5 min-w-0">
                            <span
                              style={{
                                width: '9px',
                                height: '9px',
                                borderRadius: '9999px',
                                backgroundColor: choroplethScale.getColor(val),
                                border: '1px solid #374151',
                                flexShrink: 0,
                              }}
                            />
                            <span style={{ color: '#111827', fontWeight: '500', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {vt.vt_name}
                            </span>
                          </span>
                          <span className="flex items-center gap-1 shrink-0" style={{ fontFamily: 'var(--font-mono)', fontWeight: '700', color: '#111827', fontSize: '10.5px' }}>
                            {formatNum(val)}
                            <ChevronRight size={12} className="text-gray-400" />
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}

          {/* LEVEL 3: Collapsible "Unmapped Villages (No GPS)" Drawer */}
          {currentLevel === 3 && unmappedVillages.length > 0 && (
            <div
              style={{
                position: 'absolute',
                top: '12px',
                left: '52px',
                zIndex: 455,
                width: '265px',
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

          {/* Floating Bottom-Right Legend (adapts to Bubble Mode, Polygon Mode, or Level 3 GPS) */}
          <div
            style={{
              position: 'absolute',
              bottom: '16px',
              right: '16px',
              zIndex: 450,
              backgroundColor: 'rgba(255, 255, 255, 0.96)',
              border: '1px solid #1A1A1A',
              padding: '10px 12px',
              minWidth: '168px',
              boxShadow: '0 4px 14px rgba(0, 0, 0, 0.14)',
            }}
          >
            {currentLevel === 3 ? (
              <CircleScaleLegend
                title={`${activeMetricMeta.label} (GPS)`}
                maxVal={choroplethScale.maxVal}
                getColor={choroplethScale.getColor}
                radiusFn={computeCircleRadius}
                maxDisplayDiameter={34}
                footnote={`Radius ${CIRCLE_MIN_RADIUS}px – ${CIRCLE_MAX_RADIUS}px`}
              />
            ) : isBubbleFallbackL1 ? (
              <CircleScaleLegend
                title={`${activeMetricMeta.label}`}
                maxVal={choroplethScale.maxVal}
                getColor={choroplethScale.getColor}
                radiusFn={computeTownshipBubbleRadius}
                maxDisplayDiameter={40}
                zeroLabel="0 (Unreported)"
                footnote={`Bubbles ${TOWNSHIP_MIN_RADIUS}px – ${TOWNSHIP_MAX_RADIUS}px · Click to drill down`}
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
                  {currentLevel === 1 ? 'Click a township to drill down' : 'Click a village tract for Level 3'}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* ── Companion 3-Level Interactive Table (synchronized with map) ────── */}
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
                ? 'Click any township circle or row to drill down into Village Tracts & Towns'
                : 'Click any row or map tract to view Wards & Villages (Level 3)'}
            </span>
          )}
        </div>

        <div className="tps-responsive-table" style={{ marginBottom: 0, border: 'none' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: '620px' }}>
            <thead>
              <tr style={{ backgroundColor: '#FAFAFA', borderBottom: '1px solid #E5E7EB' }}>
                <th style={{ padding: '10px 14px', textAlign: 'left', fontSize: '10px', fontWeight: '600', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.05em' }}>#</th>
                <th style={{ padding: '10px 14px', textAlign: 'left', fontSize: '10px', fontWeight: '600', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                  {currentLevel === 3 ? 'Ward / Village' : currentLevel === 2 ? 'Village Tract / Town' : "Ta'ang Township"}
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
