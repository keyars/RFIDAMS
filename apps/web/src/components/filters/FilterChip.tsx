import React from 'react';
import { MODULES, type ModuleKey } from '../../config/modules';
import styles from './FilterBar.module.css';

interface FilterChipProps {
  label: string;
  applied?: boolean;
  dashed?: boolean;
  module?: ModuleKey;
  showCaret?: boolean;
  onClick?: () => void;
}

export function FilterChip({
  label,
  applied = false,
  dashed = false,
  module = 'dashboard',
  showCaret = true,
  onClick,
}: FilterChipProps) {
  const mod = MODULES[module];
  const style = applied
    ? ({
        '--chip-tint': mod.tintVar,
        '--chip-border': mod.colorVar,
        '--chip-text': mod.textVar,
      } as React.CSSProperties)
    : undefined;

  return (
    <button
      type="button"
      className={[
        styles.chip,
        applied ? styles.chipApplied : '',
        dashed ? styles.chipAdd : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={style}
      onClick={onClick}
    >
      <span>{showCaret && !dashed ? `${label} ▾` : label}</span>
    </button>
  );
}
