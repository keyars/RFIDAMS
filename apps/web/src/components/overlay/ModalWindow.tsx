import React, { useEffect, useRef } from 'react';
import { MODULES, type ModuleKey } from '../../config/modules';
import { ModuleIcon } from '../icons/Icons';
import styles from './ModalWindow.module.css';

interface ModalWindowProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  module: ModuleKey;
  destructive?: boolean;
  width?: number;
  topOffset?: number;
  icon?: React.ReactNode;
  iconBg?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function ModalWindow({
  open,
  onClose,
  title,
  subtitle,
  module,
  destructive = false,
  width = 560,
  topOffset,
  icon,
  iconBg,
  footer,
  children,
}: ModalWindowProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    openerRef.current = document.activeElement as HTMLElement | null;

    const dialog = dialogRef.current;
    // Focus the first form field when opening a modal (instead of the Close button), and ONLY once on open!
    const firstField = dialog?.querySelector<HTMLElement>(
      'input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled])',
    );
    const focusables = dialog?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
    if (firstField) {
      firstField.focus();
    } else if (focusables && focusables.length > 0) {
      focusables[0].focus();
    } else {
      dialog?.focus();
    }

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && dialog) {
        const items = Array.from(
          dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      openerRef.current?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  const mod = MODULES[module];
  const tileBg = iconBg ?? (destructive ? 'var(--c-danger-bg)' : mod.tintVar);
  const iconColor = destructive ? 'var(--c-danger)' : mod.colorVar;

  return (
    /* Backdrop click intentionally does nothing per 02-components.md §12 */
    <div
      className={styles.backdrop}
      style={topOffset !== undefined ? { paddingTop: topOffset } : undefined}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={styles.window}
        style={{ width }}
      >
        <div className={styles.header}>
          <span
            className={styles.iconTile}
            style={{ background: tileBg }}
            aria-hidden="true"
          >
            {icon ?? <ModuleIcon module={module} size={20} color={iconColor} />}
          </span>
          <div className={styles.titleCol}>
            <h2 className={styles.title}>{title}</h2>
            {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
          </div>
          <button
            type="button"
            className={styles.closeBtn}
            aria-label="Close"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className={styles.body}>{children}</div>
        {footer && <div className={styles.footer}>{footer}</div>}
      </div>
    </div>
  );
}
