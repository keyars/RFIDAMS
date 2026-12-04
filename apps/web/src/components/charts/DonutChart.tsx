import { Link, useNavigate } from 'react-router-dom';
import styles from './DonutChart.module.css';

export interface DonutSegment {
  name: string;
  value: number;
  displayValue: string;
  color: string;
  to?: string;
  title?: string;
}

interface DonutChartProps {
  segments: DonutSegment[];
  centerValue?: string;
  centerCaption?: string;
  centerTo?: string;
  size?: number;
  radius?: number;
  strokeWidth?: number;
  legendGap?: number;
  gap?: number;
  ariaLabel: string;
}

export function DonutChart({
  segments,
  centerValue,
  centerCaption,
  centerTo,
  size = 140,
  radius = 54,
  strokeWidth = 16,
  legendGap = 10,
  gap = 18,
  ariaLabel,
}: DonutChartProps) {
  const navigate = useNavigate();
  const total = segments.reduce((sum, s) => sum + s.value, 0) || 1;
  const circumference = 2 * Math.PI * radius;
  let offsetAcc = 0;

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap, flexWrap: 'wrap' }}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 140 140"
        role="img"
        aria-label={ariaLabel}
      >
        <g transform="rotate(-90 70 70)">
          {centerValue && (
            <circle
              cx="70"
              cy="70"
              r={radius}
              fill="none"
              stroke="var(--c-row-divider)"
              strokeWidth={strokeWidth}
            />
          )}
          {segments.map((seg) => {
            const len = (circumference * seg.value) / total;
            const dash = `${len.toFixed(2)} ${(circumference - len).toFixed(2)}`;
            const offset = (-offsetAcc).toFixed(2);
            offsetAcc += len;
            return (
              <circle
                key={seg.name}
                cx="70"
                cy="70"
                r={radius}
                fill="none"
                stroke={seg.color}
                strokeWidth={strokeWidth}
                strokeDasharray={dash}
                strokeDashoffset={offset}
                className={seg.to ? styles.sliceClickable : undefined}
                onClick={seg.to ? () => navigate(seg.to!) : undefined}
              >
                <title>{seg.title ?? `${seg.name}: ${seg.displayValue}`}</title>
              </circle>
            );
          })}
        </g>
        {!centerValue && <circle cx="70" cy="70" r={radius - strokeWidth / 2} fill="#FFFFFF" />}
        {centerValue && (
          <g
            onClick={centerTo ? () => navigate(centerTo) : undefined}
            style={centerTo ? { cursor: 'pointer' } : undefined}
          >
            <text
              x="70"
              y={centerCaption ? '68' : '76'}
              textAnchor="middle"
              style={{
                font: `800 24px var(--font-heading)`,
                fill: 'var(--c-text)',
              }}
            >
              {centerValue}
            </text>
            {centerCaption && (
              <text
                x="70"
                y="88"
                textAnchor="middle"
                style={{
                  font: `500 11px var(--font-body)`,
                  fill: 'var(--c-text-muted)',
                }}
              >
                {centerCaption}
              </text>
            )}
          </g>
        )}
      </svg>

      <div style={{ flex: '1 1 120px', display: 'flex', flexDirection: 'column', gap: Math.max(4, legendGap - 2) }}>
        {segments.map((seg) => {
          const rowInner = (
            <>
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 'var(--r-xs)',
                  background: seg.color,
                  flex: 'none',
                }}
              />
              <span style={{ flex: 1, color: 'var(--c-text-muted)' }}>{seg.name}</span>
              <span className="tabular-nums" style={{ fontWeight: 600, color: 'var(--c-text)' }}>
                {seg.displayValue}
              </span>
              {seg.to && (
                <span className={styles.arrow} aria-hidden="true">
                  →
                </span>
              )}
            </>
          );

          if (seg.to) {
            return (
              <Link
                key={seg.name}
                to={seg.to}
                title={seg.title ?? `View ${seg.name} in Assets`}
                className={styles.legendLink}
              >
                {rowInner}
              </Link>
            );
          }

          return (
            <div key={seg.name} className={styles.legendRow}>
              {rowInner}
            </div>
          );
        })}
      </div>
    </div>
  );
}
