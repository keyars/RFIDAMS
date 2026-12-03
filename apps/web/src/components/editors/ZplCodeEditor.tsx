import React from 'react';

interface ZplCodeEditorProps {
  value: string;
  onChange?: (next: string) => void;
  readOnly?: boolean;
  ariaLabel?: string;
}

function renderHighlightedLine(line: string): React.ReactNode {
  const parts = line.split(/(\{\{[^}]+\}\})/g);
  return parts.map((part, idx) =>
    part.startsWith('{{') && part.endsWith('}}') ? (
      <span key={idx} style={{ color: '#FBBF24', fontWeight: 600 }}>
        {part}
      </span>
    ) : (
      <span key={idx}>{part}</span>
    ),
  );
}

export function ZplCodeEditor({
  value,
  onChange,
  readOnly = false,
  ariaLabel = 'ZPL template source',
}: ZplCodeEditorProps) {
  const lines = value.split('\n');

  return (
    <div
      style={{
        background: 'var(--c-navy)',
        color: 'var(--c-on-dark)',
        borderRadius: 'var(--r-lg)',
        padding: '14px 16px',
        fontFamily: 'var(--font-mono)',
        fontSize: 13,
        lineHeight: 1.6,
        overflowX: 'auto',
      }}
    >
      {readOnly || !onChange ? (
        <pre style={{ margin: 0 }}>
          {lines.map((line, i) => (
            <div key={i} style={{ display: 'flex', gap: 14 }}>
              <span
                className="tabular-nums"
                style={{
                  width: 24,
                  textAlign: 'right',
                  color: 'var(--c-sidebar-label)',
                  userSelect: 'none',
                  flex: 'none',
                }}
              >
                {i + 1}
              </span>
              <code>{renderHighlightedLine(line)}</code>
            </div>
          ))}
        </pre>
      ) : (
        <div style={{ display: 'flex', gap: 14 }}>
          <div
            aria-hidden="true"
            className="tabular-nums"
            style={{
              width: 24,
              textAlign: 'right',
              color: 'var(--c-sidebar-label)',
              userSelect: 'none',
              flex: 'none',
            }}
          >
            {lines.map((_, i) => (
              <div key={i}>{i + 1}</div>
            ))}
          </div>
          <textarea
            aria-label={ariaLabel}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            rows={Math.max(10, lines.length + 1)}
            spellCheck={false}
            style={{
              flex: 1,
              background: 'transparent',
              color: 'var(--c-on-dark)',
              border: 0,
              outline: 0,
              resize: 'vertical',
              fontFamily: 'var(--font-mono)',
              fontSize: 13,
              lineHeight: 1.6,
              padding: 0,
            }}
          />
        </div>
      )}
    </div>
  );
}
