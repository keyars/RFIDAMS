import React from 'react';
import { Link } from 'react-router-dom';
import { MODULES, type ModuleKey } from '../../config/modules';
import styles from './SideMenu.module.css';

export interface SideMenuItemDef {
  id: string;
  title: string;
  description?: string;
  count?: string | number;
  to?: string;
}

interface SideMenuProps {
  ariaLabel: string;
  items: SideMenuItemDef[];
  activeId: string;
  module?: ModuleKey;
  onSelect?: (id: string) => void;
}

export function SideMenu({
  ariaLabel,
  items,
  activeId,
  module,
  onSelect,
}: SideMenuProps) {
  const activeVars = module
    ? ({
        '--sidemenu-active-bg': MODULES[module].tintVar,
        '--sidemenu-active-fg': MODULES[module].textVar,
      } as React.CSSProperties)
    : undefined;

  return (
    <nav aria-label={ariaLabel} className={styles.menu} style={activeVars}>
      {items.map((item) => {
        const active = item.id === activeId;
        const cls = `${styles.item} ${active ? styles.itemActive : ''}`;
        const inner = (
          <>
            <div className={styles.textCol}>
              <span
                className={`${styles.title} ${active ? styles.titleActive : ''}`}
              >
                {item.title}
              </span>
              {item.description && (
                <span className={styles.desc}>{item.description}</span>
              )}
            </div>
            {item.count !== undefined && (
              <span className={styles.count}>{item.count}</span>
            )}
          </>
        );

        if (item.to) {
          return (
            <Link
              key={item.id}
              to={item.to}
              aria-current={active ? 'page' : undefined}
              className={cls}
            >
              {inner}
            </Link>
          );
        }

        return (
          <button
            key={item.id}
            type="button"
            aria-current={active ? 'page' : undefined}
            className={cls}
            onClick={() => onSelect?.(item.id)}
          >
            {inner}
          </button>
        );
      })}
    </nav>
  );
}
