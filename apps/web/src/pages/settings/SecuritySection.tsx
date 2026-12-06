import { inputStyle } from '../audits/auditsUi';
import { noteStyle } from '../devices/devicesUi';
import { api, type SecuritySettings, type SettingsAll } from './settingsApi';
import { Card, Check, Field, grid, HistoryCard, NumberInput, SaveBar, useDraft, useReportDirty, useSave } from './settingsUi';

export function SecuritySection({ all, tick, onSaved, onDirty }: { all: SettingsAll; tick: number; onSaved: (text: string) => void; onDirty: (d: boolean) => void }) {
  const { draft, replace, reset, dirty } = useDraft<SecuritySettings>(all.security, all.security.version);
  useReportDirty(dirty, onDirty);
  const save = useSave();
  const can = all.can.manage;
  const w = draft.web;
  const h = draft.handheld;
  const setWeb = (patch: Partial<SecuritySettings['web']>) => replace({ ...draft, web: { ...w, ...patch } });
  const setHand = (patch: Partial<SecuritySettings['handheld']>) => replace({ ...draft, handheld: { ...h, ...patch } });
  const ips = draft.network.allowedIps;
  const text = ips.join('\n');
  const yours = ips.length > 0 && !ips.some((e) => e === all.yourIp);
  const valid = w.sessionIdleMinutes >= 5 && w.passwordMinLength >= 8 && w.lockoutAttempts >= 3 && w.lockoutMinutes >= 1 && h.pinLength >= 4 && h.offlineLimitHours >= 1;
  return (
    <>
      <Card title="Web sign-in" help="Applies to everyone who signs in on the web.">
        <div style={grid}>
          <Field label="Password length (at least)" hint="Applies to new and changed passwords. Existing passwords keep working.">
            <NumberInput label="Minimum password length" value={w.passwordMinLength} min={8} max={64} disabled={!can} onChange={(n) => setWeb({ passwordMinLength: n })} />
          </Field>
          <Field label="Two-step verification" hint="“Admins only” lets other people sign in with a password alone.">
            <select style={inputStyle} value={w.mfa} disabled={!can} onChange={(e) => setWeb({ mfa: e.target.value as SecuritySettings['web']['mfa'] })}>
              <option value="required_all">Required for everyone</option>
              <option value="required_admins">Required for administrators only</option>
            </select>
          </Field>
          <Field label="Lock after wrong passwords"><NumberInput label="Lock after wrong passwords" value={w.lockoutAttempts} min={3} max={10} disabled={!can} onChange={(n) => setWeb({ lockoutAttempts: n })} /></Field>
          <Field label="Locked for (minutes)" hint="An administrator can unlock sooner."><NumberInput label="Locked for minutes" value={w.lockoutMinutes} min={1} max={1440} disabled={!can} onChange={(n) => setWeb({ lockoutMinutes: n })} /></Field>
          <Field label="Sign out when idle (minutes)" hint="Applies to the next request of each person."><NumberInput label="Sign out when idle minutes" value={w.sessionIdleMinutes} min={5} max={480} disabled={!can} onChange={(n) => setWeb({ sessionIdleMinutes: n })} /></Field>
        </div>
      </Card>
      <Card title="Handheld sign-in" help="Applies to the handheld app.">
        <div style={grid}>
          <Field label="PIN length" hint="Applies to new and reset PINs."><NumberInput label="PIN length" value={h.pinLength} min={4} max={8} disabled={!can} onChange={(n) => setHand({ pinLength: n })} /></Field>
          <Field label="Work offline up to (hours)" hint="Handhelds are told this limit when they sync."><NumberInput label="Offline limit hours" value={h.offlineLimitHours} min={1} max={720} disabled={!can} onChange={(n) => setHand({ offlineLimitHours: n })} /></Field>
        </div>
        <Check checked={h.badgeSignIn} disabled={!can} onChange={(v) => setHand({ badgeSignIn: v })} label="Allow signing in by scanning a badge" />
        <p style={noteStyle}>Wrong-PIN limits follow the “Lock after wrong passwords” numbers above.</p>
      </Card>
      <Card title="Allowed addresses" help="Leave empty to allow any address. Otherwise only these can sign in or use the web app.">
        <Field label="One address or range per line" hint={`Examples: 203.0.113.7 or 203.0.113.0/24. Your address now: ${all.yourIp}.`}>
          <textarea style={{ ...inputStyle, height: 110, padding: 10, fontFamily: 'ui-monospace, Menlo, monospace' }} value={text} disabled={!can} onChange={(e) => replace({ ...draft, network: { allowedIps: e.target.value.split('\n').map((s) => s.trim()).filter(Boolean) } })} />
        </Field>
        {yours && <p role="alert" style={{ ...noteStyle, background: '#FFF4E0', color: '#8A4B00' }}>Your own address ({all.yourIp}) may not be covered by this list. Saving is refused if it is not, so you cannot lock yourself out.</p>}
        <SaveBar dirty={dirty && valid} busy={save.busy} error={save.error} canManage={can} onSave={() => void save.run(() => api('/api/settings/security', 'PUT', draft), () => onSaved('Security settings saved.'))} onDiscard={() => { reset(); save.clear(); }} />
      </Card>
      <HistoryCard sections={['security']} tick={tick} />
    </>
  );
}
