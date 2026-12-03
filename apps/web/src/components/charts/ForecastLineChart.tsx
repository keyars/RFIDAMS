export interface ForecastPoint {
  label: string;
  value: number;
  isForecast?: boolean;
  isToday?: boolean;
}

interface ForecastLineChartProps {
  points: ForecastPoint[];
  maxY: number;
  color?: string;
  ariaLabel: string;
}

export function ForecastLineChart({
  points,
  maxY,
  color = 'var(--m-assets)',
  ariaLabel,
}: ForecastLineChartProps) {
  const left = 48;
  const right = 540;
  const top = 24;
  const bottom = 172;
  const w = right - left;
  const h = bottom - top;

  const coords = points.map((p, i) => ({
    ...p,
    x: left + (i * w) / Math.max(1, points.length - 1),
    y: bottom - (p.value / maxY) * h,
  }));

  const splitIdx = coords.findIndex((c) => c.isForecast);
  const pastCoords = splitIdx === -1 ? coords : coords.slice(0, splitIdx);
  const futureCoords =
    splitIdx === -1
      ? []
      : coords.slice(Math.max(0, splitIdx - 1));

  const toPath = (arr: typeof coords) =>
    arr
      .map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');

  const todayPt = coords.find((c) => c.isToday);

  return (
    <svg
      viewBox="0 0 560 200"
      style={{ width: '100%', height: 'auto' }}
      role="img"
      aria-label={ariaLabel}
    >
      {[0, 0.25, 0.5, 0.75, 1].map((f) => {
        const y = bottom - f * h;
        const val = Math.round(maxY * f);
        return (
          <g key={f}>
            <line
              x1={left}
              x2={right}
              y1={y.toFixed(1)}
              y2={y.toFixed(1)}
              stroke="var(--c-row-divider)"
            />
            <text
              x={left - 8}
              y={(y + 3).toFixed(1)}
              textAnchor="end"
              style={{
                font: '500 10px var(--font-body)',
                fill: 'var(--c-text-faint)',
              }}
            >
              {val.toLocaleString()}
            </text>
          </g>
        );
      })}

      {pastCoords.length > 1 && (
        <path
          d={toPath(pastCoords)}
          fill="none"
          stroke={color}
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      )}

      {futureCoords.length > 1 && (
        <path
          d={toPath(futureCoords)}
          fill="none"
          stroke={color}
          strokeWidth="2"
          strokeDasharray="5 5"
          strokeLinecap="round"
        />
      )}

      {todayPt && (
        <g>
          <circle
            cx={todayPt.x}
            cy={todayPt.y}
            r="5"
            fill={color}
            stroke="var(--c-card)"
            strokeWidth="2"
          />
          <text
            x={todayPt.x}
            y={todayPt.y - 10}
            textAnchor="middle"
            style={{
              font: '600 11px var(--font-body)',
              fill: 'var(--c-text)',
            }}
          >
            Today
          </text>
        </g>
      )}

      {coords.map((c) => (
        <text
          key={c.label}
          x={c.x}
          y="192"
          textAnchor="middle"
          style={{
            font: '500 10px var(--font-body)',
            fill: 'var(--c-text-faint)',
          }}
        >
          {c.label}
        </text>
      ))}
    </svg>
  );
}
