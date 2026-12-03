import React, { useId } from 'react';
import { UiIcon } from '../icons/Icons';
import { FieldError } from '../feedback/ErrorBanner';
import styles from './Controls.module.css';

interface TextFieldProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label: string;
  requiredMark?: boolean;
  hint?: string;
  error?: string;
  labelRight?: React.ReactNode;
  mono?: boolean;
}

export function TextField({
  label,
  requiredMark,
  hint,
  error,
  labelRight,
  mono,
  id,
  className = '',
  ...rest
}: TextFieldProps) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  const errId = error ? `${fieldId}-err` : undefined;

  return (
    <div className={styles.field}>
      <div className={styles.labelRow}>
        <label htmlFor={fieldId} className={styles.label}>
          {label}
          {requiredMark && <span className={styles.required}>Required</span>}
        </label>
        {labelRight}
      </div>
      <input
        id={fieldId}
        aria-invalid={error ? true : undefined}
        aria-describedby={errId}
        className={[
          styles.input,
          error ? styles.inputError : '',
          mono ? 'mono' : '',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
        {...rest}
      />
      {hint && !error && <span className={styles.hint}>{hint}</span>}
      <FieldError id={errId} message={error} />
    </div>
  );
}

interface TextAreaProps
  extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label: string;
  requiredMark?: boolean;
  hint?: string;
  error?: string;
}

export function TextArea({
  label,
  requiredMark,
  hint,
  error,
  id,
  className = '',
  ...rest
}: TextAreaProps) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  const errId = error ? `${fieldId}-err` : undefined;

  return (
    <div className={styles.field}>
      <label htmlFor={fieldId} className={styles.label}>
        {label}
        {requiredMark && <span className={styles.required}>Required</span>}
      </label>
      <textarea
        id={fieldId}
        aria-invalid={error ? true : undefined}
        aria-describedby={errId}
        className={`${styles.textarea} ${error ? styles.inputError : ''} ${className}`}
        {...rest}
      />
      {hint && !error && <span className={styles.hint}>{hint}</span>}
      <FieldError id={errId} message={error} />
    </div>
  );
}

interface SearchInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  ariaLabel: string;
}

export function SearchInput({ ariaLabel, ...rest }: SearchInputProps) {
  return (
    <label className={styles.searchCard}>
      <UiIcon name="search" size={16} />
      <span className="sr-only">{ariaLabel}</span>
      <input type="search" className={styles.searchCardInput} {...rest} />
    </label>
  );
}
