import React from 'react';
import { MODULES, type ModuleKey } from '../../config/modules';
import styles from './Controls.module.css';

interface ChoiceCardProps {
  name: string;
  value: string;
  checked: boolean;
  onChange: (value: string) => void;
  title: string;
  subtitle?: string;
  module?: ModuleKey;
  danger?: boolean;
  trailing?: React.ReactNode;
}

export function ChoiceCard({
  name,
  value,
  checked,
  onChange,
  title,
  subtitle,
  module,
  danger,
  trailing,
}: ChoiceCardProps) {
  const accentStyle = danger
    ? ({
        '--choice-accent': 'var(--c-danger)',
        '--choice-tint': 'var(--c-danger-bg)',
      } as React.CSSProperties)
    : module
      ? ({
          '--choice-accent': MODULES[module].colorVar,
          '--choice-tint': MODULES[module].tintVar,
        } as React.CSSProperties)
      : undefined;

  return (
    <label
      className={`${styles.choiceCard} ${
        checked ? styles.choiceCardSelected : ''
      }`}
      style={accentStyle}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={() => onChange(value)}
        style={{ marginTop: 3 }}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className={styles.choiceTitle}>{title}</div>
        {subtitle && <div className={styles.choiceSub}>{subtitle}</div>}
      </div>
      {trailing}
    </label>
  );
}
