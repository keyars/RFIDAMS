import { useEffect, useRef, useState } from 'react';
import { cardStyle, h2Style } from '../audits/auditsUi';
import { formatCell, type ChartData, type Row } from './reportsApi';

/** Plain SVG charts. The same numbers are always in a table below, so colour is never the only carrier. */

// One or two series use the design's pink and navy; more use a set checked for colour-blind separation
const PAIR = ['#DB2777', '#0B1B3F'];
const SET = ['#DB2777', '#2563EB', '#D97706', '#0D9488', '#7C3AED', '#65A30D'];
const INK = '#0B1B3F';
const MUTED = '#4A5A78';
const GRID = '#EEF1F6';

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

const num = (r: Row, k: string) => Math.max(0, Number(r[k] ?? 0));

function short(n: number, unit: ChartData['unit']) {
  if (unit === 'pct') return `${Math.round(n)}%`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}K`;
  return n.toLocaleString('en-US', { maximumFractionDigits: 1 });
}

/** A round top for the axis: 1, 2, 2.5, 5 or 10 times a power of ten. */
function niceMax(n: number) {
  if (n <= 4) return 4;
  const pow = 10 ** Math.floor(Math.log10(n));
  return [1, 2, 2.5, 4, 5, 10].map((m) => m * pow).find((v) => v >= n)!;
}

/** Bar with rounded data end, square at the baseline */
function bar(x: number, y: number, w: number, h: number, r = 4) {
  const rr = Math.max(0, Math.min(r, w / 2, h));
  return `M${x},${y + h}v${-(h - rr)}q0,${-rr} ${rr},${-rr}h${w - 2 * rr}q${rr},0 ${rr},${rr}v${h - rr}z`;
}

export function Chart({ chart, currency }: { chart: ChartData; currency: string }) {
  const { ref, width } = useWidth();
  const [tip, setTip] = useState<{ x: number; y: number; title: string; lines: string[] } | null>(null);
  const colors = chart.series.length <= 2 ? PAIR : SET;
  const data = chart.data.slice(0, chart.type === 'hbar' ? 20 : 36);
  const full = (v: unknown) => formatCell(v === null || v === undefined ? null : Number(v), chart.unit === 'int' ? 'int' : chart.unit, currency);
  const label = (r: Row) => String(r[chart.x] ?? '');
  const tipFor = (r: Row, x: number, y: number) =>
    setTip({ x, y, title: label(r), lines: chart.series.map((s) => `${s.label}: ${full(r[s.key])}`) });
  const hover = (r: Row, x: number, y: number) => ({ onMouseEnter: () => tipFor(r, x, y), onMouseLeave: () => setTip(null) });

  let body = null;
  let height = 260;
  if (width > 0 && data.length > 0) {
    if (chart.type === 'hbar') {
      const key = chart.series[0].key;
      const row = 28;
      height = data.length * row + 4;
      const names = Math.min(220, width * 0.34);
      const values = 110;
      const max = Math.max(...data.map((r) => num(r, key)), 1);
      body = data.map((r, i) => {
        const w = Math.max(1, (num(r, key) / max) * (width - names - values));
        const y = i * row;
        return (
          <g key={i} {...hover(r, names + w / 2, y)}>
            <rect x={0} y={y} width={width} height={row} fill="transparent" />
            <text x={names - 8} y={y + 18} textAnchor="end" fontSize={12} fill={MUTED}>
              {label(r).length > names / 7 ? `${label(r).slice(0, Math.floor(names / 7))}…` : label(r)}
            </text>
            <path d={`M${names},${y + 6}h${w - Math.min(4, w)}q${Math.min(4, w)},0 ${Math.min(4, w)},4v8q0,4 ${-Math.min(4, w)},4h${-(w - Math.min(4, w))}z`} fill={colors[0]} />
            <text x={names + w + 8} y={y + 18} fontSize={12} fill={INK}>
              {chart.unit === 'money' ? `${currency} ${short(num(r, key), 'int')}` : full(r[key])}
            </text>
          </g>
        );
      });
    } else if (chart.type === 'donut') {
      const key = chart.series[0].key;
      const total = data.reduce((n, r) => n + num(r, key), 0) || 1;
      height = 220;
      const [cx, cy, ro, ri] = [110, 110, 100, 60];
      let angle = -Math.PI / 2;
      body = data.map((r, i) => {
        const sweep = Math.min((num(r, key) / total) * Math.PI * 2, Math.PI * 1.9999);
        const at = (radius: number, a: number) => `${cx + radius * Math.cos(a)},${cy + radius * Math.sin(a)}`;
        const large = sweep > Math.PI ? 1 : 0;
        const d = `M${at(ro, angle)}A${ro},${ro} 0 ${large} 1 ${at(ro, angle + sweep)}L${at(ri, angle + sweep)}A${ri},${ri} 0 ${large} 0 ${at(ri, angle)}Z`;
        angle += sweep;
        return (
          <g key={i} {...hover(r, cx, cy - 20)}>
            <path d={d} fill={SET[i % SET.length]} stroke="#FFFFFF" strokeWidth={2} />
            <rect x={240} y={20 + i * 26} width={12} height={12} rx={3} fill={SET[i % SET.length]} />
            <text x={260} y={31 + i * 26} fontSize={13} fill={INK}>
              {label(r)} · {full(r[key])} ({Math.round((100 * num(r, key)) / total)}%)
            </text>
          </g>
        );
      });
    } else {
      const keys = chart.series.map((s) => s.key);
      const stacked = chart.type === 'stacked';
      const peak = Math.max(...data.map((r) => (stacked ? keys.reduce((n, k) => n + num(r, k), 0) : Math.max(...keys.map((k) => num(r, k))))), 0);
      const max = chart.unit === 'pct' ? 100 : niceMax(peak);
      const [left, top, bottom] = [52, 8, 26];
      const plotW = width - left;
      const plotH = height - top - bottom;
      const slot = plotW / data.length;
      const yOf = (v: number) => top + plotH - (v / max) * plotH;
      const xMid = (i: number) => left + slot * i + slot / 2;
      const every = Math.max(1, Math.ceil(data.length / Math.max(1, Math.floor(plotW / 90))));
      const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => (
        <g key={f}>
          <line x1={left} x2={width} y1={yOf(max * f)} y2={yOf(max * f)} stroke={GRID} />
          <text x={left - 8} y={yOf(max * f) + 4} textAnchor="end" fontSize={11} fill={MUTED}>
            {short(max * f, chart.unit)}
          </text>
        </g>
      ));
      const names = data.map((r, i) =>
        i % every === 0 ? (
          <text key={i} x={xMid(i)} y={height - 8} textAnchor="middle" fontSize={11} fill={MUTED}>
            {label(r).length > (slot * every) / 7 ? `${label(r).slice(0, Math.max(3, Math.floor((slot * every) / 7)))}…` : label(r)}
          </text>
        ) : null,
      );
      let marks;
      if (chart.type === 'line') {
        marks = (
          <>
            {keys.map((k, s) => (
              <g key={k}>
                <polyline points={data.map((r, i) => `${xMid(i)},${yOf(num(r, k))}`).join(' ')} fill="none" stroke={colors[s % colors.length]} strokeWidth={2} />
                {data.map((r, i) => (
                  <circle key={i} cx={xMid(i)} cy={yOf(num(r, k))} r={4} fill={colors[s % colors.length]} stroke="#FFFFFF" strokeWidth={2} />
                ))}
              </g>
            ))}
            {data.map((r, i) => (
              <rect key={i} x={left + slot * i} y={top} width={slot} height={plotH} fill="transparent" {...hover(r, xMid(i), yOf(Math.max(...keys.map((k) => num(r, k)))))} />
            ))}
          </>
        );
      } else {
        const gap = 2;
        const w = Math.max(2, Math.min(44, (slot * 0.7) / (stacked ? 1 : keys.length) - gap));
        marks = data.map((r, i) => {
          let sum = 0;
          const lastShown = [...keys].reverse().find((k) => num(r, k) > 0);
          return (
            <g key={i} {...hover(r, xMid(i), yOf(stacked ? keys.reduce((n, k) => n + num(r, k), 0) : Math.max(...keys.map((k) => num(r, k)))))}>
              <rect x={left + slot * i} y={top} width={slot} height={plotH} fill="transparent" />
              {keys.map((k, s) => {
                const v = num(r, k);
                if (v <= 0) return null;
                const x = stacked ? xMid(i) - w / 2 : xMid(i) - ((w + gap) * keys.length - gap) / 2 + s * (w + gap);
                const y = yOf(sum + v);
                const h = yOf(sum) - y - (stacked && sum > 0 ? gap : 0);
                if (stacked) sum += v;
                return <path key={k} d={bar(x, y, w, Math.max(1, h), !stacked || k === lastShown ? 4 : 0)} fill={colors[s % colors.length]} />;
              })}
            </g>
          );
        });
      }
      body = (
        <>
          {grid}
          {marks}
          {names}
        </>
      );
    }
  }

  const summaryText = data.map((r) => `${label(r)}: ${chart.series.map((s) => `${s.label} ${full(r[s.key])}`).join(', ')}`).join('; ');

  return (
    <section style={cardStyle} className="report-chart">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <h2 style={h2Style}>{chart.title}</h2>
        {chart.series.length > 1 && (
          <ul style={{ display: 'flex', gap: 14, margin: 0, padding: 0, listStyle: 'none', fontSize: 12, color: MUTED }}>
            {chart.series.map((s, i) => (
              <li key={s.key} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 3, background: colors[i % colors.length] }} />
                {s.label}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div ref={ref} style={{ position: 'relative', minWidth: 0 }}>
        {data.length === 0 ? (
          <p style={{ margin: 0, color: MUTED, fontSize: 13 }}>No data for these filters.</p>
        ) : (
          <svg width={width || '100%'} height={height} role="img" aria-label={`${chart.title}. ${summaryText}`} style={{ display: 'block', overflow: 'visible' }}>
            {body}
          </svg>
        )}
        {tip && (
          <div
            aria-hidden="true"
            style={{ position: 'absolute', left: Math.min(Math.max(tip.x - 80, 0), Math.max(0, width - 190)), top: Math.max(0, tip.y - 20 - tip.lines.length * 18), pointerEvents: 'none', background: INK, color: '#FFFFFF', borderRadius: 8, padding: '6px 10px', fontSize: 12, maxWidth: 220, zIndex: 2 }}
          >
            <strong>{tip.title}</strong>
            {tip.lines.map((l) => (
              <div key={l}>{l}</div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
