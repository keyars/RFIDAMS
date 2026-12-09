import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { SessionExpiredError } from '../../lib/apiClient';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { SURFACE_LABEL, tagsJson, type TagsLookups, type TagTypeItem } from './tagsApi';
import { cardStyle, disabledStyle, h2Style, inputStyle, Notice, primaryBtn, secondaryBtn, smallBtn } from './tagsUi';

const SURFACES = ['on_metal', 'label', 'hard_tag', 'cable_tie', 'laundry', 'high_temp', 'other'] as const;

interface FormState {
  id: string | null;
  code: string;
  name: string;
  surface: (typeof SURFACES)[number];
  widthMm: string;
  heightMm: string;
  chip: string;
  epcBits: string;
  epcPrefixes: string;
  supportsLock: boolean;
  notes: string;
}

const EMPTY: FormState = {
  id: null,
  code: '',
  name: '',
  surface: 'label',
  widthMm: '50',
  heightMm: '20',
  chip: '',
  epcBits: '96',
  epcPrefixes: '',
  supportsLock: true,
  notes: '',
};

export function TagTypesView({ lookups, onChanged }: { lookups: TagsLookups | null; onChanged: () => void }) {
  const { hasPermission } = useAuth();
  const canManage = hasPermission('master.manage');
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  function openEdit(t: TagTypeItem) {
    setError(null);
    setForm({
      id: t.id,
      code: t.code,
      name: t.name,
      surface: (SURFACES as readonly string[]).includes(t.surface) ? (t.surface as FormState['surface']) : 'other',
      widthMm: String(t.widthMm),
      heightMm: String(t.heightMm),
      chip: t.chip ?? '',
      epcBits: String(t.epcBits),
      epcPrefixes: (t.epcPrefixes ?? []).join(', '),
      supportsLock: t.supportsLock,
      notes: t.notes ?? '',
    });
  }

  async function save() {
    if (!form || saving) return;
    setSaving(true);
    setError(null);
    const payload = {
      code: form.code.trim(),
      name: form.name.trim(),
      surface: form.surface,
      widthMm: Number(form.widthMm),
      heightMm: Number(form.heightMm),
      chip: form.chip.trim() || null,
      epcBits: Number(form.epcBits) || 96,
      supportsLock: form.supportsLock,
      notes: form.notes.trim() || null,
    };
    const prefixes = form.epcPrefixes
      .split(/[\s,]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    try {
      let targetId = form.id;
      if (form.id) {
        await tagsJson(`/api/masters/tag-types/${form.id}`, { method: 'PUT', body: payload });
      } else {
        const created = await tagsJson<{ id?: string; item?: { id?: string } }>('/api/masters/tag-types', { body: payload });
        targetId = created.id ?? created.item?.id ?? null;
      }
      if (targetId && lookups?.canManageTemplates) {
        await tagsJson(`/api/tags/tag-types/${targetId}/prefixes`, { method: 'PATCH', body: { epcPrefixes: prefixes } });
      }
      setNotice({
        tone: 'success',
        text: `${form.id ? 'Updated' : 'Added'} tag type ${payload.name}.${form.id ? '' : ' Create a ZPL template for it before printing.'}`,
      });
      setForm(null);
      onChanged();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(t: TagTypeItem) {
    try {
      await tagsJson(`/api/masters/tag-types/${t.id}/${t.isActive ? 'deactivate' : 'reactivate'}`, { body: {} });
      setNotice({ tone: 'success', text: `${t.isActive ? 'Deactivated' : 'Reactivated'} ${t.name}.` });
      onChanged();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setNotice({ tone: 'error', text: (err as Error).message });
    }
  }

  const types = lookups?.tagTypes ?? [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <p style={{ margin: 0, fontSize: 13, color: '#4A5A78' }}>
          Tag types are the physical RFID tags you buy. Each one uses its current ZPL template when printing. The same list appears in{' '}
          <Link to="/masters/tag-types" style={{ textDecoration: 'underline' }}>Masters › Tag types</Link>.
        </p>
        {canManage && (
          <button
            type="button"
            style={primaryBtn}
            onClick={() => {
              setError(null);
              setForm({ ...EMPTY });
            }}
          >
            + Add tag type
          </button>
        )}
      </div>
      {notice && (
        <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Notice>
      )}

      {!lookups ? (
        <CardSkeleton lines={4} />
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 14 }}>
          {types.map((t) => {
            const ratio = Math.max(0.12, Math.min(0.75, t.heightMm / Math.max(t.widthMm, 1)));
            const w = Math.min(180, Math.max(80, t.widthMm * 1.4));
            return (
              <article key={t.id} style={{ ...cardStyle, opacity: t.isActive ? 1 : 0.6 }} aria-label={`Tag type ${t.name}`}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <h3 style={{ ...h2Style, fontSize: 15 }}>{t.name}</h3>
                    <span style={{ fontSize: 12, color: '#6B7A95' }}>
                      {t.code}
                      {!t.isActive ? ' · inactive' : ''}
                    </span>
                  </div>
                  <div
                    aria-hidden="true"
                    style={{ width: w, height: Math.max(12, Math.round(w * ratio)), borderRadius: 4, border: '1.5px dashed #A78BFA', background: '#F7F3FF', flex: 'none' }}
                  />
                </div>
                <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 10px', fontSize: 13 }}>
                  <dt style={{ color: '#6B7A95' }}>Size</dt>
                  <dd style={{ margin: 0 }}>
                    {t.widthMm} × {t.heightMm} mm
                  </dd>
                  <dt style={{ color: '#6B7A95' }}>Surface</dt>
                  <dd style={{ margin: 0 }}>{SURFACE_LABEL[t.surface] ?? t.surface}</dd>
                  <dt style={{ color: '#6B7A95' }}>Chip</dt>
                  <dd style={{ margin: 0 }}>
                    {t.chip ?? '—'} · {t.epcBits}-bit EPC{t.supportsLock ? ' · lockable' : ''}
                  </dd>
                  <dt style={{ color: '#6B7A95' }}>Template</dt>
                  <dd style={{ margin: 0 }}>
                    {t.currentTemplate ? (
                      <Link to={`/tags/templates/${t.currentTemplate.id}`}>
                        v{t.currentTemplate.version} · {t.currentTemplate.encodesEpc ? 'encodes EPC' : 'barcode + QR'}
                        {t.currentTemplate.isExample ? ' · example' : ''}
                      </Link>
                    ) : lookups?.canManageTemplates ? (
                      <Link to={`/tags/templates?new=${t.id}`}>Create template →</Link>
                    ) : (
                      <span style={{ color: '#6B7A95' }}>No template</span>
                    )}
                  </dd>
                  <dt style={{ color: '#6B7A95' }}>Assets tagged</dt>
                  <dd style={{ margin: 0 }} className="tabular-nums">
                    {t.assetsTagged.toLocaleString('en-US')}
                  </dd>
                  <dt style={{ color: '#6B7A95' }}>Print batches</dt>
                  <dd style={{ margin: 0 }} className="tabular-nums">
                    {t.batchesTotal.toLocaleString('en-US')} ({t.batchesOpen.toLocaleString('en-US')} open)
                  </dd>
                  {t.defaultForCategories.length > 0 && (
                    <>
                      <dt style={{ color: '#6B7A95' }}>Default for</dt>
                      <dd style={{ margin: 0 }}>{t.defaultForCategories.join(', ')}</dd>
                    </>
                  )}
                </dl>
                {canManage && (
                  <div style={{ display: 'flex', gap: 8, marginTop: 'auto' }}>
                    <button type="button" style={smallBtn} onClick={() => openEdit(t)} aria-label={`Edit ${t.name}`}>
                      Edit
                    </button>
                    <button type="button" style={smallBtn} onClick={() => void toggleActive(t)} aria-label={`${t.isActive ? 'Deactivate' : 'Reactivate'} ${t.name}`}>
                      {t.isActive ? 'Deactivate' : 'Reactivate'}
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <ModalWindow
        open={form !== null}
        onClose={() => setForm(null)}
        module="tags"
        title={form?.id ? `Edit ${form.name}` : 'Add tag type'}
        footer={
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" style={secondaryBtn} onClick={() => setForm(null)}>
              Cancel
            </button>
            <button
              type="button"
              style={disabledStyle(primaryBtn, saving || !form?.code.trim() || !form?.name.trim())}
              disabled={saving || !form?.code.trim() || !form?.name.trim()}
              onClick={() => void save()}
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        }
      >
        {form && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
            {error && (
              <div style={{ gridColumn: '1 / -1' }}>
                <Notice tone="error">{error}</Notice>
              </div>
            )}
            {(
              [
                ['code', 'Code'],
                ['name', 'Name'],
                ['widthMm', 'Width (mm)'],
                ['heightMm', 'Height (mm)'],
                ['chip', 'Chip'],
                ['epcBits', 'EPC bits'],
              ] as const
            ).map(([k, label]) => (
              <label key={k} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
                {label}
                <input
                  value={form[k]}
                  inputMode={k === 'widthMm' || k === 'heightMm' || k === 'epcBits' ? 'decimal' : undefined}
                  onChange={(e) => setForm({ ...form, [k]: e.target.value })}
                  style={inputStyle}
                />
              </label>
            ))}
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
              Surface
              <select value={form.surface} onChange={(e) => setForm({ ...form, surface: e.target.value as FormState['surface'] })} style={inputStyle}>
                {SURFACES.map((s) => (
                  <option key={s} value={s}>
                    {SURFACE_LABEL[s]}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input type="checkbox" checked={form.supportsLock} onChange={(e) => setForm({ ...form, supportsLock: e.target.checked })} />
              Supports EPC lock
            </label>
            {lookups?.canManageTemplates && (
              <label style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
                EPC prefixes (optional, hex, comma-separated — leave empty to skip automatic tag-type checks on handhelds)
                <input
                  value={form.epcPrefixes}
                  placeholder="e.g. E280AA, E280AB"
                  onChange={(e) => setForm({ ...form, epcPrefixes: e.target.value })}
                  style={{ ...inputStyle, fontFamily: 'ui-monospace, Menlo, monospace' }}
                />
              </label>
            )}
            <label style={{ gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
              Notes
              <input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} style={inputStyle} />
            </label>
          </div>
        )}
      </ModalWindow>
    </div>
  );
}
