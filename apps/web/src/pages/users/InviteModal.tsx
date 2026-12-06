import { useState } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { disabledStyle, inputStyle, labelStyle, Notice, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { noteStyle } from '../devices/devicesUi';
import { useSubmit } from '../operations/opsUi';
import { SecretWindow } from './SecretWindow';
import { api, when, type SignsIn, type UserOptions } from './usersApi';

/** Two ways to add a person: an invite link, or an account with a one-time PIN for handheld-only staff. */
export function InviteModal({ options, defaultBranchId, mode, onClose, onChanged }: { options: UserOptions; defaultBranchId: string; mode: 'invite' | 'pin'; onClose: () => void; onChanged: (message: string) => void }) {
  const assignable = options.roles.filter((r) => r.assignable);
  const [form, setForm] = useState({ fullName: '', email: '', roleId: assignable[0]?.id ?? '', branchIds: defaultBranchId ? [defaultBranchId] : ([] as string[]), signsIn: 'web' as SignsIn, loginId: '' });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const send = useSubmit();
  const [made, setMade] = useState<{ title: string; rows: Array<{ label: string; value: string }>; intro: string; warning: string; message: string } | null>(null);

  const role = options.roles.find((r) => r.id === form.roleId);
  const needsBranches = role ? role.dataScope !== 'all_branches' : true;
  const ready = form.fullName.trim().length >= 2 && form.roleId && (mode === 'pin' || /.+@.+\..+/.test(form.email)) && (!needsBranches || form.branchIds.length > 0);

  const submit = () =>
    void send.run(async () => {
      if (mode === 'invite') {
        const r = await api<{ link: string; expiresAt: string; loginId: string | null }>('/api/invites', 'POST', {
          fullName: form.fullName.trim(), email: form.email.trim(), roleId: form.roleId, branchIds: needsBranches ? form.branchIds : [], signsIn: form.signsIn, ...(form.loginId.trim() && { loginId: form.loginId.trim() }),
        });
        setMade({
          title: 'Invite ready', message: `Invite made for ${form.fullName.trim()}.`,
          intro: `Send this link to ${form.email.trim()}. It works once, until ${when(r.expiresAt)}.`,
          rows: [{ label: 'Invite link', value: r.link }, ...(r.loginId ? [{ label: 'Handheld user ID', value: r.loginId }] : [])],
          warning: 'No email is sent from here. Copy the link and send it yourself. You can make a new link from the Invites tab if it is lost.',
        });
      } else {
        const r = await api<{ loginId: string; pin: string }>('/api/users', 'POST', {
          fullName: form.fullName.trim(), ...(form.email.trim() && { email: form.email.trim() }), roleId: form.roleId, branchIds: needsBranches ? form.branchIds : [], ...(form.loginId.trim() && { loginId: form.loginId.trim() }),
        });
        setMade({
          title: 'Handheld account ready', message: `${form.fullName.trim()} added.`,
          intro: 'Give these to the person. They sign in on the handheld and are asked to choose their own PIN straight away.',
          rows: [{ label: 'User ID', value: r.loginId }, { label: 'One-time PIN', value: r.pin }],
          warning: 'This PIN is shown once and is not stored in a readable form. If it is lost, reset the PIN from the person’s page.',
        });
      }
      send.reset();
    });

  if (made) return <SecretWindow title={made.title} intro={made.intro} rows={made.rows} warning={made.warning} onClose={() => { onChanged(made.message); onClose(); }} />;

  const toggle = (id: string) => set({ branchIds: form.branchIds.includes(id) ? form.branchIds.filter((b) => b !== id) : [...form.branchIds, id] });
  return (
    <ModalWindow
      open onClose={onClose} module="users"
      title={mode === 'invite' ? 'Invite a user' : 'Create with a PIN'}
      subtitle={mode === 'invite' ? 'They get a link to choose their own password.' : 'For handheld-only staff without an email address.'}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
          <button type="button" style={disabledStyle(primaryBtn, !ready || send.busy)} disabled={!ready || send.busy} onClick={submit}>{send.busy ? 'Saving…' : mode === 'invite' ? 'Make invite link' : 'Create account'}</button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {send.error && <Notice tone="error">{send.error}</Notice>}
        <label style={labelStyle}>Full name<input value={form.fullName} maxLength={100} onChange={(e) => set({ fullName: e.target.value })} style={inputStyle} /></label>
        <label style={labelStyle}>{mode === 'invite' ? 'Work email' : 'Work email (optional)'}<input type="email" value={form.email} maxLength={200} onChange={(e) => set({ email: e.target.value })} style={inputStyle} /></label>
        <label style={labelStyle}>
          Role
          <select value={form.roleId} onChange={(e) => set({ roleId: e.target.value })} style={inputStyle}>
            {options.roles.map((r) => <option key={r.id} value={r.id} disabled={!r.assignable}>{r.name}{r.assignable ? '' : ' (you do not hold all of its permissions)'}</option>)}
          </select>
        </label>
        {mode === 'invite' && (
          <label style={labelStyle}>
            Signs in on
            <select value={form.signsIn} onChange={(e) => set({ signsIn: e.target.value as SignsIn })} style={inputStyle}>
              <option value="web">Web</option>
              <option value="both">Web and handheld</option>
              <option value="handheld">Handheld only</option>
            </select>
          </label>
        )}
        {(mode === 'pin' || form.signsIn !== 'web') && (
          <label style={labelStyle}>Handheld user ID (optional)<input value={form.loginId} maxLength={30} placeholder="Suggested from the name" onChange={(e) => set({ loginId: e.target.value })} style={inputStyle} /></label>
        )}
        {needsBranches ? (
          <fieldset style={{ border: '1px solid #E3E8F0', borderRadius: 10, padding: 10, margin: 0 }}>
            <legend style={{ fontSize: 12, fontWeight: 600, padding: '0 4px' }}>Branches they can work in</legend>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px' }}>
              {options.branches.map((b) => (
                <label key={b.id} style={{ display: 'flex', gap: 6, fontSize: 13, alignItems: 'center' }}>
                  <input type="checkbox" checked={form.branchIds.includes(b.id)} onChange={() => toggle(b.id)} />
                  {b.name}
                </label>
              ))}
            </div>
          </fieldset>
        ) : (
          <p style={noteStyle}>This role works across all branches.</p>
        )}
      </div>
    </ModalWindow>
  );
}
