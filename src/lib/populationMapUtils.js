// Pure GIS, 3-level choropleth & proportional circle-radius scaling,
// Ta'ang 7-Township GPS coordinates, tile layers, and XSS-safe tooltip utilities.

export const MAP_DEFAULT_CENTER = [23.25, 97.45];
export const MAP_DEFAULT_ZOOM = 9;
export const TOWNSHIP_DRILL_ZOOM = 11;

export const GEOJSON_PATHS = {
  townships: '/data/taang_7_townships.json',
  villageTracts: '/data/taang_village_tracts.json',
};

export const TAANG_TOWNSHIP_COORDS = {
  Namhsan:   [22.9667, 97.1667],
  Namkham:   [23.8350, 97.6800],
  Manton:    [23.2450, 97.1150],
  Namtu:     [23.0890, 97.4000],
  Mongwee:   [23.5850, 97.6450],
  Mongbaw:   [23.7200, 98.1800],
  Mongngawt: [22.7350, 97.0350],
};

export const TAANG_7_TOWNSHIPS = [
  { key: 'Namhsan',   mm: 'နမ့်ဆန် မြို့နယ်',  pcode: 'MMR015016', coords: TAANG_TOWNSHIP_COORDS.Namhsan },
  { key: 'Namkham',   mm: 'နမ့်ခမ်း မြို့နယ်',  pcode: 'MMR015010', coords: TAANG_TOWNSHIP_COORDS.Namkham },
  { key: 'Manton',    mm: 'မန်တုံ မြို့နယ်',    pcode: 'MMR015019', coords: TAANG_TOWNSHIP_COORDS.Manton },
  { key: 'Namtu',     mm: 'နမ္မတူ မြို့နယ်',    pcode: 'MMR015015', coords: TAANG_TOWNSHIP_COORDS.Namtu },
  { key: 'Mongwee',   mm: 'မိုင်းဝီး မြို့နယ်',  pcode: '',          coords: TAANG_TOWNSHIP_COORDS.Mongwee },
  { key: 'Mongbaw',   mm: 'မိုင်းဘော် မြို့နယ်', pcode: '',          coords: TAANG_TOWNSHIP_COORDS.Mongbaw },
  { key: 'Mongngawt', mm: 'မိုင်းငေါ့ မြို့နယ်', pcode: '',          coords: TAANG_TOWNSHIP_COORDS.Mongngawt },
];

export const MAP_TILE_LAYERS = [
  {
    key: 'standard',
    label: 'Standard',
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19,
  },
  {
    key: 'terrain',
    label: 'Terrain',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution: 'Map data: &copy; OpenStreetMap contributors, SRTM | Map style: &copy; OpenTopoMap (CC-BY-SA)',
    maxZoom: 17,
  },
  {
    key: 'satellite',
    label: 'Satellite',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics',
    maxZoom: 18,
  },
];

export const MAP_METRICS = [
  { key: 'total_population', label: 'Total Population', mmLabel: 'လူဦးရေပေါင်း' },
  { key: 'household_count',  label: 'Households',       mmLabel: 'အိမ်ထောင်စု' },
  { key: 'male_count',       label: 'Male',             mmLabel: 'ကျား' },
  { key: 'female_count',     label: 'Female',           mmLabel: 'မ' },
];

export const NO_DATA_COLOR = '#E5E7EB';

// Accessible 6-step sequential palette (light warm yellow/orange -> deep crimson)
export const CHOROPLETH_PALETTE = [
  '#FEF3C7',
  '#FDE68A',
  '#FDBA74',
  '#FB923C',
  '#EA580C',
  '#991B1B',
];

export const TOWNSHIP_ZERO_RADIUS = 10;
export const TOWNSHIP_MIN_RADIUS = 16;
export const TOWNSHIP_MAX_RADIUS = 45;

export const CIRCLE_MIN_RADIUS = 6;
export const CIRCLE_MAX_RADIUS = 24;

const TOWNSHIP_ALIAS_MAP = new Map([
  ['namhsan', 'Namhsan'],
  ['namhsan township', 'Namhsan'],
  ['နမ့်ဆန်', 'Namhsan'],
  ['နမ့်ဆန် မြို့နယ်', 'Namhsan'],
  ['mmr015016', 'Namhsan'],

  ['namkham', 'Namkham'],
  ['namkham township', 'Namkham'],
  ['namhkan', 'Namkham'],
  ['nanhkan', 'Namkham'],
  ['နမ့်ခမ်း', 'Namkham'],
  ['နမ့်ခမ်း မြို့နယ်', 'Namkham'],
  ['mmr015010', 'Namkham'],

  ['manton', 'Manton'],
  ['manton township', 'Manton'],
  ['mantong', 'Manton'],
  ['မန်တုံ', 'Manton'],
  ['မန်တုံ မြို့နယ်', 'Manton'],
  ['mmr015019', 'Manton'],

  ['namtu', 'Namtu'],
  ['namtu township', 'Namtu'],
  ['နမ္မတူ', 'Namtu'],
  ['နမ္မတူ မြို့နယ်', 'Namtu'],
  ['mmr015015', 'Namtu'],

  ['mongwee', 'Mongwee'],
  ['mong wee', 'Mongwee'],
  ['mongwee township', 'Mongwee'],
  ['မိုင်းဝီး', 'Mongwee'],
  ['မိုင်းဝီး မြို့နယ်', 'Mongwee'],

  ['mongbaw', 'Mongbaw'],
  ['mong baw', 'Mongbaw'],
  ['mongbaw township', 'Mongbaw'],
  ['မိုင်းဘော်', 'Mongbaw'],
  ['မိုင်းဘော် မြို့နယ်', 'Mongbaw'],

  ['mongngawt', 'Mongngawt'],
  ['mong ngawt', 'Mongngawt'],
  ['mongngawt township', 'Mongngawt'],
  ['မိုင်းငေါ့', 'Mongngawt'],
  ['မိုင်းငေါ့ မြို့နယ်', 'Mongngawt'],
]);

/**
 * Escapes arbitrary strings before interpolating into Leaflet HTML tooltips
 * or DivIcon labels to prevent XSS from untrusted properties or DB strings.
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatNum(value) {
  const n = Number(value) || 0;
  return n.toLocaleString('en-US');
}

export function canonicalizeTaangTownship(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw.replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
  return TOWNSHIP_ALIAS_MAP.get(cleaned.toLowerCase()) || cleaned;
}

export function getTaangTownshipMyanmar(canonicalKey) {
  const match = TAANG_7_TOWNSHIPS.find((t) => t.key === canonicalKey);
  return match ? match.mm : canonicalKey;
}

export function getTaangTownshipCoords(canonicalKey) {
  const canonical = canonicalizeTaangTownship(canonicalKey);
  return TAANG_TOWNSHIP_COORDS[canonical] || null;
}

/**
 * Normalizes Myanmar or English Village Tract / Ward names for resilient matching.
 */
export function normalizeLocationName(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/(မြို့နယ်|မြို့ပေါ်ရပ်ကွက်များ|ကျေးရွာအုပ်စု|အုပ်စု|ရပ်ကွက်|ကျေးရွာ|ရွာ)/g, '')
    .replace(/\b(township|village\s*tract|town|ward|vt)\b/gi, '')
    .replace(/[()[\],၊.-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function getTownshipFeatureProps(feature) {
  const p = feature?.properties || {};
  const rawName = String(p.taang_township || p.TAANG_TOWNSHIP || p.TS || p.ts || p.NAME || p.name || '').trim();
  const canonical = canonicalizeTaangTownship(rawName || String(p.TS_MMR || p.TS_PCODE || ''));
  const pcode = String(p.TS_PCODE || p.ts_pcode || p.PCODE || '').trim();
  const nameMm = String(p.TS_MMR || p.TS_MMR4 || p.taang_township_mm || getTaangTownshipMyanmar(canonical) || '').trim();
  return {
    canonical,
    nameEn: canonical || rawName,
    nameMm,
    pcode,
  };
}

export function getVillageTractFeatureProps(feature) {
  const p = feature?.properties || {};
  const vtPcode = String(p.VT_PCODE || p.vt_pcode || p.TOWN_PCODE || p.PCODE || p.pcode || '').trim();
  const rawTs = String(p.taang_township || p.TAANG_TOWNSHIP || p.TS || p.ts || p.TS_MMR || p.TS_PCODE || '').trim();
  const township = canonicalizeTaangTownship(rawTs);
  const nameEn = String(p.VT || p.vt || p.TOWN || p.NAME || p.name || '').trim();
  const nameMm = String(p.VT_MMR || p.VT_MMR4 || p.TOWN_MMR || p.vt_mmr || '').trim();
  const isTown = Boolean(p.is_town || p.IS_TOWN || /\btown\b/i.test(nameEn) || /မြို့ပေါ်/.test(nameMm));
  return {
    vtPcode,
    township,
    nameEn,
    nameMm,
    isTown,
  };
}

export function buildTownshipIndex(rows = []) {
  const byCanonical = new Map();
  for (const row of rows) {
    if (!row) continue;
    const key = canonicalizeTaangTownship(row.township_name || row.township_name_mm || '');
    if (key) byCanonical.set(key.toLowerCase(), row);
  }
  return byCanonical;
}

export function matchTownshipRecord(feature, index) {
  if (!index) return null;
  const { canonical, nameMm } = getTownshipFeatureProps(feature);
  if (canonical && index.has(canonical.toLowerCase())) {
    return index.get(canonical.toLowerCase());
  }
  const mmCanonical = canonicalizeTaangTownship(nameMm);
  if (mmCanonical && index.has(mmCanonical.toLowerCase())) {
    return index.get(mmCanonical.toLowerCase());
  }
  return null;
}

export function buildVillageTractIndex(rows = []) {
  const byPcode = new Map();
  const byName = new Map();
  let townRow = null;
  for (const row of rows) {
    if (!row) continue;
    const pcode = String(row.vt_pcode || '').trim().toUpperCase();
    if (pcode) byPcode.set(pcode, row);
    if (row.is_town) townRow = row;
    const norm = normalizeLocationName(row.vt_name);
    if (norm && !byName.has(norm)) byName.set(norm, row);
  }
  return { byPcode, byName, townRow };
}

export function matchVillageTractRecord(feature, index) {
  if (!index) return null;
  const { vtPcode, nameMm, nameEn, isTown } = getVillageTractFeatureProps(feature);
  if (vtPcode && index.byPcode.has(vtPcode.toUpperCase())) {
    return index.byPcode.get(vtPcode.toUpperCase());
  }
  const mmNorm = normalizeLocationName(nameMm);
  if (mmNorm && index.byName.has(mmNorm)) return index.byName.get(mmNorm);
  const enNorm = normalizeLocationName(nameEn);
  if (enNorm && index.byName.has(enNorm)) return index.byName.get(enNorm);
  if (isTown && index.townRow) return index.townRow;
  return null;
}

export function isValidGps(lat, lng) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  return (
    lat !== null &&
    lat !== undefined &&
    lng !== null &&
    lng !== undefined &&
    Number.isFinite(nLat) &&
    Number.isFinite(nLng) &&
    nLat >= -90 &&
    nLat <= 90 &&
    nLng >= -180 &&
    nLng <= 180 &&
    !(nLat === 0 && nLng === 0)
  );
}

/**
 * Level 1 GPS Bubble Heatmap radius: 10px for 0/unreported, or area-proportional
 * clamped strictly between 16px and 45px for positive values.
 */
export function computeTownshipBubbleRadius(value, maxValue) {
  const v = Number(value) || 0;
  if (v <= 0) return TOWNSHIP_ZERO_RADIUS;
  const max = Math.max(1, Number(maxValue) || 1);
  const ratio = Math.min(1, v / max);
  const radius = TOWNSHIP_MIN_RADIUS + Math.sqrt(ratio) * (TOWNSHIP_MAX_RADIUS - TOWNSHIP_MIN_RADIUS);
  return Math.max(TOWNSHIP_MIN_RADIUS, Math.min(TOWNSHIP_MAX_RADIUS, Math.round(radius * 10) / 10));
}

/**
 * Level 3 Village/Ward GPS CircleMarker radius clamped strictly between 6px and 24px.
 */
export function computeCircleRadius(value, maxValue) {
  const v = Math.max(0, Number(value) || 0);
  const max = Math.max(1, Number(maxValue) || 1);
  if (v <= 0) return CIRCLE_MIN_RADIUS;
  const ratio = Math.min(1, v / max);
  const radius = CIRCLE_MIN_RADIUS + Math.sqrt(ratio) * (CIRCLE_MAX_RADIUS - CIRCLE_MIN_RADIUS);
  return Math.max(CIRCLE_MIN_RADIUS, Math.min(CIRCLE_MAX_RADIUS, Math.round(radius * 10) / 10));
}

function niceRound(n) {
  if (n <= 10) return Math.max(1, Math.ceil(n));
  const magnitude = Math.pow(10, Math.floor(Math.log10(n)));
  const scaled = n / magnitude;
  if (scaled <= 1.2) return Math.ceil(1.2 * magnitude);
  if (scaled <= 2) return 2 * magnitude;
  if (scaled <= 2.5) return Math.ceil(2.5 * magnitude);
  if (scaled <= 5) return 5 * magnitude;
  return 10 * magnitude;
}

export function buildChoroplethScale(values = []) {
  const positives = values
    .map((v) => Number(v) || 0)
    .filter((v) => v > 0)
    .sort((a, b) => a - b);

  if (positives.length === 0) {
    return {
      maxVal: 0,
      getColor: () => NO_DATA_COLOR,
      legendItems: [{ color: NO_DATA_COLOR, label: '0 (No Data)' }],
    };
  }

  const maxVal = positives[positives.length - 1];
  const minVal = positives[0];
  const stepCount = CHOROPLETH_PALETTE.length;
  const thresholds = [];

  for (let i = 1; i < stepCount; i++) {
    const frac = i / stepCount;
    const raw = positives.length >= stepCount
      ? positives[Math.min(positives.length - 1, Math.floor(frac * positives.length))]
      : minVal + frac * (maxVal - minVal);
    const rounded = niceRound(raw);
    if (rounded > 0 && rounded < maxVal && (thresholds.length === 0 || rounded > thresholds[thresholds.length - 1])) {
      thresholds.push(rounded);
    }
  }

  const activeColors = thresholds.length === 0
    ? [CHOROPLETH_PALETTE[3]]
    : CHOROPLETH_PALETTE.slice(CHOROPLETH_PALETTE.length - (thresholds.length + 1));

  const getColor = (value) => {
    const n = Number(value) || 0;
    if (n <= 0) return NO_DATA_COLOR;
    for (let i = 0; i < thresholds.length; i++) {
      if (n <= thresholds[i]) return activeColors[i];
    }
    return activeColors[activeColors.length - 1];
  };

  const legendItems = [{ color: NO_DATA_COLOR, label: '0 (No Data)' }];
  if (thresholds.length === 0) {
    legendItems.push({ color: activeColors[0], label: `1 – ${formatNum(maxVal)}` });
  } else {
    let prev = 1;
    for (let i = 0; i < thresholds.length; i++) {
      const upper = thresholds[i];
      legendItems.push({
        color: activeColors[i],
        label: prev === upper ? formatNum(upper) : `${formatNum(prev)} – ${formatNum(upper)}`,
      });
      prev = upper + 1;
    }
    legendItems.push({
      color: activeColors[activeColors.length - 1],
      label: `${formatNum(prev)}+`,
    });
  }

  return { maxVal, getColor, legendItems };
}

/**
 * Safely fetches a static GeoJSON FeatureCollection from public/data/.
 * Handles 404 and SPA index.html rewrites cleanly without throwing.
 */
export async function fetchGeoJsonSafe(url, signal) {
  const res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  if (res.status === 404) {
    return { status: 'missing', data: null };
  }
  if (!res.ok) {
    return { status: 'error', data: null, error: `HTTP ${res.status} while loading ${url}` };
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    return { status: 'missing', data: null };
  }

  let parsed;
  try {
    parsed = await res.json();
  } catch {
    return { status: 'missing', data: null };
  }

  if (!parsed || parsed.type !== 'FeatureCollection' || !Array.isArray(parsed.features)) {
    return {
      status: 'error',
      data: null,
      error: `Invalid GeoJSON format in ${url} (expected a FeatureCollection).`,
    };
  }

  return { status: 'ok', data: parsed };
}

/**
 * Builds an XSS-safe HTML tooltip string for Polygon and CircleMarker layers.
 */
export function buildFeatureTooltipHtml({ title, subtitle, pcode, badge, coordsText, record, activeMetricKey }) {
  const pop = Number(record?.total_population) || 0;
  const hh = Number(record?.household_count) || 0;
  const male = Number(record?.male_count) || 0;
  const female = Number(record?.female_count) || 0;
  const malePct = pop > 0 ? ((male / pop) * 100).toFixed(1) : '0.0';
  const femalePct = pop > 0 ? ((female / pop) * 100).toFixed(1) : '0.0';
  const sexRatio = female > 0 ? ((male / female) * 100).toFixed(1) : '—';

  const rowStyle = (key) =>
    key === activeMetricKey
      ? 'display:flex;justify-content:space-between;gap:16px;font-weight:700;color:#111827;'
      : 'display:flex;justify-content:space-between;gap:16px;color:#4B5563;';

  return `
    <div style="font-family:Inter,'Pyidaungsu',sans-serif;min-width:210px;padding:2px;">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <div style="font-size:12px;font-weight:700;color:#111827;line-height:1.35;">${escapeHtml(title || 'Unknown Area')}</div>
        ${badge ? `<span style="font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;padding:1px 5px;border:1px solid #D1D5DB;background:#F9FAFB;color:#374151;">${escapeHtml(badge)}</span>` : ''}
      </div>
      ${subtitle ? `<div style="font-size:11px;color:#374151;margin-top:1px;">${escapeHtml(subtitle)}</div>` : ''}
      ${pcode ? `<div style="font-size:10px;font-family:'JetBrains Mono',monospace;color:#6B7280;margin-top:2px;margin-bottom:6px;padding-bottom:5px;border-bottom:1px solid #E5E7EB;">${escapeHtml(pcode)}</div>` : '<div style="margin-bottom:6px;border-bottom:1px solid #E5E7EB;"></div>'}
      <div style="display:flex;flex-direction:column;gap:3px;font-size:11px;">
        <div style="${rowStyle('total_population')}">
          <span>Population</span>
          <span style="font-family:'JetBrains Mono',monospace;">${escapeHtml(formatNum(pop))}</span>
        </div>
        <div style="${rowStyle('household_count')}">
          <span>Households</span>
          <span style="font-family:'JetBrains Mono',monospace;">${escapeHtml(formatNum(hh))}</span>
        </div>
        <div style="${rowStyle('male_count')}">
          <span>Male</span>
          <span style="font-family:'JetBrains Mono',monospace;">${escapeHtml(formatNum(male))} (${escapeHtml(malePct)}%)</span>
        </div>
        <div style="${rowStyle('female_count')}">
          <span>Female</span>
          <span style="font-family:'JetBrains Mono',monospace;">${escapeHtml(formatNum(female))} (${escapeHtml(femalePct)}%)</span>
        </div>
        <div style="display:flex;justify-content:space-between;gap:16px;color:#4B5563;margin-top:2px;padding-top:3px;border-top:1px dashed #E5E7EB;">
          <span>Sex Ratio</span>
          <span style="font-family:'JetBrains Mono',monospace;">${escapeHtml(sexRatio === '—' ? '—' : `${sexRatio} M/100F`)}</span>
        </div>
      </div>
      ${coordsText ? `<div style="margin-top:5px;padding-top:4px;border-top:1px solid #F3F4F6;font-size:9.5px;font-family:'JetBrains Mono',monospace;color:#6B7280;">GPS: ${escapeHtml(coordsText)}</div>` : ''}
    </div>
  `;
}
