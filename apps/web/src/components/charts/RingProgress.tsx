interface RingProgressProps {
  percent: number;
  color: string;
  size?: number;
  strokeWidth?: number;
  label?: string;
  sublabel?: string;
  ariaLabel: string;
}

export function RingProgress({
  percent,
  color,
  size = 48,
  strokeWidth = 5,
  label,
  sublabel,
  ariaLabel,
}: RingProgressProps) {
  const r = (size - strokeWidth * 2) / 2;
  const cx = size / 2;
  const cy = size / 2;
  const circumference = 2 * Math.PI * r;
  const dash = `${((circumference * Math.max(0, Math.min(100, percent))) / 100).toFixed(1)} ${circumference.toFixed(1)}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={ariaLabel}
      style={{ flex: 'none' }}
    >
      <circle
        cx={cx}
        cy={cy}
        r={r}
        fill="none"
        stroke="var(--c-row-divider)"
        strokeWidth={strokeWidth}
      />
      <circle
        cx={cx}
        cy={cy}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeDasharray={dash}
        transform={`rotate(-90 ${cx} ${cy})`}
      />
      <text
        x={cx}
        y={sublabel ? cy - 2 : cy + 4}
        textAnchor="middle"
        style={{
          font:
            size >= 90
              ? `800 22px var(--font-heading)`
              : `700 11px var(--font-body)`,
          fill: 'var(--c-text)',
        }}
      >
        {label ?? `${percent}%`}
      </text>
      {sublabel && (
        <text
          x={cx}
          y={cy + 16}
          textAnchor="middle"
          style={{
            font: `500 11px var(--font-body)`,
            fill: 'var(--c-text-muted)',
          }}
        >
          {sublabel}
        </text>
      )}
    </svg>
  );
}
