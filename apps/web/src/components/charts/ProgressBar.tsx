import { MODULES, type ModuleKey } from '../../config/modules';

interface ProgressBarProps {
  value: number;
  module?: ModuleKey;
  color?: string;
  height?: number;
  ariaLabel?: string;
}

export function ProgressBar({
  value,
  module = 'dashboard',
  color,
  height = 7,
  ariaLabel,
}: ProgressBarProps) {
  const clamped = Math.max(0, Math.min(100, value));
  const fill = color ?? MODULES[module].colorVar;

  return (
    <div
      role="progressbar"
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={ariaLabel}
      style={{
        width: '100%',
        height,
        borderRadius: 'var(--r-pill)',
        background: 'var(--c-row-divider)',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          width: `${clamped}%`,
          height: '100%',
          borderRadius: 'var(--r-pill)',
          background: fill,
        }}
      />
    </div>
  );
}
