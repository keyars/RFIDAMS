import { MODULES, type ModuleKey } from '../../config/modules';

export interface StepItem {
  number: number;
  title: string;
  description: string;
}

interface StepListProps {
  steps: StepItem[];
  module: ModuleKey;
}

export function StepList({ steps, module }: StepListProps) {
  const mod = MODULES[module];
  return (
    <ol
      style={{
        margin: 0,
        padding: 0,
        listStyle: 'none',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      {steps.map((step) => (
        <li
          key={step.number}
          style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}
        >
          <span
            style={{
              width: 26,
              height: 26,
              borderRadius: '50%',
              background: mod.tintVar,
              color: mod.textVar,
              fontSize: 12,
              fontWeight: 700,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flex: 'none',
            }}
          >
            {step.number}
          </span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--c-text)' }}>
              {step.title}
            </span>
            <span style={{ fontSize: 13, color: 'var(--c-text-muted)' }}>
              {step.description}
            </span>
          </div>
        </li>
      ))}
    </ol>
  );
}
