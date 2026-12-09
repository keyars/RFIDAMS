import { useRef, useState } from 'react';
import { apiFetch } from '../../lib/apiClient';
import { inputStyle, Notice, secondaryBtn, dangerOutlineBtn } from '../audits/auditsUi';
import { noteStyle } from '../devices/devicesUi';
import { api, MONTHS, type CompanySettings, type SettingsAll } from './settingsApi';
import { Card, Field, grid, HistoryCard, SaveBar, useDraft, useReportDirty, useSave } from './settingsUi';

const zones = (): string[] => {
  const f = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  return f ? f('timeZone') : ['Asia/Dubai', 'UTC'];
};

export function CompanySection({ all, tick, onSaved, onDirty }: { all: SettingsAll; tick: number; onSaved: (text: string) => void; onDirty: (d: boolean) => void }) {
  const { draft, set, reset, dirty } = useDraft<CompanySettings>(all.company, all.company.version);
  useReportDirty(dirty, onDirty);
  const save = useSave();
  const [logoMsg, setLogoMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [logoStamp, setLogoStamp] = useState(Date.now());
  const file = useRef<HTMLInputElement>(null);
  const [tplMsg, setTplMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [tplBusy, setTplBusy] = useState(false);
  const tplFile = useRef<HTMLInputElement>(null);
  const can = all.can.manage;
  const colourOk = /^#[0-9A-Fa-f]{6}$/.test(draft.primaryColour);

  const submit = () =>
    void save.run(
      () => api('/api/settings/company', 'PUT', { ...draft, shortCode: draft.shortCode ?? '', address: draft.address ?? '', taxNumber: draft.taxNumber ?? '' }),
      () => onSaved('Company details saved.'),
    );

  const upload = async (f: File | undefined) => {
    if (!f) return;
    setLogoMsg(null);
    const body = new FormData();
    body.append('file', f);
    const res = await apiFetch('/api/settings/logo', { method: 'POST', body });
    if (!res.ok) return setLogoMsg({ tone: 'error', text: ((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Upload failed.' });
    setLogoStamp(Date.now());
    setLogoMsg({ tone: 'success', text: 'Logo updated.' });
    onSaved('Logo updated.');
  };
  const removeLogo = () => api('/api/settings/logo', 'DELETE').then(() => { setLogoStamp(Date.now()); setLogoMsg({ tone: 'success', text: 'Logo removed.' }); onSaved('Logo removed.'); }).catch((e: Error) => setLogoMsg({ tone: 'error', text: e.message }));

  const uploadPdfTemplate = async (f: File | undefined) => {
    if (!f) return;
    setTplMsg(null);
    setTplBusy(true);
    try {
      const body = new FormData();
      body.append('file', f);
      const res = await apiFetch('/api/settings/pdf-template', { method: 'POST', body });
      if (!res.ok) {
        setTplMsg({ tone: 'error', text: ((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'Upload failed.' });
        return;
      }
      setTplMsg({ tone: 'success', text: 'Company PDF template updated. All Audit & Report PDF exports will use this header & footer.' });
      onSaved('Company PDF template updated.');
    } finally {
      setTplBusy(false);
    }
  };
  const removePdfTemplate = () =>
    api('/api/settings/pdf-template', 'DELETE')
      .then(() => {
        setTplMsg({ tone: 'success', text: 'Company PDF template removed.' });
        onSaved('Company PDF template removed.');
      })
      .catch((e: Error) => setTplMsg({ tone: 'error', text: e.message }));

  const fetchPdfTemplateBlob = async (): Promise<Blob | null> => {
    setTplMsg(null);
    const res = await apiFetch('/api/company/pdf-template');
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      setTplMsg({ tone: 'error', text: body.error ?? 'Could not load the existing PDF template.' });
      return null;
    }
    return res.blob();
  };

  const viewPdfTemplate = async () => {
    setTplBusy(true);
    try {
      const blob = await fetchPdfTemplateBlob();
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } finally {
      setTplBusy(false);
    }
  };

  const downloadPdfTemplate = async () => {
    setTplBusy(true);
    try {
      const blob = await fetchPdfTemplateBlob();
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = all.company.pdfTemplateName || 'company-pdf-template.pdf';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } finally {
      setTplBusy(false);
    }
  };

  return (
    <>
      <Card title="Company" help="Used in documents, reports and asset numbers.">
        <div style={grid}>
          <Field label="Company name"><input style={inputStyle} value={draft.name} disabled={!can} onChange={(e) => set({ name: e.target.value })} /></Field>
          <Field label="Short code" hint="2 to 8 letters or numbers. Used in numbers like {company}-…"><input style={inputStyle} value={draft.shortCode ?? ''} disabled={!can} onChange={(e) => set({ shortCode: e.target.value.toUpperCase() })} /></Field>
          <Field label="Tax number"><input style={inputStyle} value={draft.taxNumber ?? ''} disabled={!can} onChange={(e) => set({ taxNumber: e.target.value })} /></Field>
          <Field label="Address"><input style={inputStyle} value={draft.address ?? ''} disabled={!can} onChange={(e) => set({ address: e.target.value })} /></Field>
          <Field label="Currency" hint={all.currencyLocked ? 'Locked because assets already have values.' : 'Three-letter code, for example AED.'}>
            <input style={inputStyle} value={draft.currency} maxLength={3} disabled={!can || all.currencyLocked} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} />
          </Field>
          <Field label="Financial year starts">
            <select style={inputStyle} value={draft.fiscalYearStartMonth} disabled={!can} onChange={(e) => set({ fiscalYearStartMonth: Number(e.target.value) })}>
              {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
            </select>
          </Field>
          <Field label="Time zone">
            <select style={inputStyle} value={draft.timeZone} disabled={!can} onChange={(e) => set({ timeZone: e.target.value })}>
              {[...new Set([draft.timeZone, ...zones()])].map((z) => <option key={z} value={z}>{z}</option>)}
            </select>
          </Field>
          <Field label="Date format">
            <select style={inputStyle} value={draft.dateFormat} disabled={!can} onChange={(e) => set({ dateFormat: e.target.value })}>
              {all.dateFormats.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </Field>
          <Field label="Language" hint="English only for now."><input style={inputStyle} value="English" disabled readOnly /></Field>
        </div>
        <Field label="Brand colour" hint="Used for buttons and links on the sign-in page and in PDF reports." error={colourOk ? null : 'Use a colour such as #1F5EFF.'}>
          <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input type="color" aria-label="Pick a colour" value={colourOk ? draft.primaryColour : '#1F5EFF'} disabled={!can} onChange={(e) => set({ primaryColour: e.target.value.toUpperCase() })} style={{ width: 44, height: 38, border: '1px solid #D5DCE8', borderRadius: 10, padding: 2 }} />
            <input style={{ ...inputStyle, width: 120 }} value={draft.primaryColour} disabled={!can} onChange={(e) => set({ primaryColour: e.target.value })} />
          </span>
        </Field>
        <SaveBar dirty={dirty && colourOk} busy={save.busy} error={save.error} canManage={can} onSave={submit} onDiscard={() => { reset(); save.clear(); }} />
      </Card>

      <Card title="Logo" help="Shown in the menu and on the sign-in page. PNG or JPEG, up to 1 MB.">
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'center' }}>
          <div style={{ width: 160, height: 72, border: '1px dashed #D5DCE8', borderRadius: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', background: '#F7F9FC' }}>
            {all.company.hasLogo ? <img alt={`${all.company.name} logo`} src={`/api/company/logo?v=${logoStamp}`} style={{ maxWidth: '100%', maxHeight: '100%' }} /> : <span style={{ fontSize: 12, color: '#6B7A95' }}>No logo yet</span>}
          </div>
          {can && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input ref={file} type="file" accept="image/png,image/jpeg" hidden onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
              <button type="button" style={secondaryBtn} onClick={() => file.current?.click()}>{all.company.hasLogo ? 'Replace logo' : 'Upload logo'}</button>
              {all.company.hasLogo && <button type="button" style={dangerOutlineBtn} onClick={() => void removeLogo()}>Remove</button>}
            </div>
          )}
        </div>
        {logoMsg && <Notice tone={logoMsg.tone} onDismiss={() => setLogoMsg(null)}>{logoMsg.text}</Notice>}
        <p style={noteStyle}>SVG pictures are not accepted because they can carry scripts.</p>
      </Card>

      <Card
        title="Report PDF Template (Header & Footer)"
        help="Upload a 1-page company letterhead PDF containing your header and footer (A4, up to 5 MB). Every Audit and Report PDF export will automatically render on top of this template."
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div
              style={{
                width: 44,
                height: 44,
                borderRadius: 10,
                background: all.company.hasPdfTemplate ? '#DCFCE7' : '#F1F5F9',
                color: all.company.hasPdfTemplate ? '#14532D' : '#64748B',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 800,
                fontSize: 12,
              }}
            >
              PDF
            </div>
            <div>
              <div style={{ fontSize: 14, fontWeight: 700, color: '#0F172A' }}>
                {all.company.hasPdfTemplate ? all.company.pdfTemplateName || 'Company PDF Template' : 'No PDF template uploaded'}
              </div>
              <div style={{ fontSize: 12, color: '#64748B' }}>
                {all.company.hasPdfTemplate
                  ? 'Active on all Audit & Report PDF exports'
                  : 'Using built-in executive header & footer until a PDF template is uploaded'}
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {all.company.hasPdfTemplate && (
              <>
                <button
                  type="button"
                  style={secondaryBtn}
                  disabled={tplBusy}
                  onClick={() => void viewPdfTemplate()}
                >
                  View PDF
                </button>
                <button
                  type="button"
                  style={secondaryBtn}
                  disabled={tplBusy}
                  onClick={() => void downloadPdfTemplate()}
                >
                  Download template
                </button>
              </>
            )}
            {can && (
              <>
                <input
                  ref={tplFile}
                  type="file"
                  accept="application/pdf"
                  hidden
                  onChange={(e) => {
                    void uploadPdfTemplate(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <button type="button" style={secondaryBtn} disabled={tplBusy} onClick={() => tplFile.current?.click()}>
                  {tplBusy ? 'Uploading…' : all.company.hasPdfTemplate ? 'Replace PDF template' : 'Upload PDF template'}
                </button>
                {all.company.hasPdfTemplate && (
                  <button type="button" style={dangerOutlineBtn} disabled={tplBusy} onClick={() => void removePdfTemplate()}>
                    Remove
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        {tplMsg && <Notice tone={tplMsg.tone} onDismiss={() => setTplMsg(null)}>{tplMsg.text}</Notice>}
        <p style={noteStyle}>Tip: Keep the middle content area of your template blank (top ~85pt for header, bottom ~55pt for footer) so report tables and charts sit cleanly between them.</p>
      </Card>
      <HistoryCard sections={['company']} tick={tick} />
    </>
  );
}
