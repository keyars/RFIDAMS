import React, { useEffect, useRef, useState } from 'react';
import styles from './Button.module.css';

export interface DropdownMenuItem {
  id: string;
  label: string;
  danger?: boolean;
  dividerBefore?: boolean;
  onSelect: () => void;
}

interface DropdownMenuProps {
  trigger: (props: {
    open: boolean;
    toggle: () => void;
    'aria-expanded': boolean;
    'aria-haspopup': 'menu';
  }) => React.ReactNode;
  items: DropdownMenuItem[];
  defaultOpen?: boolean;
  align?: 'left' | 'right';
}

export function DropdownMenu({
  trigger,
  items,
  defaultOpen = false,
  align = 'right',
}: DropdownMenuProps) {
  const [open, setOpen] = useState(defaultOpen);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className={styles.dropdownWrap}>
      {trigger({
        open,
        toggle: () => setOpen((prev) => !prev),
        'aria-expanded': open,
        'aria-haspopup': 'menu',
      })}
      {open && (
        <div
          role="menu"
          className={styles.dropdownMenu}
          style={align === 'left' ? { left: 0, right: 'auto' } : undefined}
        >
          {items.map((item) => (
            <React.Fragment key={item.id}>
              {item.dividerBefore && <div className={styles.dropdownDivider} />}
              <button
                type="button"
                role="menuitem"
                className={[
                  styles.dropdownItem,
                  item.danger ? styles.dropdownItemDanger : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
              >
                <span>{item.label}</span>
              </button>
            </React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
}
