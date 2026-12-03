import React from 'react';
import styles from './FilterBar.module.css';

interface FilterBarProps {
  children: React.ReactNode;
  resultText?: React.ReactNode;
}

export function FilterBar({ children, resultText }: FilterBarProps) {
  return (
    <div className={styles.bar}>
      {children}
      {resultText && <span className={styles.meta}>{resultText}</span>}
    </div>
  );
}
