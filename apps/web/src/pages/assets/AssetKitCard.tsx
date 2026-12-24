import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiFetch, SessionExpiredError } from '../../lib/apiClient';
import { Button } from '../../components/primitives/Button';

interface KitPayload {
  parent: { id: string; assetCode: string; name: string; locationName: string; sanitizationStatus: string } | null;
  children: Array<{ id: string; assetCode: string; name: string; serialNumber: string | null; locationName: string; status: string; sanitizationStatus: string; nextCalibrationDue: string | null }>;
  candidates: Array<{ id: string; assetCode: string; name: string; locationName: string }>;
}

export function AssetKitCard({ assetId, canManage }: { assetId: string; canManage: boolean }) {
  const [kit, setKit] = useState<KitPayload | null>(null);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch(`/api/assets/${assetId}/kit`);
      if (!res.ok) return;
      const d = (await res.json()) as KitPayload;
      setKit(d);
      setPick((prev) => prev || d.candidates[0]?.id || '');
    } catch (e) {
      if (!(e instanceof SessionExpiredError)) setError((e as Error).message);
    }
  }, [assetId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function attach() {
    if (!pick) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/assets/${assetId}/kit/attach`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ childAssetId: pick }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Could not attach accessory.');
      }
      setPick('');
      await load();
    } catch (e) {
      if (!(e instanceof SessionExpiredError)) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function detach(childId: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/assets/${assetId}/kit/${childId}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Could not detach accessory.');
      await load();
    } catch (e) {
      if (!(e instanceof SessionExpiredError)) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!kit) return null;

  return (
    <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16 }}>
          Kit &amp; Linked Accessories ({kit.children.length})
        </h2>
        {canManage && kit.candidates.length > 0 && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <select
              value={pick}
              onChange={(e) => setPick(e.target.value)}
              style={{ height: 34, padding: '0 8px', border: '1px solid var(--c-border-input)', borderRadius: 8, fontSize: 12.5, background: 'var(--c-card)' }}
            >
              {kit.candidates.map((c) => (
                <option key={c.id} value={c.id}>{c.assetCode} - {c.name}</option>
              ))}
            </select>
            <Button variant="secondary" disabled={busy || !pick} onClick={() => void attach()}>
              + Attach
            </Button>
          </div>
        )}
      </div>

      {error && <div style={{ color: '#991B1B', fontSize: 12.5 }}>{error}</div>}

      {kit.parent && (
        <div style={{ padding: '8px 12px', borderRadius: 8, background: 'var(--c-subtle)', fontSize: 13 }}>
          Part of parent kit:{' '}
          <Link to={`/assets/${kit.parent.id}/compliance`} style={{ color: 'var(--c-primary)', fontWeight: 700, textDecoration: 'none' }}>
            {kit.parent.assetCode} - {kit.parent.name}
          </Link>
        </div>
      )}

      {kit.children.length === 0 ? (
        <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>
          No child accessories linked to this asset yet.
        </p>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ background: 'var(--c-subtle)', textAlign: 'left' }}>
                <th style={{ padding: '7px 10px' }}>Accessory</th>
                <th style={{ padding: '7px 10px' }}>Location</th>
                <th style={{ padding: '7px 10px' }}>Readiness</th>
                {canManage && <th style={{ padding: '7px 10px' }}>Action</th>}
              </tr>
            </thead>
            <tbody>
              {kit.children.map((ch) => (
                <tr key={ch.id} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                  <td style={{ padding: '8px 10px' }}>
                    <Link to={`/assets/${ch.id}/compliance`} style={{ color: 'var(--c-primary)', fontWeight: 700, textDecoration: 'none' }}>
                      {ch.assetCode}
                    </Link>
                    {' - '}{ch.name}
                  </td>
                  <td style={{ padding: '8px 10px' }}>{ch.locationName}</td>
                  <td style={{ padding: '8px 10px', textTransform: 'capitalize' }}>{ch.sanitizationStatus.replace('_', ' ')}</td>
                  {canManage && (
                    <td style={{ padding: '8px 10px' }}>
                      <button type="button" disabled={busy} onClick={() => void detach(ch.id)} style={{ fontSize: 11.5, border: '1px solid var(--c-border)', background: 'var(--c-card)', borderRadius: 6, padding: '3px 8px', cursor: 'pointer' }}>
                        Detach
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
