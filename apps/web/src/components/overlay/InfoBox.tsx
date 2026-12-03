import React from 'react';
import styles from './ModalWindow.module.css';

interface InfoBoxProps {
  tone?: 'grey' | 'amber' | 'red';
  title?: string;
  children: React.ReactNode;
}

export function InfoBox({ tone = 'grey', title, children }: InfoBoxProps) {
  const toneClass =
    tone === 'amber'
      ? styles.infoAmber
      : tone === 'red'
        ? styles.infoRed
        : styles.infoGrey;

  return (
    <div className={`${styles.infoBox} ${toneClass}`}>
      {title && <strong style={{ fontWeight: 700 }}>{title}</strong>}
      <div>{children}</div>
    </div>
  );
}
