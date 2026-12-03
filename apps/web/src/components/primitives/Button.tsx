import React from 'react';
import { Link } from 'react-router-dom';
import { MODULES, type ModuleKey } from '../../config/modules';
import styles from './Button.module.css';

export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'destructive'
  | 'destructive-outline'
  | 'approve'
  | 'module';

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'md' | 'sm' | 'footer';
  module?: ModuleKey;
  fullWidth?: boolean;
  loading?: boolean;
  loadingLabel?: string;
  to?: string;
}

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: styles.primary,
  secondary: styles.secondary,
  destructive: styles.destructive,
  'destructive-outline': styles.destructiveOutline,
  approve: styles.approve,
  module: styles.module,
};

export function Button({
  variant = 'secondary',
  size = 'md',
  module,
  fullWidth,
  loading,
  loadingLabel = 'Saving…',
  to,
  className = '',
  style,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  const classes = [
    styles.btn,
    VARIANT_CLASS[variant],
    size === 'sm' ? styles.sm : '',
    size === 'footer' ? styles.footer : '',
    fullWidth ? styles.fullWidth : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  const mergedStyle =
    variant === 'module' && module
      ? ({
          ...style,
          '--btn-module-bg': MODULES[module].colorVar,
        } as React.CSSProperties)
      : style;

  if (to) {
    return (
      <Link to={to} className={classes} style={mergedStyle}>
        {children}
      </Link>
    );
  }

  return (
    <button
      type={type}
      className={classes}
      style={mergedStyle}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? loadingLabel : children}
    </button>
  );
}

export interface LinkButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  danger?: boolean;
  to?: string;
}

export function LinkButton({
  danger,
  to,
  className = '',
  children,
  type = 'button',
  ...rest
}: LinkButtonProps) {
  const classes = [styles.link, danger ? styles.linkDanger : '', className]
    .filter(Boolean)
    .join(' ');

  if (to) {
    return (
      <Link to={to} className={classes}>
        {children}
      </Link>
    );
  }

  return (
    <button type={type} className={classes} {...rest}>
      {children}
    </button>
  );
}

export interface IconButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  'aria-label': string;
  size?: 'md' | 'sm';
}

export function IconButton({
  size = 'md',
  className = '',
  type = 'button',
  children,
  ...rest
}: IconButtonProps) {
  const classes = [
    styles.iconBtn,
    size === 'sm' ? styles.iconBtnSm : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button type={type} className={classes} {...rest}>
      {children}
    </button>
  );
}
