import React from 'react';
import styles from './Panels.module.css';

export interface DetailField {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
}

interface DetailGridProps {
  fields: DetailField[];
  columns?: 1 | 2 | 3;
}

export function DetailGrid({ fields, columns = 2 }: DetailGridProps) {
  return (
    <dl
      className={styles.detailGrid}
      style={{
        margin: 0,
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
      }}
    >
      {fields.map((field) => (
        <div key={field.label} className={styles.detailItem}>
          <dt className={styles.detailLabel}>{field.label}</dt>
          <dd
            className={`${styles.detailValue} ${field.mono ? 'mono' : ''}`}
            style={{ margin: 0 }}
          >
            {field.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
