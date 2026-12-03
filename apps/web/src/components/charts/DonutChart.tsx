export interface DonutSegment {
  name: string;
  value: number;
  displayValue: string;
  color: string;
}

interface DonutChartProps {
  segments: DonutSegment[];
  centerValue?: string;
  centerCaption?: string;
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
  size = 140,
  radius = 54,
  strokeWidth = 16,
  legendGap = 10,
  gap = 18,
  ariaLabel,
}: DonutChartProps) {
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
              />
            );
          })}
        </g>
        {!centerValue && <circle cx="70" cy="70" r={radius - strokeWidth / 2} fill="#FFFFFF" />}
        {centerValue && (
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
        )}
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
      </svg>

      <div style={{ flex: '1 1 120px', display: 'flex', flexDirection: 'column', gap: legendGap }}>
        {segments.map((seg) => (
          <div
            key={seg.name}
            style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}
          >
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
            <span className="tabular-nums" style={{ fontWeight: 600 }}>
              {seg.displayValue}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
