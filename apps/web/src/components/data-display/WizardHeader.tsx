import { MODULES, type ModuleKey } from '../../config/modules';
import { UiIcon } from '../icons/Icons';

export interface WizardStep {
  number: number;
  title: string;
  subtitle?: string;
  state: 'done' | 'current' | 'upcoming';
}

interface WizardHeaderProps {
  steps: WizardStep[];
  module: ModuleKey;
}

export function WizardHeader({ steps, module }: WizardHeaderProps) {
  const mod = MODULES[module];
  return (
    <ol
      style={{
        margin: 0,
        padding: 0,
        listStyle: 'none',
        display: 'grid',
        gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))`,
        gap: 12,
      }}
    >
      {steps.map((step) => {
        const isDone = step.state === 'done';
        const isCurrent = step.state === 'current';
        return (
          <li
            key={step.number}
            aria-current={isCurrent ? 'step' : undefined}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '12px 14px',
              borderRadius: 'var(--r-lg)',
              background: isCurrent ? mod.tintVar : 'var(--c-card)',
              border: `1px solid ${isCurrent ? mod.colorVar : 'var(--c-border)'}`,
            }}
          >
            <span
              style={{
                width: 26,
                height: 26,
                borderRadius: '50%',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flex: 'none',
                fontSize: 12,
                fontWeight: 700,
                background: isDone
                  ? 'var(--c-success)'
                  : isCurrent
                    ? mod.colorVar
                    : 'var(--c-neutral-bg)',
                color:
                  isDone || isCurrent
                    ? 'var(--c-on-dark)'
                    : 'var(--c-text-muted)',
              }}
            >
              {isDone ? (
                <UiIcon name="check" size={14} color="#FFFFFF" />
              ) : (
                step.number
              )}
            </span>
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontSize: 13,
                  fontWeight: 700,
                  color: isCurrent ? mod.textVar : 'var(--c-text)',
                }}
              >
                {step.title}
              </div>
              {step.subtitle && (
                <div style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>
                  {step.subtitle}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
