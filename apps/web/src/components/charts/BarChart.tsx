export interface StackedBarPoint {
  label: string;
  primary: number;
  secondary?: number;
}

interface BarChartProps {
  data: StackedBarPoint[];
  maxY: number;
  yTicks: Array<{ value: number; label: string }>;
  primaryColor: string;
  secondaryColor?: string;
  mode?: 'stacked' | 'grouped';
  ariaLabel: string;
}

export function BarChart({
  data,
  maxY,
  yTicks,
  primaryColor,
  secondaryColor = 'var(--c-navy)',
  mode = 'stacked',
  ariaLabel,
}: BarChartProps) {
  const base = 180;
  const top = 20;
  const chartH = base - top;
  const plotW = 512;
  const slot = plotW / Math.max(1, data.length);

  return (
    <svg
      viewBox="0 0 560 210"
      style={{ width: '100%', height: 'auto' }}
      role="img"
      aria-label={ariaLabel}
    >
      {yTicks.map((tick) => {
        const y = base - (tick.value / maxY) * chartH;
        return (
          <g key={tick.label}>
            <line
              x1="40"
              x2="552"
              y1={y.toFixed(1)}
              y2={y.toFixed(1)}
              stroke="var(--c-row-divider)"
            />
            <text
              x="32"
              y={(y + 3).toFixed(1)}
              textAnchor="end"
              style={{
                font: '500 10px var(--font-body)',
                fill: 'var(--c-text-faint)',
              }}
            >
              {tick.label}
            </text>
          </g>
        );
      })}

      {data.map((d, i) => {
        if (mode === 'grouped') {
          const groupW = slot * 0.64;
          const bw = groupW / 2 - 2;
          const x1 = 40 + i * slot + (slot - groupW) / 2;
          const x2 = x1 + bw + 4;
          const h1 = (d.primary / maxY) * chartH;
          const h2 = ((d.secondary ?? 0) / maxY) * chartH;
          return (
            <g key={d.label}>
              <rect
                x={x1.toFixed(1)}
                y={(base - h1).toFixed(1)}
                width={bw.toFixed(1)}
                height={h1.toFixed(1)}
                rx="3"
                fill={primaryColor}
              />
              {d.secondary !== undefined && (
                <rect
                  x={x2.toFixed(1)}
                  y={(base - h2).toFixed(1)}
                  width={bw.toFixed(1)}
                  height={h2.toFixed(1)}
                  rx="3"
                  fill={secondaryColor}
                />
              )}
              <text
                x={(x1 + groupW / 2).toFixed(1)}
                y="200"
                textAnchor="middle"
                style={{
                  font: '500 10px var(--font-body)',
                  fill: 'var(--c-text-faint)',
                }}
              >
                {d.label}
              </text>
            </g>
          );
        }

        const bw = slot * 0.56;
        const x = 40 + i * slot + (slot - bw) / 2;
        const h = (d.primary / maxY) * chartH;
        const mh =
          d.secondary !== undefined
            ? Math.max(3, (d.secondary / maxY) * chartH)
            : 0;
        return (
          <g key={d.label}>
            <rect
              x={x.toFixed(1)}
              y={(base - h).toFixed(1)}
              width={bw.toFixed(1)}
              height={h.toFixed(1)}
              rx="4"
              fill={primaryColor}
            />
            {d.secondary !== undefined && (
              <rect
                x={x.toFixed(1)}
                y={(base - h - mh - 2).toFixed(1)}
                width={bw.toFixed(1)}
                height={mh.toFixed(1)}
                rx="2"
                fill={secondaryColor}
              />
            )}
            <text
              x={(x + bw / 2).toFixed(1)}
              y="200"
              textAnchor="middle"
              style={{
                font: '500 10px var(--font-body)',
                fill: 'var(--c-text-faint)',
              }}
            >
              {d.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
