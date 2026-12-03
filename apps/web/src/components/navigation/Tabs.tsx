import React, { useRef } from 'react';
import { Link } from 'react-router-dom';
import { MODULES, type ModuleKey } from '../../config/modules';
import { CountPill } from '../primitives/Badge';
import styles from './Tabs.module.css';

export interface TabDefinition {
  id: string;
  label: string;
  count?: string | number;
  countTone?: 'neutral' | 'warning' | 'danger' | 'module';
  to?: string;
}

interface TabsProps {
  ariaLabel: string;
  module: ModuleKey;
  tabs: TabDefinition[];
  activeId: string;
  onChange?: (id: string) => void;
  trailing?: React.ReactNode;
}

export function Tabs({
  ariaLabel,
  module,
  tabs,
  activeId,
  onChange,
  trailing,
}: TabsProps) {
  const mod = MODULES[module];
  const refs = useRef<Array<HTMLElement | null>>([]);

  function handleKeyDown(e: React.KeyboardEvent, idx: number) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const delta = e.key === 'ArrowRight' ? 1 : -1;
    const nextIdx = (idx + delta + tabs.length) % tabs.length;
    refs.current[nextIdx]?.focus();
    const nextTab = tabs[nextIdx];
    if (nextTab && onChange && !nextTab.to) {
      onChange(nextTab.id);
    }
  }

  return (
    <div
      className={styles.tabsRow}
      style={
        {
          '--tab-accent': mod.colorVar,
          '--tab-text': mod.textVar,
        } as React.CSSProperties
      }
    >
      <div role="tablist" aria-label={ariaLabel} className={styles.tablist}>
        {tabs.map((tab, idx) => {
          const active = tab.id === activeId;
          const cls = `${styles.tab} ${active ? styles.tabActive : ''}`;
          const content = (
            <>
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <CountPill
                  value={tab.count}
                  tone={tab.countTone ?? (active ? 'module' : 'neutral')}
                  module={module}
                />
              )}
            </>
          );

          if (tab.to) {
            return (
              <Link
                key={tab.id}
                ref={(el) => {
                  refs.current[idx] = el;
                }}
                to={tab.to}
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                className={cls}
                onKeyDown={(e) => handleKeyDown(e, idx)}
              >
                {content}
              </Link>
            );
          }

          return (
            <button
              key={tab.id}
              ref={(el) => {
                refs.current[idx] = el;
              }}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              className={cls}
              onClick={() => onChange?.(tab.id)}
              onKeyDown={(e) => handleKeyDown(e, idx)}
            >
              {content}
            </button>
          );
        })}
      </div>
      {trailing && <div className={styles.trailing}>{trailing}</div>}
    </div>
  );
}
