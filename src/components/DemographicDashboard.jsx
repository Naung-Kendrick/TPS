import React, { useState, useEffect, useCallback } from 'react';
import { supabase, fetchAllRows } from '../lib/supabase';
import { escapeLike } from '../lib/querySanitize';
import { Users, MapPin, Globe, Briefcase, Search, Printer, Send, CheckCircle2, ChevronDown, Calendar } from 'lucide-react';
import { printDemographicDashboard } from '../lib/statisticsPrint';
import { groupOccupationsByCategory } from '../lib/occupationCategories';
import EmptyState from './EmptyState';

// Normalize mixed nationalities for display (e.g., 'ဗမာ+ရှမ်း' → 'ဗမာ')
// Database keeps original, UI shows only first nationality
const normalizeNationalityDisplay = (nationality) => {
  if (!nationality || typeof nationality !== 'string') return nationality;
  // Split by + or / and take the first part, then trim
  const firstPart = nationality.split(/[+/]/)[0];
  return firstPart ? firstPart.trim() : nationality;
};

// ─── Circle Stat Chart (premium multi-segment circular donut chart) ───
const CircleStatChart = ({ data, colorsPalette = [], showHoverDetails = false }) => {
  const [hoveredItem, setHoveredItem] = useState(null);

  if (!data || data.length === 0) return (
    <div style={{ padding: '16px 0', color: '#9CA3AF', textAlign: 'center', fontSize: '12px' }}>
      အချက်အလက်မရှိပါ
    </div>
  );

  const total = data.reduce((s, d) => s + d.count, 0) || 1;
  const r = 50;
  const strokeWidth = 12;
  const circ = 2 * Math.PI * r;

  let cumulativePct = 0;
  const processedData = data.map((item, index) => {
    const pct = (item.count / total) * 100;
    const startPct = cumulativePct;
    cumulativePct += pct;
    const color = colorsPalette[index % colorsPalette.length] || '#E0E0E0';
    return {
      ...item,
      pct,
      startPct,
      color
    };
  });

  return (
    <div style={{ width: '100%' }}>
      <div className="flex flex-col sm:flex-row items-start gap-6 xl:gap-8" style={{ width: '100%' }}>
        {/* Donut Container */}
        <div style={{ position: 'relative', width: '136px', height: '136px', flexShrink: 0 }}>
          <svg width="136" height="136" viewBox="0 0 120 120" style={{ transform: 'rotate(-90deg)' }}>
            {/* Base empty/track ring */}
            <circle cx="60" cy="60" r={r} fill="none" stroke="#F3F4F6" strokeWidth={strokeWidth} />
            {/* Segment rings */}
            {processedData.map((item) => {
              const isHovered = hoveredItem?.label === item.label;
              const dashArray = `${(item.pct / 100) * circ} ${circ - (item.pct / 100) * circ}`;
              const dashOffset = -((item.startPct / 100) * circ);
              return (
                <circle
                  key={item.label}
                  cx="60"
                  cy="60"
                  r={r}
                  fill="none"
                  stroke={item.color}
                  strokeWidth={isHovered ? strokeWidth + 3 : strokeWidth}
                  strokeDasharray={dashArray}
                  strokeDashoffset={dashOffset}
                  strokeLinecap="butt"
                  style={{
                    cursor: 'pointer',
                    transition: 'stroke-width 0.2s cubic-bezier(0.23, 1, 0.32, 1), opacity 0.2s ease-out',
                    opacity: hoveredItem && !isHovered ? 0.45 : 1
                  }}
                  onMouseEnter={() => setHoveredItem(item)}
                  onMouseLeave={() => setHoveredItem(null)}
                />
              );
            })}
          </svg>
          {/* Center display for Total or Hovered Category */}
          <div style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            pointerEvents: 'none',
            padding: '10px'
          }}>
            {hoveredItem ? (
              <>
                <span style={{
                  fontSize: '9px',
                  fontWeight: '700',
                  color: hoveredItem.color,
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em',
                  lineHeight: 1.2,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  maxWidth: '90px'
                }} title={hoveredItem.label}>
                  {hoveredItem.label}
                </span>
                <span style={{
                  fontSize: '15px',
                  fontWeight: '700',
                  color: '#1A1A1A',
                  fontFamily: 'var(--font-mono)',
                  marginTop: '1px',
                  lineHeight: 1
                }}>
                  {hoveredItem.pct.toFixed(1)}%
                </span>
                <span style={{
                  fontSize: '9px',
                  color: '#737373',
                  fontFamily: 'var(--font-mono)',
                  marginTop: '2px',
                  lineHeight: 1
                }}>
                  {hoveredItem.count.toLocaleString()}
                </span>
              </>
            ) : (
              <>
                <span style={{ fontSize: '9px', fontWeight: '600', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.05em', lineHeight: 1.2 }}>
                  TOTAL
                </span>
                <span style={{ fontSize: '15px', fontWeight: '700', color: '#1A1A1A', fontFamily: 'var(--font-mono)', marginTop: '2px', lineHeight: 1 }}>
                  {total.toLocaleString()}
                </span>
              </>
            )}
          </div>
        </div>

        {/* Systematic Legend List */}
        <div style={{ flex: 1, width: '100%' }}>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-x-6 gap-y-2">
            {processedData.map((item) => {
              const isHovered = hoveredItem?.label === item.label;
              return (
                <div
                  key={item.label}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '6px 8px',
                    borderBottom: '1px solid #F3F4F6',
                    cursor: 'pointer',
                    backgroundColor: isHovered ? '#F9FAFB' : 'transparent',
                    transition: 'background-color 0.15s ease-out, opacity 0.15s ease-out',
                    opacity: hoveredItem && !isHovered ? 0.5 : 1
                  }}
                  onMouseEnter={() => setHoveredItem(item)}
                  onMouseLeave={() => setHoveredItem(null)}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1 }}>
                    {/* Color Dot */}
                    <div
                      style={{
                        width: '8px',
                        height: '8px',
                        backgroundColor: item.color,
                        flexShrink: 0,
                      }}
                    />
                    {/* Category Label */}
                    <span
                      style={{
                        fontSize: '11px',
                        fontWeight: isHovered ? '700' : '600',
                        color: '#1A1A1A',
                        textTransform: 'uppercase',
                        letterSpacing: '0.02em',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                      title={item.label}
                    >
                      {item.label || '—'}
                    </span>
                  </div>

                  {/* Counts & Percentages */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'baseline',
                      gap: '6px',
                      fontFamily: 'var(--font-mono)',
                      fontSize: '11px',
                      flexShrink: 0,
                      marginLeft: '12px'
                    }}
                  >
                    <span style={{ fontWeight: '700', color: '#1A1A1A' }}>{item.count.toLocaleString()}</span>
                    <span style={{ color: '#9CA3AF', fontSize: '10px' }}>({item.pct.toFixed(1)}%)</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {showHoverDetails && (
        <div
          style={{
            marginTop: '14px',
            padding: '8px 12px',
            backgroundColor: '#FAFAFA',
            border: '1px solid #F3F4F6',
            minHeight: '36px',
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '6px 10px',
            fontSize: '11px',
            color: '#525252',
          }}
        >
          {hoveredItem?.details?.length > 0 ? (
            <>
              <span
                style={{
                  fontWeight: '700',
                  color: hoveredItem.color,
                  fontSize: '10px',
                  textTransform: 'uppercase',
                  letterSpacing: '0.03em',
                  marginRight: '4px',
                }}
                title={hoveredItem.label}
              >
                {hoveredItem.label} ({hoveredItem.details.length}):
              </span>
              {hoveredItem.details.slice(0, 5).map((sub) => (
                <span
                  key={sub.label}
                  title={`${sub.label}: ${sub.count.toLocaleString()}`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: '2px 7px',
                    backgroundColor: '#FFFFFF',
                    border: '1px solid #E5E7EB',
                    fontSize: '11px',
                    color: '#1A1A1A',
                    maxWidth: '220px',
                  }}
                >
                  <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {sub.label}
                  </span>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: '10px', color: '#737373', flexShrink: 0 }}>
                    {sub.count.toLocaleString()}
                  </span>
                </span>
              ))}
              {hoveredItem.details.length > 5 && (
                <span style={{ fontSize: '10px', color: '#9CA3AF', fontFamily: 'var(--font-mono)' }}>
                  +{hoveredItem.details.length - 5} more
                </span>
              )}
            </>
          ) : (
            <span style={{ fontSize: '10px', color: '#9CA3AF', letterSpacing: '0.02em' }}>
              Hover a category to view top raw occupations
            </span>
          )}
        </div>
      )}
    </div>
  );
};

// ─── Gender Split Bar ───────────────────────────────────────
const GenderSplit = ({ male, female }) => {
  const total = male + female || 1;
  const mPct = (male / total * 100).toFixed(1);
  const fPct = (female / total * 100).toFixed(1);
  return (
    <div>
      <div style={{ display: 'flex', height: '28px', overflow: 'hidden', marginBottom: '16px', gap: '2px' }}>
        <div style={{ flex: male, backgroundColor: '#4A6572', display: 'flex', alignItems: 'center', justifyContent: 'center', minWidth: '4px', transition: 'flex 0.6s ease-out' }}>
          {male > 0 && <span style={{ fontSize: '10px', color: '#fff', fontWeight: '600', whiteSpace: 'nowrap' }}>{mPct}%</span>}
        </div>
        <div style={{ flex: female, backgroundColor: '#A1887F', display: 'flex', alignItems: 'center', justifyContent: 'center', minWidth: '4px', transition: 'flex 0.6s ease-out' }}>
          {female > 0 && <span style={{ fontSize: '10px', color: '#fff', fontWeight: '600', whiteSpace: 'nowrap' }}>{fPct}%</span>}
        </div>
      </div>
      <div style={{ display: 'flex', gap: '24px' }}>
        <div style={{ flex: 1, borderLeft: '3px solid #4A6572', paddingLeft: '10px' }}>
          <div style={{ fontSize: '10px', color: '#737373', fontWeight: '600', textTransform: 'uppercase', marginBottom: '4px', letterSpacing: '0.04em' }}>ကျား · Male</div>
          <div style={{ fontSize: '26px', fontWeight: '700', color: '#1A1A1A', fontFamily: 'var(--font-mono)', lineHeight: 1 }}>{male.toLocaleString()}</div>
          <div style={{ fontSize: '11px', color: '#9CA3AF', marginTop: '2px' }}>{mPct}%</div>
        </div>
        <div style={{ flex: 1, borderLeft: '3px solid #A1887F', paddingLeft: '10px' }}>
          <div style={{ fontSize: '10px', color: '#737373', fontWeight: '600', textTransform: 'uppercase', marginBottom: '4px', letterSpacing: '0.04em' }}>မ · Female</div>
          <div style={{ fontSize: '26px', fontWeight: '700', color: '#1A1A1A', fontFamily: 'var(--font-mono)', lineHeight: 1 }}>{female.toLocaleString()}</div>
          <div style={{ fontSize: '11px', color: '#9CA3AF', marginTop: '2px' }}>{fPct}%</div>
        </div>
      </div>
    </div>
  );
};

// ─── ID Card Coverage ───────────────────────────────────────
const IDCardCoverage = ({ withId, total }) => {
  const pct = total > 0 ? (withId / total * 100) : 0;
  const without = Math.max(0, total - withId);
  const r = 40;
  const circ = 2 * Math.PI * r;
  const dash = (pct / 100) * circ;
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '24px', marginBottom: '20px' }}>
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <svg width="96" height="96" viewBox="0 0 96 96">
            <circle cx="48" cy="48" r={r} fill="none" stroke="#F3F4F6" strokeWidth="10" />
            <circle cx="48" cy="48" r={r} fill="none" stroke="#2E7D32" strokeWidth="10"
              strokeDasharray={`${dash} ${circ - dash}`}
              strokeDashoffset={circ / 4}
              strokeLinecap="butt"
              style={{ transition: 'stroke-dasharray 0.8s ease-out' }}
            />
          </svg>
          <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
            <span style={{ fontSize: '16px', fontWeight: '700', color: '#1A1A1A', lineHeight: 1, fontFamily: 'var(--font-mono)' }}>{pct.toFixed(1)}%</span>
          </div>
        </div>
        <div style={{ flex: 1 }}>
          <div style={{ marginBottom: '12px', borderLeft: '3px solid #2E7D32', paddingLeft: '10px' }}>
            <div style={{ fontSize: '10px', color: '#737373', fontWeight: '600', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '2px' }}>ID Issued</div>
            <div style={{ fontSize: '22px', fontWeight: '700', color: '#1A1A1A', fontFamily: 'var(--font-mono)', lineHeight: 1 }}>{withId.toLocaleString()}</div>
          </div>
          <div style={{ borderLeft: '3px solid #E5E7EB', paddingLeft: '10px' }}>
            <div style={{ fontSize: '10px', color: '#737373', fontWeight: '600', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '2px' }}>No ID Card</div>
            <div style={{ fontSize: '22px', fontWeight: '700', color: '#9CA3AF', fontFamily: 'var(--font-mono)', lineHeight: 1 }}>{without.toLocaleString()}</div>
          </div>
        </div>
      </div>
      <div style={{ display: 'flex', height: '6px', overflow: 'hidden', backgroundColor: '#F3F4F6' }}>
        <div style={{ flex: withId, backgroundColor: '#2E7D32', transition: 'flex 0.6s ease-out' }} />
        <div style={{ flex: without, backgroundColor: '#E5E7EB' }} />
      </div>
      <div style={{ fontSize: '10px', color: '#9CA3AF', marginTop: '4px', textAlign: 'right' }}>
        Total Population: {total.toLocaleString()}
      </div>
    </div>
  );
};

// ─── Age Pyramid & Demographic Insights ────────────────────
const toMyanmarDigits = (str) => String(str).replace(/[0-9]/g, (d) => '၀၁၂၃၄၅၆၇၈၉'[Number(d)]);

const AGE_GROUPS_8 = [
  { key: '0_4', mKey: 'ag0_4m', fKey: 'ag0_4f', label: '၀–၄', labelEn: '0–4', stage: 'မူကြို / Pre-school', span: 5 },
  { key: '5_13', mKey: 'ag5_13m', fKey: 'ag5_13f', label: '၅–၁၃', labelEn: '5–13', stage: 'ကျောင်းနေ / School-age', span: 9 },
  { key: '14_17', mKey: 'ag14_17m', fKey: 'ag14_17f', label: '၁၄–၁၇', labelEn: '14–17', stage: 'ဆယ်ကျော်သက် / Youth', span: 4 },
  { key: '18_25', mKey: 'ag18_25m', fKey: 'ag18_25f', label: '၁၈–၂၅', labelEn: '18–25', stage: 'လူငယ် / Young Adult', span: 8 },
  { key: '26_44', mKey: 'ag26_44m', fKey: 'ag26_44f', label: '၂၆–၄၄', labelEn: '26–44', stage: 'အဓိကလုပ်သား / Prime Working', span: 19 },
  { key: '45_59', mKey: 'ag45_59m', fKey: 'ag45_59f', label: '၄၅–၅၉', labelEn: '45–59', stage: 'သက်လတ်ပိုင်း / Mid-Career', span: 15 },
  { key: '60_74', mKey: 'ag60_74m', fKey: 'ag60_74f', label: '၆၀–၇၄', labelEn: '60–74', stage: 'သက်ကြီး / Senior', span: 15 },
  { key: '75p', mKey: 'ag75pm', fKey: 'ag75pf', label: '၇၅+', labelEn: '75+', stage: 'သက်ကြီးရွယ်အို / Elderly', span: null },
];

const AGE_GROUPS_6 = [
  { key: '0_4', mKey: 'ag0_4m', fKey: 'ag0_4f', label: '၀–၄', labelEn: '0–4', stage: 'မူကြို / Pre-school', span: 5 },
  { key: '5_13', mKey: 'ag5_13m', fKey: 'ag5_13f', label: '၅–၁၃', labelEn: '5–13', stage: 'ကျောင်းနေ / School-age', span: 9 },
  { key: '14_17', mKey: 'ag14_17m', fKey: 'ag14_17f', label: '၁၄–၁၇', labelEn: '14–17', stage: 'ဆယ်ကျော်သက် / Youth', span: 4 },
  { key: '18_25', mKey: 'ag18_25m', fKey: 'ag18_25f', label: '၁၈–၂၅', labelEn: '18–25', stage: 'လူငယ် / Young Adult', span: 8 },
  { key: '26_59', mKey: 'ag26_59m', fKey: 'ag26_59f', label: '၂၆–၅၉', labelEn: '26–59', stage: 'လုပ်သားအရွယ် / Working Age', span: 34 },
  { key: '60p', mKey: 'ag60pm', fKey: 'ag60pf', label: '၆၀+', labelEn: '60+', stage: 'သက်ကြီး / Senior', span: null },
];

const SegmentedToggle = ({ options, value, onChange, ariaLabel }) => (
  <div style={{ display: 'inline-flex', border: '1px solid #E5E7EB' }} role="group" aria-label={ariaLabel}>
    {options.map(({ key, label }) => {
      const active = value === key;
      return (
        <button
          key={key}
          type="button"
          onClick={() => onChange(key)}
          style={{
            padding: '3px 9px',
            fontSize: '10px',
            fontWeight: '600',
            textTransform: 'uppercase',
            letterSpacing: '0.04em',
            cursor: 'pointer',
            border: 'none',
            backgroundColor: active ? '#1A1A1A' : '#FFFFFF',
            color: active ? '#FFFFFF' : '#737373',
            whiteSpace: 'nowrap',
            transition: 'background-color 120ms, color 120ms',
          }}
        >
          {label}
        </button>
      );
    })}
  </div>
);

const AgePyramid = ({ stats }) => {
  const [bandMode, setBandMode] = useState('functional'); // 'functional' | '5yr'
  const [scaleMode, setScaleMode] = useState('count');     // 'count' | 'pct'
  const [displayMode, setDisplayMode] = useState('chart'); // 'chart' | 'table'
  const [showIdOverlay, setShowIdOverlay] = useState(false);
  const [hoveredKey, setHoveredKey] = useState(null);

  const hasExtendedBands = Boolean(stats.ageIdCounts && stats.ag26_44m !== undefined);
  const has5Yr = Array.isArray(stats.pyramid5yr) && stats.pyramid5yr.length > 0;
  const total = stats.total || 0;
  const safeTotal = total || 1;
  const maleTotal = stats.male || 0;
  const femaleTotal = stats.female || 0;
  const households = stats.households || 0;
  const unknownAge = stats.unknownAge || 0;

  // KPI calculations (derived from existing totalStats)
  const youth0_17 =
    (stats.ag0_4m || 0) + (stats.ag0_4f || 0) +
    (stats.ag5_13m || 0) + (stats.ag5_13f || 0) +
    (stats.ag14_17m || 0) + (stats.ag14_17f || 0);
  const working18_59 = hasExtendedBands
    ? (stats.ag18_25m || 0) + (stats.ag18_25f || 0) +
    (stats.ag26_44m || 0) + (stats.ag26_44f || 0) +
    (stats.ag45_59m || 0) + (stats.ag45_59f || 0)
    : (stats.ag18_25m || 0) + (stats.ag18_25f || 0) +
    (stats.ag26_59m || 0) + (stats.ag26_59f || 0);
  const old60p = hasExtendedBands
    ? (stats.ag60_74m || 0) + (stats.ag60_74f || 0) +
    (stats.ag75pm || 0) + (stats.ag75pf || 0)
    : (stats.ag60pm || 0) + (stats.ag60pf || 0);
  const adult18p = working18_59 + old60p;
  const depRatio = working18_59 > 0 ? (((youth0_17 + old60p) / working18_59) * 100).toFixed(1) : '—';
  const adultPct = total > 0 ? ((adult18p / total) * 100).toFixed(1) : '0.0';
  const sexRatio = femaleTotal > 0 ? ((maleTotal / femaleTotal) * 100).toFixed(1) : '—';
  const avgHhSize = households > 0 ? (total / households).toFixed(2) : '—';

  // Active row set
  const rows = bandMode === '5yr' && has5Yr
    ? stats.pyramid5yr.map((b) => {
      const m = b.m || 0;
      const f = b.f || 0;
      const idM = b.idM || 0;
      const idF = b.idF || 0;
      const t = m + f;
      return {
        key: b.label,
        label: toMyanmarDigits(b.label),
        labelEn: b.label,
        stage: b.label === '75+' ? '၇၅ နှစ်နှင့်အထက်' : `${b.label} yrs`,
        span: b.label === '75+' ? null : 5,
        m, f, t,
        idM, idF,
        hasIdData: true,
      };
    })
    : (hasExtendedBands ? AGE_GROUPS_8 : AGE_GROUPS_6).map((g) => {
      const m = stats[g.mKey] || 0;
      const f = stats[g.fKey] || 0;
      const idBand = stats.ageIdCounts?.[g.key] || null;
      return {
        key: g.key,
        label: g.label,
        labelEn: g.labelEn,
        stage: g.stage,
        span: g.span,
        m, f, t: m + f,
        idM: idBand?.m || 0,
        idF: idBand?.f || 0,
        hasIdData: Boolean(idBand),
      };
    });

  const canShowId = rows.length > 0 && rows.every((r) => r.hasIdData);
  const idActive = showIdOverlay && canShowId;

  const maxSide = Math.max(...rows.map((r) => Math.max(r.m, r.f)), 1);
  const maxSidePct = Math.max(...rows.map((r) => Math.max((r.m / safeTotal) * 100, (r.f / safeTotal) * 100)), 0.1);
  const hoveredRow = hoveredKey ? rows.find((r) => r.key === hoveredKey) : null;

  const formatRatio = (m, f) => (f > 0 ? ((m / f) * 100).toFixed(1) : '—');
  const formatAvgYr = (t, span) => (span && span > 0 ? Math.round(t / span).toLocaleString() : '—');

  return (
    <div>
      {/* ── Compact Control Toolbar ─────────────────────────── */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '16px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
          <SegmentedToggle
            ariaLabel="Age grouping mode"
            value={bandMode}
            onChange={(val) => { setBandMode(val); setHoveredKey(null); }}
            options={[
              { key: 'functional', label: 'Functional' },
              { key: '5yr', label: '5-Year Pyramid' },
            ]}
          />
          <SegmentedToggle
            ariaLabel="Bar scale mode"
            value={scaleMode}
            onChange={setScaleMode}
            options={[
              { key: 'count', label: 'Count' },
              { key: 'pct', label: '%' },
            ]}
          />
          <SegmentedToggle
            ariaLabel="Display mode"
            value={displayMode}
            onChange={setDisplayMode}
            options={[
              { key: 'chart', label: 'Chart' },
              { key: 'table', label: 'Table' },
            ]}
          />
        </div>

        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            fontSize: '11px',
            color: canShowId ? '#1A1A1A' : '#9CA3AF',
            cursor: canShowId ? 'pointer' : 'not-allowed',
            padding: '4px 10px',
            border: `1px solid ${idActive ? '#1A1A1A' : '#E5E7EB'}`,
            backgroundColor: idActive ? '#F9FAFB' : '#FFFFFF',
            fontFamily: "Inter, 'Pyidaungsu', sans-serif",
            userSelect: 'none',
          }}
          title={canShowId ? 'Toggle Smart Card ID coverage overlay' : 'Apply latest migration (20261223) to enable ID coverage by age'}
        >
          <input
            type="checkbox"
            checked={idActive}
            disabled={!canShowId}
            onChange={(e) => setShowIdOverlay(e.target.checked)}
            style={{ accentColor: '#1A1A1A', margin: 0, cursor: canShowId ? 'pointer' : 'not-allowed' }}
          />
          <span>Smart Card လွှမ်းခြုံမှု ပြမည်</span>
        </label>
      </div>

      {/* ── Demographic Insight KPI Strip (4 tiles) ─────────── */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <div style={{ padding: '12px 14px', border: '1px solid #E5E7EB', backgroundColor: '#FAFAFA' }}>
          <div style={{ fontSize: '9px', fontWeight: '700', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            Dependency Ratio · မှီခိုမှုအချိုး
          </div>
          <div style={{ fontSize: '20px', fontWeight: '700', color: '#1A1A1A', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', marginTop: '4px', lineHeight: 1.2 }}>
            {depRatio}
          </div>
          <div style={{ fontSize: '10px', color: '#737373', marginTop: '3px', fontFamily: "Inter, 'Pyidaungsu', sans-serif" }}>
            0–17: {youth0_17.toLocaleString()} · 60+: {old60p.toLocaleString()}
          </div>
        </div>

        <div style={{ padding: '12px 14px', border: '1px solid #E5E7EB', backgroundColor: '#FAFAFA' }}>
          <div style={{ fontSize: '9px', fontWeight: '700', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            18+ Adult · အရွယ်ရောက်ပြီး ၁၈+
          </div>
          <div style={{ fontSize: '20px', fontWeight: '700', color: '#1A1A1A', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', marginTop: '4px', lineHeight: 1.2 }}>
            {adult18p.toLocaleString()}
          </div>
          <div style={{ fontSize: '10px', color: '#737373', marginTop: '3px', fontFamily: "Inter, 'Pyidaungsu', sans-serif" }}>
            {adultPct}% of total · &lt;18: {youth0_17.toLocaleString()}
          </div>
        </div>

        <div style={{ padding: '12px 14px', border: '1px solid #E5E7EB', backgroundColor: '#FAFAFA' }}>
          <div style={{ fontSize: '9px', fontWeight: '700', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            Sex Ratio · ကျား/မ အချိုး
          </div>
          <div style={{ fontSize: '20px', fontWeight: '700', color: '#1A1A1A', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', marginTop: '4px', lineHeight: 1.2 }}>
            {sexRatio}
          </div>
          <div style={{ fontSize: '10px', color: '#737373', marginTop: '3px', fontFamily: "Inter, 'Pyidaungsu', sans-serif" }}>
            မ ၁၀၀ လျှင် ကျား {sexRatio} ဦး
          </div>
        </div>

        <div style={{ padding: '12px 14px', border: '1px solid #E5E7EB', backgroundColor: '#FAFAFA' }}>
          <div style={{ fontSize: '9px', fontWeight: '700', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            Avg HH Size · ပျမ်းမျှ အထစ အရွယ်အစား
          </div>
          <div style={{ fontSize: '20px', fontWeight: '700', color: '#1A1A1A', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', marginTop: '4px', lineHeight: 1.2 }}>
            {avgHhSize}
          </div>
          <div style={{ fontSize: '10px', color: '#737373', marginTop: '3px', fontFamily: "Inter, 'Pyidaungsu', sans-serif" }}>
            {households.toLocaleString()} အိမ်ထောင်စု
          </div>
        </div>
      </div>

      {/* 5-Year fallback notice if migration not applied yet */}
      {bandMode === '5yr' && !has5Yr && (
        <div style={{ padding: '16px', border: '1px solid #FDE68A', backgroundColor: '#FFFBEB', color: '#92400E', fontSize: '12px', marginBottom: '12px' }}>
          5-Year Pyramid data is not available yet from the database RPC. Apply migration <code>20261223_align_age_groups_and_id_bands.sql</code> to enable equal 5-year cohorts (showing Functional bands below).
        </div>
      )}

      {displayMode === 'chart' ? (
        <>
          {/* Legend */}
          <div style={{ display: 'flex', gap: '16px', marginBottom: '14px', flexWrap: 'wrap', alignItems: 'center', fontSize: '11px', color: '#525252' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <div style={{ width: '20px', height: '10px', backgroundColor: '#4A6572' }} />
              <span>ကျား (Male){idActive ? ' · ID ရှိပြီး' : ''}</span>
            </div>
            {idActive && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <div style={{ width: '20px', height: '10px', backgroundColor: 'rgba(74, 101, 114, 0.35)' }} />
                <span>ကျား · ID မရှိသေး</span>
              </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <div style={{ width: '20px', height: '10px', backgroundColor: '#A1887F' }} />
              <span>မ (Female){idActive ? ' · ID ရှိပြီး' : ''}</span>
            </div>
            {idActive && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <div style={{ width: '20px', height: '10px', backgroundColor: 'rgba(161, 136, 127, 0.35)' }} />
                <span>မ · ID မရှိသေး</span>
              </div>
            )}
          </div>

          {/* Pyramid rows — oldest band at top */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: bandMode === '5yr' && has5Yr ? '4px' : '6px' }}>
            {[...rows].reverse().map((row) => {
              const mShare = (row.m / safeTotal) * 100;
              const fShare = (row.f / safeTotal) * 100;
              const mTrackPct = scaleMode === 'pct' ? (mShare / maxSidePct) * 100 : (row.m / maxSide) * 100;
              const fTrackPct = scaleMode === 'pct' ? (fShare / maxSidePct) * 100 : (row.f / maxSide) * 100;
              const mIdFrac = row.m > 0 ? Math.min(100, (row.idM / row.m) * 100) : 0;
              const fIdFrac = row.f > 0 ? Math.min(100, (row.idF / row.f) * 100) : 0;
              const isHovered = hoveredKey === row.key;
              const anyHovered = hoveredKey !== null;
              const barH = bandMode === '5yr' && has5Yr ? '20px' : 'clamp(26px, 2.3vw, 34px)';

              return (
                <div
                  key={row.key}
                  onMouseEnter={() => setHoveredKey(row.key)}
                  onMouseLeave={() => setHoveredKey(null)}
                  style={{
                    cursor: 'pointer',
                    opacity: anyHovered && !isHovered ? 0.48 : 1,
                    backgroundColor: isHovered ? '#F9FAFB' : 'transparent',
                    padding: '3px 4px',
                    transition: 'opacity 180ms ease, background-color 150ms ease',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0', minHeight: bandMode === '5yr' && has5Yr ? '26px' : '40px' }}>
                    {/* Male side (reserved numeric slot + remaining bar track growing LEFT) */}
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: '8px', paddingRight: '8px' }}>
                      <span style={{
                        width: '58px',
                        minWidth: '58px',
                        flexShrink: 0,
                        textAlign: 'right',
                        fontSize: '11px',
                        fontFamily: 'var(--font-mono)',
                        fontVariantNumeric: 'tabular-nums',
                        color: isHovered ? '#1A1A1A' : '#525252',
                        fontWeight: isHovered ? '700' : '500',
                      }}>
                        {scaleMode === 'pct' ? `${mShare.toFixed(1)}%` : row.m.toLocaleString()}
                      </span>
                      <div style={{ flex: 1, minWidth: 0, display: 'flex', justifyContent: 'flex-end', overflow: 'hidden' }}>
                        <div style={{
                          width: `${Math.min(100, mTrackPct).toFixed(1)}%`,
                          height: barH,
                          display: 'flex',
                          transition: 'width 0.5s ease-out',
                          minWidth: row.m > 0 ? '2px' : '0',
                        }}>
                          {idActive ? (
                            <>
                              <div style={{ width: `${(100 - mIdFrac).toFixed(1)}%`, height: '100%', backgroundColor: 'rgba(74, 101, 114, 0.35)' }} />
                              <div style={{ width: `${mIdFrac.toFixed(1)}%`, height: '100%', backgroundColor: '#4A6572' }} />
                            </>
                          ) : (
                            <div style={{ width: '100%', height: '100%', backgroundColor: '#4A6572' }} />
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Center age badge — neutral styling, clean line-height */}
                    <div
                      title={row.stage}
                      style={{
                        width: 'clamp(76px, 8vw, 100px)',
                        flexShrink: 0,
                        textAlign: 'center',
                        padding: bandMode === '5yr' && has5Yr ? '3px 4px' : '4px 6px',
                        border: `1px solid ${isHovered ? '#1A1A1A' : '#E5E7EB'}`,
                        backgroundColor: isHovered ? '#F3F4F6' : '#F9FAFB',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '2px',
                        transition: 'border-color 150ms, background-color 150ms',
                      }}
                    >
                      <span style={{ fontSize: '12px', fontWeight: '700', color: '#1A1A1A', lineHeight: 1.35, fontFamily: "Inter, 'Pyidaungsu', sans-serif" }}>
                        {row.label}
                      </span>
                      {bandMode === 'functional' && (
                        <span style={{ fontSize: '9px', color: '#737373', lineHeight: 1.35 }}>
                          {row.labelEn}
                        </span>
                      )}
                    </div>

                    {/* Female side (bar track growing RIGHT + reserved numeric slot) */}
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: '8px', paddingLeft: '8px' }}>
                      <div style={{ flex: 1, minWidth: 0, display: 'flex', justifyContent: 'flex-start', overflow: 'hidden' }}>
                        <div style={{
                          width: `${Math.min(100, fTrackPct).toFixed(1)}%`,
                          height: barH,
                          display: 'flex',
                          transition: 'width 0.5s ease-out',
                          minWidth: row.f > 0 ? '2px' : '0',
                        }}>
                          {idActive ? (
                            <>
                              <div style={{ width: `${fIdFrac.toFixed(1)}%`, height: '100%', backgroundColor: '#A1887F' }} />
                              <div style={{ width: `${(100 - fIdFrac).toFixed(1)}%`, height: '100%', backgroundColor: 'rgba(161, 136, 127, 0.35)' }} />
                            </>
                          ) : (
                            <div style={{ width: '100%', height: '100%', backgroundColor: '#A1887F' }} />
                          )}
                        </div>
                      </div>
                      <span style={{
                        width: '58px',
                        minWidth: '58px',
                        flexShrink: 0,
                        textAlign: 'left',
                        fontSize: '11px',
                        fontFamily: 'var(--font-mono)',
                        fontVariantNumeric: 'tabular-nums',
                        color: isHovered ? '#1A1A1A' : '#525252',
                        fontWeight: isHovered ? '700' : '500',
                      }}>
                        {scaleMode === 'pct' ? `${fShare.toFixed(1)}%` : row.f.toLocaleString()}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Hover Detail Inline Readout */}
          <div style={{
            marginTop: '12px',
            padding: '8px 12px',
            backgroundColor: '#FAFAFA',
            border: '1px solid #E5E7EB',
            minHeight: '36px',
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '6px 12px',
            fontSize: '11px',
            color: '#525252',
            fontFamily: "Inter, 'Pyidaungsu', sans-serif",
          }}>
            {hoveredRow ? (() => {
              const tPct = ((hoveredRow.t / safeTotal) * 100).toFixed(1);
              const ratio = formatRatio(hoveredRow.m, hoveredRow.f);
              const idTotal = hoveredRow.idM + hoveredRow.idF;
              const idPct = hoveredRow.t > 0 ? ((idTotal / hoveredRow.t) * 100).toFixed(1) : '0.0';
              const missingId = Math.max(0, hoveredRow.t - idTotal);
              return (
                <>
                  <strong style={{ color: '#1A1A1A' }}>{hoveredRow.label} ({hoveredRow.stage})</strong>
                  <span style={{ fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}>
                    M {hoveredRow.m.toLocaleString()} / F {hoveredRow.f.toLocaleString()} / Total {hoveredRow.t.toLocaleString()} ({tPct}%)
                  </span>
                  <span>Sex Ratio: <strong>{ratio}</strong></span>
                  {hoveredRow.hasIdData && (
                    <>
                      <span>ID Issued: <strong>{idTotal.toLocaleString()}</strong> ({idPct}%)</span>
                      <span>Missing ID: <strong>{missingId.toLocaleString()}</strong></span>
                    </>
                  )}
                  <span>Avg/Year: <strong>{formatAvgYr(hoveredRow.t, hoveredRow.span)}</strong></span>
                </>
              );
            })() : (
              <span style={{ color: '#9CA3AF', fontSize: '10px' }}>
                Hover any age band to inspect Male / Female / Total, Sex Ratio, Smart Card coverage, and Per-Year average.
              </span>
            )}
          </div>
        </>
      ) : (
        /* ── Table View ─────────────────────────────────────── */
        <div style={{ overflowX: 'auto', border: '1px solid #E5E7EB' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', fontFamily: "Inter, 'Pyidaungsu', sans-serif" }}>
            <thead>
              <tr style={{ backgroundColor: '#FAFAFA', borderBottom: '1px solid #E5E7EB' }}>
                <th style={{ padding: '9px 10px', textAlign: 'left', fontSize: '10px', fontWeight: '700', color: '#737373', textTransform: 'uppercase' }}>Age Group</th>
                <th style={{ padding: '9px 8px', textAlign: 'right', fontSize: '10px', fontWeight: '700', color: '#4A6572', textTransform: 'uppercase' }}>Male</th>
                <th style={{ padding: '9px 8px', textAlign: 'right', fontSize: '10px', fontWeight: '700', color: '#A1887F', textTransform: 'uppercase' }}>Female</th>
                <th style={{ padding: '9px 8px', textAlign: 'right', fontSize: '10px', fontWeight: '700', color: '#1A1A1A', textTransform: 'uppercase' }}>Total</th>
                <th style={{ padding: '9px 8px', textAlign: 'right', fontSize: '10px', fontWeight: '700', color: '#737373', textTransform: 'uppercase' }}>%</th>
                <th style={{ padding: '9px 8px', textAlign: 'right', fontSize: '10px', fontWeight: '700', color: '#737373', textTransform: 'uppercase' }}>Per-Year Avg</th>
                <th style={{ padding: '9px 8px', textAlign: 'right', fontSize: '10px', fontWeight: '700', color: '#737373', textTransform: 'uppercase' }}>Sex Ratio (M/100F)</th>
                {canShowId && (
                  <th style={{ padding: '9px 10px', textAlign: 'right', fontSize: '10px', fontWeight: '700', color: '#1A1A1A', textTransform: 'uppercase' }}>ID Coverage %</th>
                )}
              </tr>
            </thead>
            <tbody>
              {[...rows].reverse().map((row, idx) => {
                const tPct = total > 0 ? ((row.t / total) * 100).toFixed(1) : '0.0';
                const idTotal = row.idM + row.idF;
                const idCov = row.t > 0 ? ((idTotal / row.t) * 100).toFixed(1) : '0.0';
                return (
                  <tr key={row.key} style={{ borderBottom: '1px solid #F3F4F6', backgroundColor: idx % 2 === 1 ? '#FAFAFA' : '#FFFFFF' }}>
                    <td style={{ padding: '8px 10px' }}>
                      <div style={{ fontWeight: '600', color: '#1A1A1A' }}>{row.label} ({row.labelEn})</div>
                      {bandMode === 'functional' && <div style={{ fontSize: '10px', color: '#737373' }}>{row.stage}</div>}
                    </td>
                    <td style={{ padding: '8px', textAlign: 'right', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}>{row.m.toLocaleString()}</td>
                    <td style={{ padding: '8px', textAlign: 'right', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}>{row.f.toLocaleString()}</td>
                    <td style={{ padding: '8px', textAlign: 'right', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', fontWeight: '700', color: '#1A1A1A' }}>{row.t.toLocaleString()}</td>
                    <td style={{ padding: '8px', textAlign: 'right', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', color: '#525252' }}>{tPct}%</td>
                    <td style={{ padding: '8px', textAlign: 'right', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', color: '#525252' }}>{formatAvgYr(row.t, row.span)}</td>
                    <td style={{ padding: '8px', textAlign: 'right', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', color: '#525252' }}>{formatRatio(row.m, row.f)}</td>
                    {canShowId && (
                      <td style={{ padding: '8px 10px', textAlign: 'right', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums', fontWeight: '600', color: '#1A1A1A' }}>
                        {idCov}% <span style={{ fontSize: '10px', color: '#737373', fontWeight: '400' }}>({idTotal.toLocaleString()})</span>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Unknown Age footnote for exact reconciliation with Total Population */}
      {unknownAge > 0 && (
        <div style={{
          marginTop: '10px',
          padding: '6px 10px',
          fontSize: '11px',
          color: '#737373',
          backgroundColor: '#FAFAFA',
          borderLeft: '3px solid #D1D5DB',
          fontFamily: "Inter, 'Pyidaungsu', sans-serif",
        }}>
          အသက်မသိ / Unknown Age: <strong style={{ fontFamily: 'var(--font-mono)', color: '#525252' }}>{unknownAge.toLocaleString()}</strong>{' '}
          ({total > 0 ? ((unknownAge / total) * 100).toFixed(1) : '0.0'}%) — excluded from pyramid bars above.
        </div>
      )}

      {/* Total Male / Female summary row */}
      <div style={{
        marginTop: '18px',
        paddingTop: '14px',
        borderTop: '2px solid #E5E7EB',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '40px'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div style={{ width: '36px', height: '12px', backgroundColor: '#4A6572' }} />
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: '10px', color: '#737373', fontWeight: '600' }}>ကျား စုစုပေါင်း</div>
            <div style={{ fontSize: '10px', color: '#9CA3AF' }}>Total Male</div>
            <div style={{ fontSize: '20px', fontWeight: '700', color: '#1A1A1A', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}>
              {maleTotal.toLocaleString()}
            </div>
          </div>
        </div>

        <div style={{ width: '1px', height: '48px', backgroundColor: '#E5E7EB' }} />

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: '10px', color: '#737373', fontWeight: '600' }}>မ စုစုပေါင်း</div>
            <div style={{ fontSize: '10px', color: '#9CA3AF' }}>Total Female</div>
            <div style={{ fontSize: '20px', fontWeight: '700', color: '#1A1A1A', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}>
              {femaleTotal.toLocaleString()}
            </div>
          </div>
          <div style={{ width: '36px', height: '12px', backgroundColor: '#A1887F' }} />
        </div>
      </div>

      {/* X-axis scale hint */}
      <div style={{ marginTop: '10px', display: 'flex', justifyContent: 'center', gap: '4px', fontSize: '9px', color: '#C0C0C0' }}>
        <span>← ကျား</span>
        <span style={{ flex: 1, textAlign: 'center', borderTop: '1px solid #E5E7EB', marginTop: '6px' }} />
        <span>မ →</span>
      </div>
    </div>
  );
};

// ─── Cache ─────────────────────────────────────────────────
const CACHE_KEY = 'tps_demo_cache_v2';
const CACHE_TTL_MS = 5 * 60 * 1000;

const readCache = (key) => {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const { timestamp, data } = JSON.parse(raw);
    if (Date.now() - timestamp > CACHE_TTL_MS) return null;
    return data;
  } catch { return null; }
};
const writeCache = (key, data) => {
  try { sessionStorage.setItem(key, JSON.stringify({ timestamp: Date.now(), data })); } catch { }
};

// ─── Colors ────────────────────────────────────────────────
const colors = {
  forestGreen: '#1D4ED8',
  earthyBrown: '#8D6E63',
  slateGray: '#4A6572',
  tealDusk: '#00695C',
  black: '#1A1A1A',

  // Custom high-contrast multi-segment palettes
  religionPalette: [
    '#8D6E63', // Earthy Brown (Primary)
    '#1565C0', // Cobalt Blue
    '#E65100', // Deep Orange
    '#2E7D32', // Forest Green
    '#6A1B9A', // Purple
    '#00838F', // Dark Cyan
    '#AD1457'  // Crimson Pink
  ],
  nationalityPalette: [
    '#2E7D32', // Forest Green (Primary)
    '#1565C0', // Cobalt Blue
    '#D84315', // Earthy Rust/Orange
    '#6A1B9A', // Plum Purple
    '#00838F', // Dark Cyan
    '#C2185B', // Crimson Rose
    '#F9A825'  // Golden Ochre
  ],
  occupationPalette: [
    '#00695C', // Teal Dusk (Primary)
    '#AD1457', // Crimson Pink
    '#283593', // Indigo Blue
    '#EF6C00', // Amber Orange
    '#558B2F', // Olive Green
    '#6D4C41', // Warm Brown
    '#37474F', // Slate Charcoal
    '#1565C0', // Cobalt Blue
    '#6A1B9A', // Deep Purple
    '#00838F', // Dark Cyan
    '#C62828', // Deep Red
    '#9E9D24', // Moss Gold
    '#4E342E', // Espresso
    '#546E7A'  // Steel Blue Gray
  ]
};

const sectionCardStyle = {
  backgroundColor: '#FFFFFF', border: '1px solid #E5E7EB',
  padding: '24px', marginBottom: '0',
};
const sectionTitleStyle = {
  fontSize: '12px', fontWeight: '600', color: '#1A1A1A',
  marginBottom: '20px', paddingBottom: '10px', borderBottom: '1px solid #E5E7EB',
  display: 'flex', alignItems: 'center', gap: '8px',
  textTransform: 'uppercase', letterSpacing: '0.05em',
};

// ─── Custom Responsive Dropdown Selector ─────────────────────
const CustomLocationSelect = ({ value, onChange, options, placeholder, disabled }) => {
  const [open, setOpen] = useState(false);
  const ref = React.useRef(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    document.addEventListener('touchstart', handler);
    return () => {
      document.removeEventListener('mousedown', handler);
      document.removeEventListener('touchstart', handler);
    };
  }, [open]);

  const matchedOption = (options || []).find((o) => (typeof o === 'object' ? o.value === value : o === value));
  const selectedLabel = matchedOption
    ? (typeof matchedOption === 'object' ? matchedOption.label : matchedOption)
    : (value || placeholder);

  return (
    <div ref={ref} style={{ position: 'relative', width: '100%' }}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(v => !v)}
        style={{
          width: '100%',
          padding: '6px 24px 6px 10px',
          borderRadius: '0px',
          border: '1px solid #E5E7EB',
          fontSize: '11px',
          fontFamily: "Inter, 'Pyidaungsu', sans-serif",
          backgroundColor: disabled ? '#FAFAFA' : '#FFFFFF',
          boxSizing: 'border-box',
          marginTop: '4px',
          color: disabled ? '#9CA3AF' : '#1A1A1A',
          height: '32px',
          lineHeight: '1.4',
          textAlign: 'left',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled ? 0.65 : 1,
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {selectedLabel}
        </span>
        <ChevronDown size={12} color="#737373" style={{ flexShrink: 0, transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 150ms' }} />
      </button>

      {open && !disabled && (
        <div style={{
          position: 'absolute',
          top: 'calc(100% + 2px)',
          left: 0, right: 0,
          backgroundColor: '#FFFFFF',
          border: '1px solid #1A1A1A',
          boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
          maxHeight: '220px',
          overflowY: 'auto',
          zIndex: 999,
          borderRadius: '0px',
        }}>
          <div
            onClick={() => { onChange(''); setOpen(false); }}
            style={{
              padding: '8px 12px',
              fontSize: '11px',
              color: !value ? '#FFFFFF' : '#1A1A1A',
              backgroundColor: !value ? '#1A1A1A' : '#FFFFFF',
              fontWeight: !value ? '600' : '400',
              cursor: 'pointer',
              borderBottom: '1px solid #F3F4F6',
            }}
          >
            {placeholder}
          </div>
          {options.map(opt => {
            const optVal = typeof opt === 'object' ? opt.value : opt;
            const optLbl = typeof opt === 'object' ? opt.label : opt;
            const isSelected = value === optVal;
            return (
              <div
                key={optVal}
                onClick={() => { onChange(optVal); setOpen(false); }}
                style={{
                  padding: '8px 12px',
                  fontSize: '11px',
                  color: isSelected ? '#FFFFFF' : '#1A1A1A',
                  backgroundColor: isSelected ? '#1A1A1A' : '#FFFFFF',
                  fontWeight: isSelected ? '600' : '400',
                  cursor: 'pointer',
                  borderBottom: '1px solid #F9FAFB',
                }}
              >
                {optLbl}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

const DEMO_SEMIANNUAL_OPTIONS = [
  { value: 'H1', label: 'H1 — ပထမ ၆ လပတ် (Jan – Jun)' },
  { value: 'H2', label: 'H2 — ဒုတိယ ၆ လပတ် (Jul – Dec)' },
];

// ─── Main Component ────────────────────────────────────────
const DemographicDashboard = ({ user }) => {
  const districtFilter = (user?.access_level !== 'central' && user?.allowed_districts?.length > 0)
    ? user.allowed_districts : null;
  const townshipFilter = ((user?.access_level === 'township' || user?.access_level === 'sub_township') && user?.allowed_townships?.length > 0)
    ? user.allowed_townships : null;
  const isDistrictViewer = user?.access_level === 'viewer';
  const isSubTownship = user?.access_level === 'sub_township';
  const [statsData, setStatsData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [districts, setDistricts] = useState([]);
  const [townships, setTownships] = useState([]);
  const [wards, setWards] = useState([]);
  const [groups, setGroups] = useState([]);
  const [filteredVillages, setFilteredVillages] = useState([]);
  const [availableYears, setAvailableYears] = useState([]);

  const [selectedDistrict, setSelectedDistrict] = useState('');
  const [selectedTownship, setSelectedTownship] = useState('');
  const [selectedWard, setSelectedWard] = useState('');
  const [selectedGroup, setSelectedGroup] = useState('');
  const [selectedVillage, setSelectedVillage] = useState('');
  const [selectedYear, setSelectedYear] = useState('');
  const [selectedHalf, setSelectedHalf] = useState('');
  const [occViewMode, setOccViewMode] = useState('category');

  const [isMobile, setIsMobile] = useState(() => typeof window !== 'undefined' && window.innerWidth < 640);
  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < 640);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);
  const [reqSending, setReqSending] = useState(false);
  const [reqSent, setReqSent] = useState(null);
  const [approvedTypes, setApprovedTypes] = useState(new Set());

  // Load already-approved requests + subscribe to live approval changes (district viewers only; sub_township is blocked by RLS)
  useEffect(() => {
    if (!isDistrictViewer || !user?.id) return;
    supabase
      .from('print_export_requests')
      .select('export_type')
      .eq('requester_id', user.id)
      .eq('page', 'demographics')
      .eq('status', 'resolved')
      .then(({ data }) => {
        if (data?.length) setApprovedTypes(new Set(data.map(r => r.export_type)));
      });
    const ch = supabase
      .channel(`demo-req-${user.id}`)
      .on('postgres_changes', {
        event: 'UPDATE', schema: 'public', table: 'print_export_requests',
        filter: `requester_id=eq.${user.id}`
      }, (payload) => {
        if (payload.new.page === 'demographics' && payload.new.status === 'resolved') {
          setApprovedTypes(prev => new Set([...prev, payload.new.export_type]));
        }
      })
      .subscribe();
    return () => supabase.removeChannel(ch);
  }, [isDistrictViewer, user?.id]);

  const markUsed = async (exportType) => {
    await supabase
      .from('print_export_requests')
      .update({ status: 'used' })
      .eq('requester_id', user.id)
      .eq('page', 'demographics')
      .eq('export_type', exportType)
      .eq('status', 'resolved');
    setApprovedTypes(prev => { const n = new Set(prev); n.delete(exportType); return n; });
  };

  const submitRequest = async (exportType) => {
    setReqSending(true);
    try {
      const { error } = await supabase.from('print_export_requests').insert({
        requester_id: user.id,
        requester_name: user.profile?.display_name || user.profile?.username || user.email || 'Unknown',
        page: 'demographics',
        export_type: exportType,
        filters: {
          district: selectedDistrict || null,
          township: selectedTownship || null,
          ward: selectedWard || null,
          group: selectedGroup || null,
          village: selectedVillage || null,
          _level: user?.access_level || 'viewer',
        },
      });
      if (error) throw error;
      setReqSent(exportType);
      setTimeout(() => setReqSent(null), 6000);
    } catch (err) {
      alert('Failed to send request: ' + err.message);
    } finally {
      setReqSending(false);
    }
  };

  // ─── Load districts ───────────────────────────────────────
  const loadDistricts = async () => {
    try {
      const { data, error } = await supabase.rpc('stats_districts');
      if (error) throw error;
      let list = data?.map(d => d.name) || [];
      if (districtFilter) list = list.filter(d => districtFilter.includes(d));
      setDistricts(list);
      if (list.length === 1) setSelectedDistrict(list[0]);
    } catch (err) { console.error(err); }
  };

  // ─── Load townships ───────────────────────────────────────
  const loadTownships = async (district) => {
    if (!district) { setTownships([]); return; }
    try {
      const { data, error } = await supabase.rpc('stats_townships', { p_district: district });
      if (error) throw error;
      let list = data?.map(t => t.name) || [];
      if (townshipFilter) list = list.filter(t => townshipFilter.includes(t));
      setTownships(list);
      if (list.length === 1) setSelectedTownship(list[0]);
    } catch { setTownships([]); }
  };

  // ─── Load ward/group/village ──────────────────────────────
  const loadLocations = async (district, township) => {
    if (!district || !township) {
      setWards([]); setGroups([]); setFilteredVillages([]);
      return;
    }
    try {
      const { data, error } = await supabase.rpc('stats_locations', {
        p_district: district, p_township: township,
      });
      if (error) throw error;
      const locations = data || [];
      setWards(locations.filter(l => l.kind === 'ward').map(l => l.name));
      setGroups(locations.filter(l => l.kind === 'group').map(l => l.name));
    } catch { setWards([]); setGroups([]); }
  };

  // ─── Load villages for a selected group ──────────────────
  const loadVillagesForGroup = async (district, township, group) => {
    if (!district || !township || !group) { setFilteredVillages([]); return; }
    try {
      const data = await fetchAllRows(() =>
        supabase
          .from('households')
          .select('ward_village_group')
          .eq('district', district)
          .eq('township', township)
          .ilike('ward_village_group', `%${escapeLike(group)}%`)
          .order('id')
      );
      const villageSet = new Set();
      (data || []).forEach(row => {
        (row.ward_village_group || '').split(/[,၊]/).map(p => p.trim()).filter(Boolean).forEach(p => {
          if (p.includes('ရွာ') && !p.includes('အုပ်စု') && !p.includes('ရပ်ကွက်')) villageSet.add(p);
        });
      });
      setFilteredVillages([...villageSet].sort());
    } catch { setFilteredVillages([]); }
  };

  const userCachePrefix = `${CACHE_KEY}_${user?.id || 'anon'}`;

  // ─── Load distinct submission years ──────────────────────
  const loadSubmissionYears = async () => {
    try {
      const { data, error: yrsErr } = await supabase.rpc('stats_submission_years');
      if (yrsErr) throw yrsErr;
      setAvailableYears((data || []).map(r => String(r.year)));
    } catch (err) { console.error('Failed to load submission years:', err); }
  };

  // ─── Main stats fetch ─────────────────────────────────────
  const loadStats = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    setError(null);
    const cacheKey = `${userCachePrefix}_${selectedDistrict || 'all'}_${selectedTownship || 'all'}_${selectedWard || 'all'}_${selectedGroup || 'all'}_${selectedVillage || 'all'}_${selectedYear || 'all'}_${selectedHalf || 'all'}`;
    if (!forceRefresh) {
      const cached = readCache(cacheKey);
      if (cached) { setStatsData(cached); setLoading(false); return; }
    }
    try {
      const { data, error: rpcErr } = await supabase.rpc('stats_breakdown', {
        p_district: selectedDistrict || null,
        p_township: selectedTownship || null,
        p_ward: selectedWard || null,
        p_village: selectedVillage || null,
        p_group: selectedGroup || null,
        p_year: selectedYear ? parseInt(selectedYear, 10) : null,
        p_half: selectedHalf || null,
      });
      if (rpcErr) throw rpcErr;
      setStatsData(data);
      writeCache(cacheKey, data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [selectedDistrict, selectedTownship, selectedWard, selectedGroup, selectedVillage, selectedYear, selectedHalf, userCachePrefix]);

  // Initial load: districts & submission years (loadStats runs via the [loadStats] effect below)
  useEffect(() => { loadDistricts(); loadSubmissionYears(); }, []);
  useEffect(() => { loadStats(); }, [loadStats]);

  // District change → reset everything below
  useEffect(() => {
    loadTownships(selectedDistrict);
    setSelectedTownship('');
    setSelectedWard('');
    setSelectedGroup('');
    setSelectedVillage('');
  }, [selectedDistrict]);

  // Township change → load wards/groups, reset below
  useEffect(() => {
    loadLocations(selectedDistrict, selectedTownship);
    setSelectedWard('');
    setSelectedGroup('');
    setSelectedVillage('');
  }, [selectedTownship]);

  // Group change → load villages for that group, reset village
  useEffect(() => {
    setSelectedVillage('');
    if (selectedGroup) loadVillagesForGroup(selectedDistrict, selectedTownship, selectedGroup);
    else setFilteredVillages([]);
  }, [selectedGroup]);

  // Ward selected → clear group/village
  useEffect(() => {
    if (selectedWard) { setSelectedGroup(''); setSelectedVillage(''); setFilteredVillages([]); }
  }, [selectedWard]);

  // ─── Derived data ─────────────────────────────────────────
  const totalStats = statsData?.totalStats || {};
  const allReligions = statsData?.allReligions || [];
  const allNationalities = statsData?.allNationalities || [];
  const allOccupations = statsData?.allOccupations || [];

  const totalPopulation = totalStats.total || 0;
  const totalMale = totalStats.male || 0;
  const totalFemale = totalStats.female || 0;
  const religiousData = allReligions.map(r => ({
    label: r, count: totalStats.relCounts?.[r] || 0,
  })).sort((a, b) => b.count - a.count);

  // Aggregate nationality counts by normalized name
  // e.g., "ဗမာ" (50) + "ဗမာ+ရှမ်း" (30) + "ရှမ်း+ဗမာ" (20) → "ဗမာ": 100
  const aggregatedNatCounts = allNationalities.reduce((acc, n) => {
    const normalized = normalizeNationalityDisplay(n);
    const count = totalStats.natCounts?.[n] || 0;
    acc[normalized] = (acc[normalized] || 0) + count;
    return acc;
  }, {});
  const nationalityData = Object.entries(aggregatedNatCounts)
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);

  const occupationData = occViewMode === 'category'
    ? groupOccupationsByCategory(allOccupations, totalStats.occCounts)
    : allOccupations.map(o => ({
      label: o, count: totalStats.occCounts?.[o] || 0,
    })).sort((a, b) => b.count - a.count);

  return (
    <div className="flex flex-col gap-8 p-6 sm:p-8 xl:p-10 max-w-7xl xl:max-w-[1440px] mx-auto">

      {/* ─── Header ─────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-6 sm:mb-8">
        <div>
          <h2 style={{ fontSize: '20px', margin: '0 0 8px 0', color: '#1A1A1A', fontWeight: '500', letterSpacing: '0.02em' }}>
            DEMOGRAPHIC DASHBOARD
          </h2>
          <p style={{ margin: 0, color: '#737373', fontSize: '11px', fontWeight: '500', fontFamily: "'Inter', sans-serif", textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            Visual analysis of functional age pyramids, gender proportions, religious statistics, and occupational metrics.
          </p>
        </div>
        <div className="flex gap-2 w-full sm:w-auto" style={{ marginTop: '4px' }}>
          <button
            onClick={() => {
              try {
                Object.keys(sessionStorage)
                  .filter(k => k.startsWith(userCachePrefix) || k === CACHE_KEY)
                  .forEach(k => sessionStorage.removeItem(k));
              } catch { }
              loadDistricts();
              loadSubmissionYears();
              loadStats(true);
            }}
            className="flex-1 sm:flex-none flex items-center justify-center gap-1.5"
            style={{ fontSize: '11px', border: '1px solid #E5E7EB', background: 'none', color: '#737373', padding: '6px 14px', cursor: 'pointer', textTransform: 'uppercase', letterSpacing: '0.05em', flexShrink: 0 }}
          >
            ↻ Refresh
          </button>
        </div>
      </div>

      {/* ─── Filter Section ──────────────────────────────── */}
      <div style={{ ...sectionCardStyle, marginBottom: '24px' }}>
        <div style={sectionTitleStyle}>
          <Search size={14} color={colors.black} /> FILTER BY LOCATION
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4 xl:gap-5">

          {/* District */}
          <div>
            <label style={{ fontSize: '11px', fontWeight: '500', color: '#737373', display: 'block', letterSpacing: '0.02em' }}>
              ခရိုင် (DISTRICT)
            </label>
            <CustomLocationSelect
              value={selectedDistrict}
              onChange={val => setSelectedDistrict(val)}
              options={districts}
              placeholder={isMobile ? "--- အားလုံး (All) ---" : "--- အားလုံး (All Districts) ---"}
              disabled={false}
            />
          </div>

          {/* Township */}
          <div>
            <label style={{ fontSize: '11px', fontWeight: '500', color: '#737373', display: 'block', letterSpacing: '0.02em' }}>
              မြို့နယ် (TOWNSHIP)
            </label>
            <CustomLocationSelect
              value={selectedTownship}
              onChange={val => setSelectedTownship(val)}
              options={townships}
              placeholder={isMobile ? "--- အားလုံး (All) ---" : "--- အားလုံး (All Townships) ---"}
              disabled={!selectedDistrict}
            />
          </div>

          {/* Ward */}
          <div>
            <label style={{ fontSize: '11px', fontWeight: '500', color: '#737373', display: 'block', letterSpacing: '0.02em' }}>
              ရပ်ကွက် (WARD)
            </label>
            <CustomLocationSelect
              value={selectedWard}
              onChange={val => setSelectedWard(val)}
              options={wards}
              placeholder={isMobile ? "--- အားလုံး (All) ---" : "--- အားလုံး (All Wards) ---"}
              disabled={!selectedTownship}
            />
          </div>

          {/* Group */}
          <div>
            <label style={{ fontSize: '11px', fontWeight: '500', color: '#737373', display: 'block', letterSpacing: '0.02em' }}>
              အုပ်စု (GROUP)
            </label>
            <CustomLocationSelect
              value={selectedGroup}
              onChange={val => setSelectedGroup(val)}
              options={groups}
              placeholder={isMobile ? "--- အားလုံး (All) ---" : "--- အားလုံး (All Groups) ---"}
              disabled={!selectedTownship || !!selectedWard}
            />
          </div>

          {/* Village */}
          <div>
            <label style={{ fontSize: '11px', fontWeight: '500', color: '#737373', display: 'block', letterSpacing: '0.02em' }}>
              ကျေးရွာ (VILLAGE)
            </label>
            <CustomLocationSelect
              value={selectedVillage}
              onChange={val => setSelectedVillage(val)}
              options={filteredVillages}
              placeholder={isMobile ? "--- အားလုံး (All) ---" : "--- အားလုံး (All Villages) ---"}
              disabled={!selectedGroup}
            />
          </div>

        </div>

        {/* Submission Date Filters: Year & Semiannual (6-month) */}
        <div style={{ marginTop: '16px', paddingTop: '16px', borderTop: '1px solid #F3F4F6' }}>
          <div style={{ fontSize: '10px', fontWeight: '600', color: '#737373', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Calendar size={12} color="#1A1A1A" /> FILTER BY SUBMISSION DATE (YEAR / SEMIANNUAL)
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 sm:gap-4 xl:gap-5">
            <div>
              <label style={{ fontSize: '11px', fontWeight: '500', color: '#737373', display: 'block', letterSpacing: '0.02em' }}>
                ခုနှစ် (YEAR)
              </label>
              <CustomLocationSelect
                value={selectedYear}
                onChange={val => setSelectedYear(val)}
                options={availableYears}
                placeholder={isMobile ? "--- အားလုံး (All) ---" : "--- အားလုံး (All Years) ---"}
                disabled={false}
              />
            </div>
            <div className="lg:col-span-2">
              <label style={{ fontSize: '11px', fontWeight: '500', color: '#737373', display: 'block', letterSpacing: '0.02em' }}>
                ၆ လပတ် (SEMIANNUAL)
              </label>
              <CustomLocationSelect
                value={selectedHalf}
                onChange={val => setSelectedHalf(val)}
                options={DEMO_SEMIANNUAL_OPTIONS}
                placeholder={isMobile ? "--- အားလုံး (All) ---" : "--- တစ်နှစ်လုံး (Full Year / All) ---"}
                disabled={false}
              />
            </div>
          </div>
        </div>

        {/* Active filter breadcrumb */}
        {(selectedDistrict || selectedYear || selectedHalf) && (
          <div style={{ marginTop: '16px', display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <span style={{ fontSize: '11px', color: '#737373', textTransform: 'uppercase' }}>Active Filters:</span>
            {selectedDistrict && (
              <span style={{ fontSize: '11px', border: `1px solid ${colors.forestGreen}`, padding: '2px 8px', color: colors.forestGreen, fontWeight: '500' }}>{selectedDistrict}</span>
            )}
            {selectedTownship && (
              <span style={{ fontSize: '11px', border: `1px solid ${colors.forestGreen}`, padding: '2px 8px', color: colors.forestGreen, fontWeight: '500' }}>{selectedTownship}</span>
            )}
            {selectedWard && (
              <span style={{ fontSize: '11px', border: `1px solid ${colors.forestGreen}`, padding: '2px 8px', color: colors.forestGreen, fontWeight: '500' }}>{selectedWard}</span>
            )}
            {selectedGroup && (
              <span style={{ fontSize: '11px', border: `1px solid ${colors.forestGreen}`, padding: '2px 8px', color: colors.forestGreen, fontWeight: '500' }}>{selectedGroup}</span>
            )}
            {selectedVillage && (
              <span style={{ fontSize: '11px', border: `1px solid ${colors.forestGreen}`, padding: '2px 8px', color: colors.forestGreen, fontWeight: '500' }}>{selectedVillage}</span>
            )}
            {selectedYear && (
              <span style={{ fontSize: '11px', border: `1px solid ${colors.black}`, padding: '2px 8px', color: colors.black, fontWeight: '600', fontFamily: 'var(--font-mono)' }}>Year: {selectedYear}</span>
            )}
            {selectedHalf && (
              <span style={{ fontSize: '11px', border: `1px solid ${colors.black}`, padding: '2px 8px', color: colors.black, fontWeight: '600' }}>{selectedHalf === 'H1' ? 'H1 (Jan – Jun)' : 'H2 (Jul – Dec)'}</span>
            )}
            <button
              onClick={() => { setSelectedDistrict(''); setSelectedTownship(''); setSelectedWard(''); setSelectedGroup(''); setSelectedVillage(''); setSelectedYear(''); setSelectedHalf(''); }}
              style={{ fontSize: '11px', border: `1px solid ${colors.black}`, background: 'none', color: colors.black, padding: '2px 8px', cursor: 'pointer', textTransform: 'uppercase' }}
            >
              Clear
            </button>
          </div>
        )}
      </div>

      {/* ─── Loading Circle in Gap when filtering ────────────── */}
      {loading && (
        <div className="tps-panel-enter flex flex-col items-center justify-center gap-3 py-8 my-3 bg-white border border-gray-200 shadow-sm">
          <div className="w-8 h-8 border-2 border-gray-200 border-t-gray-900 rounded-full animate-spin" />
          <span className="text-[11px] font-bold text-gray-900 uppercase tracking-[0.2em] font-mono">
            LOADING
          </span>
        </div>
      )}

      {/* ─── Error ───────────────────────────────────────── */}
      {error && !loading && (
        <div style={{ border: '1px solid #E5E7EB', marginBottom: '24px' }}>
          <EmptyState
            type={!navigator.onLine ? 'offline' : 'error'}
            message="Could not load demographic data."
            detail={error}
            action={{ label: 'Retry', onClick: () => loadStats(true) }}
          />
        </div>
      )}

      {/* ─── Charts ──────────────────────────────────────── */}
      {!error && statsData && (
        <>
          {/* ── Summary Strip ──────────────────────────────── */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 xl:gap-4 mb-4">
            {[
              { label: 'Total Population', value: totalPopulation, accent: colors.forestGreen, textColor: colors.forestGreen },
              { label: 'Male · ကျား', value: totalMale, accent: colors.slateGray },
              { label: 'Female · မ', value: totalFemale, accent: '#A1887F' },
            ].map(({ label, value, accent, textColor }) => (
              <div key={label} style={{ backgroundColor: '#fff', border: '1px solid #E5E7EB', padding: '16px 20px', borderTop: `3px solid ${accent}` }} className="xl:py-5 xl:px-6">
                <div style={{ fontSize: '10px', color: '#737373', fontWeight: '600', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '8px' }}>{label}</div>
                <div style={{ fontSize: '28px', fontWeight: '700', color: textColor || '#1A1A1A', fontFamily: 'var(--font-mono)', lineHeight: 1 }}>{value.toLocaleString()}</div>
              </div>
            ))}
          </div>

          {/* ── Religious Statistics (full width) ──────────── */}
          <div style={sectionCardStyle}>
            <div style={sectionTitleStyle}>
              <MapPin size={13} color={colors.black} /> RELIGIOUS STATISTICS
            </div>
            <CircleStatChart data={religiousData} colorsPalette={colors.religionPalette} />
          </div>

          {/* ── Nationality Statistics (full width) ───────── */}
          <div style={sectionCardStyle}>
            <div style={sectionTitleStyle}>
              <Globe size={13} color={colors.black} /> NATIONALITY STATISTICS
            </div>
            <CircleStatChart data={nationalityData} colorsPalette={colors.nationalityPalette} />
          </div>

          {/* ── Occupation Statistics (full width) ────────── */}
          <div style={sectionCardStyle}>
            <div style={{ ...sectionTitleStyle, justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Briefcase size={13} color={colors.black} /> OCCUPATION STATISTICS
              </span>
              <div style={{ display: 'inline-flex', border: '1px solid #E5E7EB' }} role="group" aria-label="Occupation view mode">
                {[
                  { key: 'category', label: 'Category' },
                  { key: 'detail', label: 'Detail' },
                ].map(({ key, label }) => {
                  const active = occViewMode === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setOccViewMode(key)}
                      style={{
                        padding: '3px 10px',
                        fontSize: '10px',
                        fontWeight: '600',
                        textTransform: 'uppercase',
                        letterSpacing: '0.05em',
                        cursor: 'pointer',
                        border: 'none',
                        backgroundColor: active ? '#1A1A1A' : '#FFFFFF',
                        color: active ? '#FFFFFF' : '#737373',
                        transition: 'background-color 120ms, color 120ms',
                      }}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
            <CircleStatChart
              data={occupationData}
              colorsPalette={colors.occupationPalette}
              showHoverDetails={occViewMode === 'category'}
            />
          </div>

          {/* ── Age Pyramid (full width) ───────────────────── */}
          <div style={{ ...sectionCardStyle, marginBottom: '16px' }}>
            <div style={sectionTitleStyle}>
              <Users size={13} color={colors.black} /> FUNCTIONAL AGE GROUPS
            </div>
            <AgePyramid stats={totalStats} />
          </div>

          {/* ── Print / Export toolbar ─────────────────────── */}
          {isSubTownship ? (
            <div className="tps-stats-toolbar" style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '8px' }}>
              <span style={{ fontSize: '11px', color: '#737373', fontStyle: 'italic' }}>
                View-only (Sub-Township) — Print is restricted for this account.
              </span>
            </div>
          ) : isDistrictViewer ? (
            <div className="tps-stats-toolbar" style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
              {approvedTypes.has('print') ? (
                <button type="button" onClick={() => { printDemographicDashboard({ totalStats, allReligions, allNationalities, allOccupations, selectedDistrict, selectedTownship, selectedWard, selectedGroup, selectedVillage, selectedYear, selectedHalf, occViewMode }); markUsed('print'); }}
                  onMouseOver={e => { e.currentTarget.style.backgroundColor = '#065F46'; }}
                  onMouseOut={e => { e.currentTarget.style.backgroundColor = '#15803D'; }}
                  style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 16px', border: '1px solid #15803D', backgroundColor: '#15803D', color: '#FFFFFF', fontSize: '11px', fontWeight: '600', cursor: 'pointer', textTransform: 'uppercase', letterSpacing: '0.05em', flexShrink: 0, transition: 'background-color 120ms' }}>
                  <Printer size={13} /> Print — Legal (Approved)
                </button>
              ) : (
                <button type="button" onClick={() => submitRequest('print')} disabled={reqSending || reqSent === 'print'}
                  style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 16px', border: '1px solid #1A1A1A', backgroundColor: '#1A1A1A', color: '#FFFFFF', fontSize: '11px', fontWeight: '500', cursor: reqSending ? 'not-allowed' : 'pointer', textTransform: 'uppercase', letterSpacing: '0.05em', flexShrink: 0, opacity: reqSent === 'print' ? 0.6 : 1 }}>
                  {reqSent === 'print' ? <><CheckCircle2 size={13} /> Requested</> : <><Send size={13} /> Request Print</>}
                </button>
              )}
              {approvedTypes.size > 0 && (
                <span style={{ fontSize: '10px', color: '#065F46', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <CheckCircle2 size={12} /> Permission granted by administrator.
                </span>
              )}
              {reqSent && approvedTypes.size === 0 && (
                <span style={{ fontSize: '10px', color: '#065F46', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <CheckCircle2 size={12} /> Request sent. Administrator has been notified.
                </span>
              )}
            </div>
          ) : (
            <div className="tps-stats-toolbar" style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '8px' }}>
              <button type="button"
                onClick={() => { if (!statsData) return; printDemographicDashboard({ totalStats, allReligions, allNationalities, allOccupations, selectedDistrict, selectedTownship, selectedWard, selectedGroup, selectedVillage, selectedYear, selectedHalf, occViewMode }); }}
                onMouseOver={e => { e.currentTarget.style.backgroundColor = '#FFFFFF'; e.currentTarget.style.color = '#1A1A1A'; }}
                onMouseOut={e => { e.currentTarget.style.backgroundColor = '#1A1A1A'; e.currentTarget.style.color = '#FFFFFF'; }}
                disabled={!statsData || loading}
                style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 16px', border: '1px solid #1A1A1A', backgroundColor: '#1A1A1A', color: '#FFFFFF', fontSize: '11px', fontWeight: '500', cursor: !statsData || loading ? 'not-allowed' : 'pointer', textTransform: 'uppercase', letterSpacing: '0.05em', flexShrink: 0, opacity: !statsData || loading ? 0.45 : 1, transition: 'background-color 120ms cubic-bezier(0.23,1,0.32,1), color 120ms cubic-bezier(0.23,1,0.32,1)' }}>
                <Printer size={13} /> Print (Legal)
              </button>
            </div>
          )}
        </>
      )}

    </div>
  );
};

export default DemographicDashboard;
