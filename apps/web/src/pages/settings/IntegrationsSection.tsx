import { useState } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { dangerOutlineBtn, disabledStyle, inputStyle, Notice, primaryBtn, secondaryBtn, smallBtn, thStyle, tdStyle } from '../audits/auditsUi';
import { noteStyle, Pill } from '../devices/devicesUi';
import { TableCard, useLoad, useSubmit } from '../operations/opsUi';
import { SecretWindow } from '../users/SecretWindow';
import { ago, api, when, type ApiKeysData, type DeliveryRow, type IntegrationCard, type WebhookRow, type WebhooksData } from './settingsApi';
import { Card, Check, Field, HistoryCard, Loading } from './settingsUi';

const CARD_TEXT: Record<string, { name: string; text: string; providers: string[] }> = {
  erp: { name: 'ERP (finance)', text: 'Send asset values to your finance system and bring purchases in.', providers: ['SAP', 'Oracle', 'Microsoft Dynamics', 'Odoo', 'Other'] },
  sso: { name: 'Single sign-on', text: 'Let staff sign in with their work account.', providers: ['Microsoft Entra ID', 'Google Workspace', 'Okta', 'Other'] },
  email: { name: 'Email delivery', text: 'Send reports and alerts from your own mail server.', providers: ['SMTP', 'Microsoft 365', 'Google Workspace', 'Other'] },
};

function CardEditor({ card, onClose, onDone }: { card: IntegrationCard; onClose: () => void; onDone: (t: string) => void }) {
  const t = CARD_TEXT[card.kind];
  const [provider, setProvider] = useState(card.provider ?? '');
  const [host, setHost] = useState(String(card.config.host ?? ''));
  const [enabled, setEnabled] = useState(card.isEnabled);
  const [result, setResult] = useState<string | null>(card.message);
  const send = useSubmit();
  const body = () => ({ provider: provider || null, config: host ? { host } : {}, isEnabled: enabled });
  return (
    <ModalWindow open onClose={onClose} module="settings" title={t.name} subtitle="Only the settings are stored here. Passwords and keys belong in the server settings."
      footer={<>
        <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
        <button type="button" style={secondaryBtn} onClick={() => void send.run(async () => { await api(`/api/integrations/${card.kind}`, 'PUT', body()); const r = await api<{ message: string }>(`/api/integrations/${card.kind}/test`, 'POST', {}); setResult(r.message); send.reset(); })}>Save and test</button>
        <button type="button" style={disabledStyle(primaryBtn, send.busy)} disabled={send.busy} onClick={() => void send.run(async () => { await api(`/api/integrations/${card.kind}`, 'PUT', body()); onDone(`${t.name} saved.`); })}>Save</button>
      </>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Field label="Provider"><select style={inputStyle} value={provider} onChange={(e) => setProvider(e.target.value)}><option value="">Choose…</option>{t.providers.map((p) => <option key={p}>{p}</option>)}</select></Field>
        <Field label="Server address"><input style={inputStyle} value={host} onChange={(e) => setHost(e.target.value)} placeholder="erp.example.com" /></Field>
        <Check checked={enabled} onChange={setEnabled} label="Turn on when the connector is available" />
        {result && <Notice tone="warning">{result}</Notice>}
        {send.error && <div role="alert" style={{ color: '#B42318', fontSize: 13 }}>{send.error}</div>}
      </div>
    </ModalWindow>
  );
}

function KeyWindow({ scopes, onClose, onDone }: { scopes: ApiKeysData['scopes']; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [days, setDays] = useState('90');
  const [ips, setIps] = useState('');
  const [made, setMade] = useState<string | null>(null);
  const send = useSubmit();
  if (made) return <SecretWindow title="API key created" intro="Copy the key now and keep it safe." rows={[{ label: 'API key', value: made }]} warning="This key is shown once. Only a fingerprint is stored, so it cannot be shown again. If it is lost, revoke it and make a new one." onClose={onDone} />;
  const ok = name.trim().length >= 3 && picked.length > 0;
  return (
    <ModalWindow open onClose={onClose} module="settings" title="Create API key" subtitle="For your own systems to call the API"
      footer={<><button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button><button type="button" style={disabledStyle(primaryBtn, !ok || send.busy)} disabled={!ok || send.busy} onClick={() => void send.run(async () => {
        const r = await api<{ key: string }>('/api/api-keys', 'POST', { name: name.trim(), scopes: picked, expiresInDays: days === 'never' ? null : Number(days), allowedIps: ips.split(/[\s,]+/).filter(Boolean) });
        setMade(r.key); send.reset();
      })}>{send.busy ? 'Creating…' : 'Create key'}</button></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Field label="Name" hint="For example: Power BI reporting"><input style={inputStyle} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <legend style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>What the key may do</legend>
          {scopes.map((s) => <Check key={s.key} checked={picked.includes(s.key)} onChange={(v) => setPicked(v ? [...picked, s.key] : picked.filter((x) => x !== s.key))} label={s.label} />)}
        </fieldset>
        <Field label="Expires after">
          <select style={inputStyle} value={days} onChange={(e) => setDays(e.target.value)}>{[['30', '30 days'], ['90', '90 days'], ['365', '1 year'], ['never', 'Never']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </Field>
        <Field label="Only from these addresses (optional)" hint="Separate with spaces or commas. Leave empty to allow any address."><input style={inputStyle} value={ips} onChange={(e) => setIps(e.target.value)} /></Field>
        <p style={noteStyle}>The key can only do what you can do. If your own access shrinks, so does the key’s.</p>
        {send.error && <div role="alert" style={{ color: '#B42318', fontSize: 13 }}>{send.error}</div>}
      </div>
    </ModalWindow>
  );
}

function HookWindow({ events, onClose, onDone }: { events: WebhooksData['events']; onClose: () => void; onDone: () => void }) {
  const [url, setUrl] = useState('https://');
  const [picked, setPicked] = useState<string[]>([]);
  const [secret, setSecret] = useState<string | null>(null);
  const send = useSubmit();
  if (secret) return <SecretWindow title="Webhook added" intro="Use this secret to check that messages really come from RFIDAMS." rows={[{ label: 'Signing secret', value: secret }]} warning="Shown once. Each message carries X-Signature: sha256=HMAC(secret, timestamp + '.' + body) and X-Webhook-Timestamp, so your system can verify it." onClose={onDone} />;
  const ok = url.startsWith('https://') && url.length > 12 && picked.length > 0;
  return (
    <ModalWindow open onClose={onClose} module="settings" title="Add webhook" subtitle="Tell your systems when something changes"
      footer={<><button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button><button type="button" style={disabledStyle(primaryBtn, !ok || send.busy)} disabled={!ok || send.busy} onClick={() => void send.run(async () => { const r = await api<{ secret: string }>('/api/webhooks', 'POST', { url: url.trim(), events: picked }); setSecret(r.secret); send.reset(); })}>{send.busy ? 'Adding…' : 'Add webhook'}</button></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Field label="Address" hint="Public HTTPS only. Private and internal addresses are blocked."><input style={inputStyle} value={url} onChange={(e) => setUrl(e.target.value)} /></Field>
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <legend style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Send me</legend>
          {events.map((e) => <Check key={e.key} checked={picked.includes(e.key)} onChange={(v) => setPicked(v ? [...picked, e.key] : picked.filter((x) => x !== e.key))} label={e.label} note={e.key} />)}
        </fieldset>
        {send.error && <div role="alert" style={{ color: '#B42318', fontSize: 13 }}>{send.error}</div>}
      </div>
    </ModalWindow>
  );
}

function Deliveries({ hook, onClose }: { hook: WebhookRow; onClose: () => void }) {
  const { data, error } = useLoad(() => api<{ deliveries: DeliveryRow[] }>(`/api/webhooks/${hook.id}/deliveries`), `deliveries:${hook.id}`, 0);
  return (
    <ModalWindow open onClose={onClose} module="settings" title="Recent deliveries" subtitle={hook.url} width={640} footer={<button type="button" style={primaryBtn} onClick={onClose}>Close</button>}>
      {!data ? <Loading error={error} retry={() => undefined} /> : data.deliveries.length === 0 ? <p style={noteStyle}>Nothing sent yet.</p> : (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead><tr><th scope="col" style={thStyle}>When</th><th scope="col" style={thStyle}>Event</th><th scope="col" style={thStyle}>Result</th><th scope="col" style={thStyle}>Tries</th></tr></thead>
          <tbody>{data.deliveries.map((d) => <tr key={d.id}><td style={tdStyle}>{ago(d.at)}</td><td style={tdStyle}>{d.event}</td><td style={tdStyle}>{d.status === 'delivered' ? `Delivered (${d.code})` : d.status === 'failed' ? `Failed${d.code ? ` (${d.code})` : ''}${d.retryAt ? ` · retry ${when(d.retryAt)}` : ''}` : d.status === 'given_up' ? 'Gave up' : 'Waiting'}</td><td style={tdStyle}>{d.tries}</td></tr>)}</tbody>
        </table>
      )}
    </ModalWindow>
  );
}

export function IntegrationsSection({ canManage, tick, onSaved }: { canManage: boolean; tick: number; onSaved: (t: string) => void }) {
  const [local, setLocal] = useState(0);
  const t = tick + local;
  const cards = useLoad(() => api<{ cards: IntegrationCard[] }>('/api/integrations'), 'cards', t);
  const keys = useLoad(() => api<ApiKeysData>('/api/api-keys'), 'keys', t);
  const hooks = useLoad(() => api<WebhooksData>('/api/webhooks'), 'hooks', t);
  const [modal, setModal] = useState<null | { kind: 'card'; card: IntegrationCard } | { kind: 'key' } | { kind: 'hook' } | { kind: 'deliveries'; hook: WebhookRow }>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const done = (text: string) => { setModal(null); setLocal((n) => n + 1); onSaved(text); };
  const act = (fn: () => Promise<unknown>, text: string) => fn().then(() => { setLocal((n) => n + 1); setMsg({ tone: 'success', text }); }).catch((e: Error) => setMsg({ tone: 'error', text: e.message }));

  if (!cards.data || !keys.data || !hooks.data) return <Loading error={cards.error ?? keys.error ?? hooks.error} retry={() => { void cards.reload(); void keys.reload(); void hooks.reload(); }} />;
  return (
    <>
      {msg && <Notice tone={msg.tone} onDismiss={() => setMsg(null)}>{msg.text}</Notice>}
      <Card title="Connections" help="Settings are stored. The connectors themselves are not built yet, so nothing is sent to these systems.">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
          {cards.data.cards.map((c) => (
            <div key={c.kind} style={{ border: '1px solid #EEF1F6', borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><strong style={{ fontSize: 14 }}>{CARD_TEXT[c.kind].name}</strong><Pill tone="grey">{c.provider ? 'Saved' : 'Not set up'}</Pill></div>
              <span style={{ fontSize: 12, color: '#4A5A78' }}>{CARD_TEXT[c.kind].text}</span>
              {c.provider && <span style={{ fontSize: 12 }}>Provider: {c.provider}</span>}
              {canManage && <button type="button" style={{ ...smallBtn, alignSelf: 'flex-start' }} onClick={() => setModal({ kind: 'card', card: c })}>{c.provider ? 'Change' : 'Set up'}</button>}
            </div>
          ))}
        </div>
      </Card>

      <Card title="API keys" help="For your own systems to read data or add assets." actions={canManage && <button type="button" style={primaryBtn} onClick={() => setModal({ kind: 'key' })}>+ Create key</button>}>
        {keys.data.keys.length === 0 ? <p style={noteStyle}>No keys yet.</p> : (
          <TableCard label="API key list" minWidth={760}>
            <thead><tr><th scope="col" style={thStyle}>Name</th><th scope="col" style={thStyle}>Key</th><th scope="col" style={thStyle}>Can</th><th scope="col" style={thStyle}>Last used</th><th scope="col" style={thStyle}>Expires</th><th scope="col" style={thStyle}><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{keys.data.keys.map((k) => (
              <tr key={k.id}>
                <td style={tdStyle}>{k.name}<span style={{ display: 'block', fontSize: 12, color: '#6B7A95' }}>by {k.by ?? '—'}</span></td>
                <td style={{ ...tdStyle, fontFamily: 'ui-monospace, Menlo, monospace' }}>{k.prefix}…</td>
                <td style={tdStyle}>{k.scopes.map((s) => keys.data!.scopes.find((x) => x.key === s)?.label ?? s).join(', ')}</td>
                <td style={tdStyle}>{k.lastUsedAt ? ago(k.lastUsedAt) : 'Never'}</td>
                <td style={tdStyle}>{k.state === 'revoked' ? <Pill tone="red">Revoked</Pill> : k.state === 'expired' ? <Pill tone="red">Expired</Pill> : k.expiresAt ? when(k.expiresAt) : 'Never'}</td>
                <td style={tdStyle}>{canManage && k.state === 'active' && <button type="button" style={dangerOutlineBtn} onClick={() => { if (window.confirm(`Revoke “${k.name}”? Anything using it stops working at once.`)) void act(() => api(`/api/api-keys/${k.id}/revoke`, 'POST', {}), 'Key revoked.'); }}>Revoke</button>}</td>
              </tr>
            ))}</tbody>
          </TableCard>
        )}
        <p style={noteStyle}>Keys can read assets, locations and reports, or create assets. Calls are limited to 120 a minute per key. Use <code>Authorization: Bearer rak_…</code> on <code>/api/v1/…</code>.</p>
      </Card>

      <Card title="Webhooks" help="Messages sent to your systems when something happens. Signed, retried, and paused if they fail for a day." actions={canManage && <button type="button" style={primaryBtn} onClick={() => setModal({ kind: 'hook' })}>+ Add webhook</button>}>
        {hooks.data.webhooks.length === 0 ? <p style={noteStyle}>No webhooks yet.</p> : (
          <TableCard label="Webhook list" minWidth={760}>
            <thead><tr><th scope="col" style={thStyle}>Address</th><th scope="col" style={thStyle}>Events</th><th scope="col" style={thStyle}>Last result</th><th scope="col" style={thStyle}>Delivered (7 days)</th><th scope="col" style={thStyle}><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{hooks.data.webhooks.map((w) => (
              <tr key={w.id}>
                <td style={{ ...tdStyle, wordBreak: 'break-all' }}>{w.url}</td>
                <td style={tdStyle}>{w.events.join(', ')}</td>
                <td style={tdStyle}>{w.paused ? <Pill tone="red">Paused</Pill> : w.lastStatus ? `${w.lastStatus === 'delivered' ? 'Delivered' : 'Failing'} · ${ago(w.lastDeliveryAt)}` : 'Nothing sent yet'}</td>
                <td style={tdStyle}>{w.delivered7d}</td>
                <td style={{ ...tdStyle, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <button type="button" style={smallBtn} onClick={() => setModal({ kind: 'deliveries', hook: w })}>Deliveries</button>
                  {canManage && <button type="button" style={smallBtn} onClick={() => void api<{ ok: boolean; code: number | null; message?: string }>(`/api/webhooks/${w.id}/test`, 'POST', {}).then((r) => setMsg({ tone: r.ok ? 'success' : 'error', text: r.ok ? `Test delivered (${r.code}).` : `Test failed: ${r.message ?? 'no answer'}` })).catch((e: Error) => setMsg({ tone: 'error', text: e.message }))}>Send test</button>}
                  {canManage && w.paused && <button type="button" style={smallBtn} onClick={() => void act(() => api(`/api/webhooks/${w.id}/resume`, 'POST', {}), 'Webhook resumed.')}>Resume</button>}
                  {canManage && <button type="button" style={dangerOutlineBtn} onClick={() => { if (window.confirm('Remove this webhook?')) void act(() => api(`/api/webhooks/${w.id}`, 'DELETE'), 'Webhook removed.'); }}>Remove</button>}
                </td>
              </tr>
            ))}</tbody>
          </TableCard>
        )}
      </Card>
      <HistoryCard sections={['integrations']} tick={t} />
      {modal?.kind === 'card' && <CardEditor card={modal.card} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === 'key' && <KeyWindow scopes={keys.data.scopes} onClose={() => setModal(null)} onDone={() => done('API key created.')} />}
      {modal?.kind === 'hook' && <HookWindow events={hooks.data.events} onClose={() => setModal(null)} onDone={() => done('Webhook added.')} />}
      {modal?.kind === 'deliveries' && <Deliveries hook={modal.hook} onClose={() => setModal(null)} />}
    </>
  );
}
