import { useEffect, useState } from 'react';
import { apiFetch, SessionExpiredError } from '../../lib/apiClient';
import { useAuth } from '../../context/AuthContext';
import { DEFAULT_MODULES, getIndustryModules, type IndustryConfigShape, type IndustryModules } from '../../config/industryPresets';
import { Button } from '../../components/primitives/Button';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';

const MODULE_META: Array<{ key: keyof IndustryModules; label: string; desc: string }> = [
  { key: 'amc_coverage_contracts', label: 'Coverage Contracts (Warranty / AMC / CMC / Lease)', desc: 'Track vendor contracts, annual spend, SLAs and 90/60/30-day renewal alerts.' },
  { key: 'calibration_compliance', label: 'Calibration & Compliance Lockout', desc: 'Track certificates, due dates, overdue lockouts and History Card PDFs.' },
  { key: 'sanitization_readiness', label: 'Readiness / Sanitization Status', desc: 'Track operational readiness, cleaning, servicing, lockout or quarantine state.' },
  { key: 'usage_cost_per_use', label: 'Usage & Utilization Logs', desc: 'Log hours, cycles, scans or shifts with utilization history per asset.' },
  { key: 'employee_self_verify', label: 'Employee 1-Click Self-Verification', desc: 'Email verification links for employees to confirm assigned assets without hardware.' },
  { key: 'kits_and_accessories', label: 'Parent–Child Kits & Accessories', desc: 'Group probes, batteries, trays or chargers under a primary asset.' },
  { key: 'rfid_hardware', label: 'RFID Hardware & Handheld Scanning', desc: 'Enable Chainway C72 UHF RFID scanning workflows (OFF for manual/QR-only clients).' },
];

export function IndustryModulesSection({
  canManage,
  onSaved,
}: {
  canManage: boolean;
  onSaved: (msg: string) => void;
}) {
  const { refreshSession } = useAuth();
  const [industryType, setIndustryType] = useState('general');
  const [config, setConfig] = useState<IndustryConfigShape>({});
  const [modules, setModules] = useState<IndustryModules>(DEFAULT_MODULES);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    apiFetch('/api/settings/industry')
      .then(async (res) => {
        if (!res.ok) throw new Error('Could not load industry modules.');
        return (await res.json()) as { industryType: string; industryConfig: IndustryConfigShape };
      })
      .then((d) => {
        if (!alive) return;
        setIndustryType(d.industryType);
        setConfig(d.industryConfig ?? {});
        setModules(getIndustryModules(d.industryConfig));
      })
      .catch((e: Error) => {
        if (alive && !(e instanceof SessionExpiredError)) setError(e.message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, []);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch('/api/settings/industry', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modules }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Could not save module settings.');
      }
      await refreshSession();
      onSaved('Industry modules updated.');
    } catch (e) {
      if (!(e instanceof SessionExpiredError)) setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section style={{ background: '#FFFFFF', border: '1px solid #E3E8F0', borderRadius: 14, padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: '#0B1B3F' }}>Industry Preset &amp; Modules</h2>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: '#4A5A78' }}>
            Active preset: <strong>{config.industryLabel || industryType}</strong> — toggle modules for this organization without code changes.
          </p>
        </div>
        {canManage && (
          <Button variant="primary" disabled={loading || saving} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save modules'}
          </Button>
        )}
      </div>

      {error && <ErrorBanner message={error} />}

      {loading ? (
        <p style={{ margin: 0, fontSize: 13, color: '#6B7A95' }}>Loading modules…</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {MODULE_META.map((m) => (
            <label
              key={m.key}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 14,
                padding: '12px 14px',
                borderRadius: 10,
                border: '1px solid #E3E8F0',
                background: modules[m.key] ? '#F8FAFC' : '#FFFFFF',
                cursor: canManage ? 'pointer' : 'default',
              }}
            >
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 600, color: '#0B1B3F' }}>{m.label}</div>
                <div style={{ fontSize: 12, color: '#6B7A95', marginTop: 2 }}>{m.desc}</div>
              </div>
              <input
                type="checkbox"
                checked={modules[m.key]}
                disabled={!canManage}
                onChange={(e) => setModules((prev) => ({ ...prev, [m.key]: e.target.checked }))}
                style={{ width: 18, height: 18, accentColor: '#006A71', flexShrink: 0 }}
              />
            </label>
          ))}
        </div>
      )}
    </section>
  );
}
