import { useEffect, useState } from 'react';
import { Button } from '../../components/primitives/Button';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { apiFetch, SessionExpiredError } from '../../lib/apiClient';

export interface DuplicateSourceAsset {
  id: string;
  assetCode: string;
  name: string;
  locationName?: string | null;
  categoryName?: string | null;
}

export interface DuplicateResult {
  count: number;
  created: Array<{ id: string; assetCode: string; name: string }>;
  sourceCode: string;
  sourceName: string;
}

interface AddCopiesModalProps {
  open: boolean;
  source: DuplicateSourceAsset | null;
  onClose: () => void;
  onSuccess: (result: DuplicateResult) => void;
}

/** Detect if an existing code has a numbered suffix like "MON-01" or "BCHAIR-05" -> suggest prefix "MON" / "BCHAIR". */
function suggestPrefix(assetCode: string): string {
  const m = assetCode.trim().match(/^([A-Za-z0-9_]+)-\d+$/);
  if (!m) return '';
  const prefix = m[1].toUpperCase();
  // Don't treat the system auto-number prefix (AST) as a custom prefix
  if (prefix === 'AST') return '';
  return prefix;
}

const QUICK_QTYS = [1, 2, 3, 5, 10];

export function AddCopiesModal({ open, source, onClose, onSuccess }: AddCopiesModalProps) {
  const [qtyInput, setQtyInput] = useState('1');
  const quantity = Math.max(1, Math.min(50, parseInt(qtyInput, 10) || 1));
  const [codeMode, setCodeMode] = useState<'auto' | 'prefix'>('auto');
  const [codePrefix, setCodePrefix] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !source) return;
    setQtyInput('1');
    setError(null);
    const suggested = suggestPrefix(source.assetCode);
    if (suggested) {
      setCodeMode('prefix');
      setCodePrefix(suggested);
    } else {
      setCodeMode('auto');
      setCodePrefix('');
    }
  }, [open, source]);

  async function handleSubmit() {
    if (!source || saving) return;
    const qty = Math.max(1, Math.min(50, Math.floor(Number(quantity) || 1)));
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/assets/${encodeURIComponent(source.id)}/duplicate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quantity: qty,
          codePrefix: codeMode === 'prefix' ? codePrefix.trim() : '',
        }),
      });
      const body = (await res.json().catch(() => ({}))) as DuplicateResult & { error?: string };
      if (!res.ok) {
        throw new Error(body.error || 'Could not add copies of this asset.');
      }
      onSuccess(body);
      onClose();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalWindow
      open={open && !!source}
      onClose={() => {
        if (!saving) onClose();
      }}
      title={source ? `Add more · ${source.name}` : 'Add more copies'}
      subtitle={
        source
          ? `Copies all details from ${source.assetCode}${source.locationName ? ` (${source.locationName})` : ''}. Each new unit gets its own asset code and starts as Not tagged.`
          : undefined
      }
      module="assets"
      width={480}
      footer={
        <>
          <Button variant="secondary" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={saving || quantity < 1 || quantity > 50 || (codeMode === 'prefix' && !codePrefix.trim())}
            onClick={() => void handleSubmit()}
          >
            {saving ? 'Adding…' : `Add ${quantity} ${quantity === 1 ? 'copy' : 'copies'}`}
          </Button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {error && (
          <div
            role="alert"
            style={{
              padding: '10px 12px',
              borderRadius: 'var(--r-md)',
              background: '#FDEEEE',
              border: '1px solid #F4C7C7',
              color: '#A61B1B',
              fontSize: 13,
              fontWeight: 500,
            }}
          >
            {error}
          </div>
        )}

        <div>
          <label
            htmlFor="add-copies-qty"
            style={{ display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--c-text)', marginBottom: 6 }}
          >
            How many more to add? (1–50)
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <input
              id="add-copies-qty"
              type="number"
              min={1}
              max={50}
              value={qtyInput}
              onChange={(e) => setQtyInput(e.target.value)}
              onBlur={() => setQtyInput(String(quantity))}
              style={{
                width: 84,
                height: 36,
                padding: '0 10px',
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-border-input)',
                background: 'var(--c-card)',
                color: 'var(--c-text)',
                fontSize: 14,
                fontWeight: 700,
              }}
            />
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {QUICK_QTYS.map((n) => {
                const active = quantity === n;
                return (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setQtyInput(String(n))}
                    style={{
                      height: 32,
                      padding: '0 11px',
                      borderRadius: 999,
                      border: active ? '1.5px solid var(--c-accent)' : '1px solid var(--c-border-input)',
                      background: active ? 'var(--c-accent-subtle, #EEF4FF)' : 'var(--c-card)',
                      color: active ? 'var(--c-accent)' : 'var(--c-text-muted)',
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    +{n}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--c-text)', marginBottom: 6 }}>
            Asset code numbering
          </div>
          <div style={{ display: 'flex', gap: 8, marginBottom: codeMode === 'prefix' ? 10 : 0 }}>
            <button
              type="button"
              onClick={() => setCodeMode('auto')}
              style={{
                flex: 1,
                height: 34,
                borderRadius: 'var(--r-md)',
                border: codeMode === 'auto' ? '1.5px solid var(--c-accent)' : '1px solid var(--c-border-input)',
                background: codeMode === 'auto' ? 'var(--c-accent-subtle, #EEF4FF)' : 'var(--c-card)',
                color: codeMode === 'auto' ? 'var(--c-accent)' : 'var(--c-text-muted)',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Auto-generate (AST-…)
            </button>
            <button
              type="button"
              onClick={() => setCodeMode('prefix')}
              style={{
                flex: 1,
                height: 34,
                borderRadius: 'var(--r-md)',
                border: codeMode === 'prefix' ? '1.5px solid var(--c-accent)' : '1px solid var(--c-border-input)',
                background: codeMode === 'prefix' ? 'var(--c-accent-subtle, #EEF4FF)' : 'var(--c-card)',
                color: codeMode === 'prefix' ? 'var(--c-accent)' : 'var(--c-text-muted)',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Continue prefix (e.g. MON-02)
            </button>
          </div>
          {codeMode === 'prefix' && (
            <input
              type="text"
              value={codePrefix}
              onChange={(e) => setCodePrefix(e.target.value.toUpperCase())}
              placeholder="e.g. MON or BCHAIR"
              style={{
                width: '100%',
                height: 36,
                padding: '0 10px',
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-border-input)',
                background: 'var(--c-card)',
                color: 'var(--c-text)',
                fontSize: 13,
                fontWeight: 600,
                fontFamily: 'monospace',
                boxSizing: 'border-box',
              }}
            />
          )}
        </div>
      </div>
    </ModalWindow>
  );
}
