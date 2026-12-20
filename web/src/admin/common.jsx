import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { adminApi } from '../api';

/** Loads an admin endpoint and reloads it on demand or on an interval. */
export function useAdminData(path, intervalMs = 0) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const reload = useCallback(() => adminApi.get(path).then(d => { setData(d); setError(''); }).catch(e => setError(e.message)), [path]);
  useEffect(() => {
    setData(null);
    reload();
    if (!intervalMs) return undefined;
    const timer = setInterval(reload, intervalMs);
    return () => clearInterval(timer);
  }, [reload, intervalMs]);
  return { data, error, reload };
}

export function StatusFilter({ value, options, onChange }) {
  return (
    <div className="chip-select">
      {options.map(o => <button key={o} className={value === o ? 'active' : ''} onClick={() => onChange(o)}>{o}</button>)}
    </div>
  );
}

export function who(row) {
  const name = row.first_name || row.firstName || '—';
  const username = row.username ? ` @${row.username}` : '';
  return `${name}${username}`;
}

export function Loading({ error }) {
  if (error) return <p className="error-text">{error}</p>;
  return <div className="spinner" />;
}

/** Who is signed in to the admin panel, what their role allows, `go(section)` and the pending counts. */
export const AdminContext = createContext({ me: null, can: () => false, go: () => {}, badges: {} });

/**
 * On a phone the CSS shows each table row as a card, with every cell labelled by its column heading.
 * This copies each heading into its cells' data-label as tables appear or change ('.numeric' report tables
 * keep their columns and scroll sideways instead).
 */
export function useCardTables(ref, ready) {
  useEffect(() => {
    const root = ref.current;
    if (!root) return undefined;
    const label = () => {
      root.querySelectorAll('table.table').forEach(table => {
        const heads = [...table.querySelectorAll('thead th')].map(th => th.textContent.trim());
        table.querySelectorAll('tbody tr').forEach(tr => {
          [...tr.children].forEach((td, i) => {
            const text = heads[i] || '';
            if (td.getAttribute('data-label') !== text) td.setAttribute('data-label', text);
          });
        });
      });
    };
    label();
    const observer = new MutationObserver(label);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [ref, ready]);
}

/** The rendered width of an element, kept up to date (for charts that draw at real pixel size). */
export function useWidth(fallback = 720) {
  const ref = useRef(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(260, Math.round(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}
export const useAdmin = () => useContext(AdminContext);

/** YYYY-MM-DD in Addis Ababa time (UTC+3, no daylight saving). */
export function addisDate(offsetDays = 0) {
  return new Date(Date.now() + 3 * 3600 * 1000 + offsetDays * 86400000).toISOString().slice(0, 10);
}

export const RANGES = [
  { key: '7d', label: '7 days', days: 7, group: 'day' },
  { key: '30d', label: '30 days', days: 30, group: 'day' },
  { key: '90d', label: '90 days', days: 90, group: 'week' },
  { key: '12m', label: '12 months', days: 365, group: 'month' }
];

/** Preset ranges plus custom from/to dates, all in one row. */
export function RangePicker({ value, onChange, showGroup = true }) {
  const set = patch => onChange({ ...value, ...patch, preset: patch.preset || 'custom' });
  return (
    <div className="range-picker">
      <div className="chip-select">
        {RANGES.map(r => (
          <button key={r.key} className={value.preset === r.key ? 'active' : ''}
            onClick={() => onChange({ preset: r.key, from: addisDate(-(r.days - 1)), to: addisDate(0), group: r.group })}>
            {r.label}
          </button>
        ))}
      </div>
      <input type="date" value={value.from} max={value.to} onChange={e => set({ from: e.target.value })} aria-label="From" />
      <input type="date" value={value.to} min={value.from} onChange={e => set({ to: e.target.value })} aria-label="To" />
      {showGroup && (
        <select value={value.group} onChange={e => set({ group: e.target.value })} aria-label="Group by">
          <option value="day">By day</option>
          <option value="week">By week</option>
          <option value="month">By month</option>
        </select>
      )}
    </div>
  );
}

export function initialRange(key = '30d') {
  const r = RANGES.find(x => x.key === key);
  return { preset: key, from: addisDate(-(r.days - 1)), to: addisDate(0), group: r.group };
}

function niceStep(max) {
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw || 1));
  return [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) || mag * 10;
}

/** Bar with a 4px rounded end away from the baseline; works above and below zero. */
function barPath(x, y0, y1, w) {
  const h = Math.abs(y1 - y0);
  const r = Math.min(4, w / 2, h);
  if (h < 0.5) return '';
  if (y1 < y0) return `M${x},${y0}V${y1 + r}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 + r}V${y0}Z`;
  return `M${x},${y0}V${y1 - r}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 - r}V${y0}Z`;
}

/**
 * Grouped bar chart (SVG) with one axis, recessive grid, a hover tooltip per period and a legend for 2+ series.
 * series: [{ key, label, color }]; rows: [{ period, [key]: number }]; format: cents -> label
 */
export function BarChart({ rows, series, format, periodLabel = p => p, height = 220 }) {
  const [hover, setHover] = useState(null);
  const [boxRef, width] = useWidth();
  const pad = { l: 56, r: 8, t: 12, b: 28 };
  const values = rows.flatMap(r => series.map(s => r[s.key] || 0));
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const step = niceStep(Math.max(max - min, 1));
  const top = Math.ceil(max / step) * step || step;
  const bottom = Math.floor(min / step) * step;
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const y = v => pad.t + ((top - v) / (top - bottom)) * plotH;
  const band = plotW / Math.max(rows.length, 1);
  const gap = 2;
  const groupW = Math.min(band * 0.72, 18 * series.length + gap * (series.length - 1));
  const barW = (groupW - gap * (series.length - 1)) / series.length;
  const ticks = [];
  for (let v = bottom; v <= top + 1e-9; v += step) ticks.push(v);
  const labelEvery = Math.ceil(rows.length / Math.max(3, Math.floor(plotW / 70)));
  const active = hover === null ? null : rows[hover];

  return (
    <div className="chart" ref={boxRef}>
      {series.length > 1 && (
        <div className="chart-legend">
          {series.map(s => <span key={s.key}><i style={{ background: s.color }} />{s.label}</span>)}
        </div>
      )}
      <div className="chart-plot">
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={series.map(s => s.label).join(', ')} onMouseLeave={() => setHover(null)}>
          {ticks.map(v => (
            <g key={v}>
              <line x1={pad.l} x2={width - pad.r} y1={y(v)} y2={y(v)} className={v === 0 ? 'chart-zero' : 'chart-grid'} />
              <text x={pad.l - 8} y={y(v) + 4} textAnchor="end" className="chart-tick">{format(v)}</text>
            </g>
          ))}
          {rows.map((r, i) => {
            const x0 = pad.l + band * i + (band - groupW) / 2;
            return (
              <g key={r.period}>
                {hover === i && <rect x={pad.l + band * i} y={pad.t} width={band} height={plotH} className="chart-hover" />}
                {series.map((s, j) => (
                  <path key={s.key} d={barPath(x0 + j * (barW + gap), y(0), y(r[s.key] || 0), barW)} fill={s.color} />
                ))}
                {i % labelEvery === 0 && (
                  <text x={pad.l + band * i + band / 2} y={height - 8} textAnchor="middle" className="chart-tick">{periodLabel(r.period)}</text>
                )}
                <rect x={pad.l + band * i} y={pad.t} width={band} height={plotH} fill="transparent"
                  onMouseEnter={() => setHover(i)} onClick={() => setHover(i)} />
              </g>
            );
          })}
        </svg>
        {active && (
          <div className="chart-tip" style={{ left: `${((pad.l + band * hover + band / 2) / width) * 100}%` }}>
            <strong>{periodLabel(active.period)}</strong>
            {series.map(s => (
              <span key={s.key}><i style={{ background: s.color }} />{s.label}<b>{format(active[s.key] || 0)}</b></span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
