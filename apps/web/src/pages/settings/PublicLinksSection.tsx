import { inputStyle } from '../audits/auditsUi';
import { noteStyle } from '../devices/devicesUi';
import { api, type PublicLinksSettings, type SettingsAll } from './settingsApi';
import { Card, Check, Field, HistoryCard, SaveBar, useDraft, useReportDirty, useSave } from './settingsUi';

export function PublicLinksSection({ all, tick, onSaved, onDirty }: { all: SettingsAll; tick: number; onSaved: (text: string) => void; onDirty: (d: boolean) => void }) {
  const { draft, set, reset, dirty } = useDraft<PublicLinksSettings>(all.publicLinks, all.publicLinks.version);
  useReportDirty(dirty, onDirty);
  const save = useSave();
  const can = all.can.manage;
  const base = (draft.baseUrl || all.publicAddressDefault).replace(/\/+$/, '');
  const validAddress = draft.baseUrl === '' || /^https?:\/\/[^\s/]+(:\d+)?(\/\S*)?$/i.test(draft.baseUrl);
  const local = /^https?:\/\/(localhost|127\.|0\.0\.0\.0)/i.test(base);
  return (
    <>
      <Card title="Public links" help="The QR on every asset and location label holds a web link. Scanning it with any phone camera opens a read-only profile page, with no sign-in.">
        <Check checked={draft.enabled} disabled={!can} onChange={(v) => set({ enabled: v })} label="Labels hold a public web link"
          note={draft.enabled ? 'Anyone who scans a label can see the profile page of that asset or location.' : 'Off: the QR holds only the plain tag value (for example LOC:ROOM-1). Handhelds still read it, phone cameras show “no usable data”, and public pages stop opening.'} />
        <Field label="Public address" hint="The address people reach this system on. It becomes the start of every link." error={validAddress ? null : 'Enter an address such as https://assets.example.com'}>
          <input style={inputStyle} value={draft.baseUrl} placeholder={all.publicAddressDefault} disabled={!can} maxLength={200} onChange={(e) => set({ baseUrl: e.target.value })} aria-label="Public address" />
        </Field>
        <Field label="Note shown on public pages" hint="For example who to call about a found item. Leave empty for none.">
          <input style={inputStyle} value={draft.contactNote} disabled={!can} maxLength={300} onChange={(e) => set({ contactNote: e.target.value })} aria-label="Note shown on public pages" />
        </Field>
        <div style={{ ...noteStyle, background: '#F7F9FC', border: '1px solid #E3E8F0', borderRadius: 10, padding: 12 }}>
          <strong>Example link</strong>
          <div className="mono" data-testid="public-link-example" style={{ wordBreak: 'break-all', marginTop: 4 }}>{draft.enabled ? `${base}/q/${all.company.code}/AST/AST-000123` : 'Links are switched off.'}</div>
        </div>
        {draft.enabled && local && <p style={{ ...noteStyle, color: '#8A5A00' }}>This address points to this computer only. A phone cannot open it, even on the same Wi-Fi, until you use an address the phone can reach, such as this computer’s network address or your company domain. Labels printed now will keep the address they were printed with.</p>}
        <p style={noteStyle}>Public pages show only: name, code, category, make and model, status, place and, for locations, how many assets are inside. Cost, serial number, who holds it and notes are never shown.</p>
        <SaveBar dirty={dirty && validAddress} busy={save.busy} error={save.error} canManage={can} onSave={() => void save.run(() => api('/api/settings/public-links', 'PUT', draft), () => onSaved('Public links saved.'))} onDiscard={() => { reset(); save.clear(); }} />
      </Card>
      <HistoryCard sections={['public_links']} tick={tick} />
    </>
  );
}
