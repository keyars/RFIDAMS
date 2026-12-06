import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { cardStyle, dangerOutlineBtn, disabledStyle, h2Style, inputStyle, labelStyle, Notice, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { noteStyle } from '../devices/devicesUi';
import { useLoad, useSubmit } from '../operations/opsUi';
import { api, plural, SCOPE_LABEL, type Catalog, type RoleFull } from './usersApi';

export function RoleEditor({ id, canManage, tick, onChanged }: { id: string; canManage: boolean; tick: number; onChanged: (m: string) => void }) {
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const isNew = id === 'new';
  const from = search.get('from');
  const source = useLoad(() => api<RoleFull>(`/api/roles/${isNew ? from : id}`), `role:${id}:${from}`, tick);
  const catalog = useLoad(() => api<Catalog>('/api/roles/catalog'), 'catalog', 0);
  const [form, setForm] = useState<{ name: string; description: string; dataScope: string; permissions: string[] } | null>(null);
  const save = useSubmit();
  const del = useSubmit();
  const r = source.data;

  useEffect(() => {
    if (isNew && !from) setForm({ name: '', description: '', dataScope: 'own_branches', permissions: [] });
    else if (r) setForm({ name: isNew ? `${r.name} copy` : r.name, description: r.description ?? '', dataScope: r.dataScope, permissions: r.permissions });
  }, [r, isNew, from]);

  if (!isNew || from) {
    if (source.error) return <ErrorBanner message={source.error} onRetry={() => void source.reload()} />;
  }
  if (!form || !catalog.data || (!isNew && !r)) return <CardSkeleton lines={8} />;

  const locked = !isNew && (!r?.canEdit || !canManage);
  const blocked = new Set(r?.cannotGrant ?? []);
  const toggle = (key: string) => setForm((f) => (f ? { ...f, permissions: f.permissions.includes(key) ? f.permissions.filter((k) => k !== key) : [...f.permissions, key] } : f));
  const toggleModule = (keys: string[], on: boolean) => setForm((f) => (f ? { ...f, permissions: on ? [...new Set([...f.permissions, ...keys.filter((k) => !blocked.has(k))])] : f.permissions.filter((k) => !keys.includes(k)) } : f));

  const submit = () =>
    void save.run(async () => {
      const body = { name: form.name.trim(), description: form.description.trim(), dataScope: form.dataScope, permissions: form.permissions, ...(isNew ? {} : { version: r!.version }) };
      if (isNew) {
        const out = await api<{ id: string }>('/api/roles', 'POST', body);
        save.reset();
        onChanged(`Role ${form.name.trim()} created.`);
        navigate(`/roles/${out.id}`);
      } else {
        const out = await api<{ users: number }>(`/api/roles/${id}`, 'PUT', body);
        save.reset();
        onChanged(`Role saved. ${plural(out.users, 'user')} now have the new permissions.`);
        void source.reload();
      }
    });
  const remove = () =>
    void del.run(async () => {
      await api(`/api/roles/${id}`, 'DELETE');
      onChanged(`Role ${r!.name} deleted.`);
      navigate('/roles');
    });

  return (
    <>
      <Link to="/roles" style={{ fontSize: 13, fontWeight: 600, color: '#1F5EFF', textDecoration: 'none' }}>← All roles</Link>
      <section style={cardStyle} aria-label="Role details">
        <h2 style={h2Style}>{isNew ? 'New role' : r!.name}{!isNew && r!.builtIn && ' (built in)'}</h2>
        {locked && <p style={noteStyle} role="note">{r?.builtIn ? 'Built-in roles cannot be changed. Make a copy to adjust one.' : 'You cannot change roles.'}</p>}
        {save.error && <Notice tone="error">{save.error}</Notice>}
        {del.error && <Notice tone="error">{del.error}</Notice>}
        <label style={labelStyle}>Role name<input value={form.name} disabled={locked} maxLength={60} onChange={(e) => setForm({ ...form, name: e.target.value })} style={inputStyle} /></label>
        <label style={labelStyle}>Description<input value={form.description} disabled={locked} maxLength={300} onChange={(e) => setForm({ ...form, description: e.target.value })} style={inputStyle} /></label>
        <label style={labelStyle}>Data scope
          <select value={form.dataScope} disabled={locked} onChange={(e) => setForm({ ...form, dataScope: e.target.value })} style={inputStyle}>
            {Object.entries(SCOPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <p style={noteStyle}>With “All branches” everyone in this role sees every branch. Otherwise they see only the branches given to them, and permissions that work per branch apply to those branches only.</p>
        {!isNew && <p style={{ margin: 0, fontSize: 13 }}>{plural(r!.users, 'user')} {r!.users === 1 ? 'has' : 'have'} this role. Changes take effect immediately.</p>}
      </section>

      {catalog.data.modules.map((m) => {
        const keys = m.permissions.map((p) => p.key);
        const all = keys.every((k) => form.permissions.includes(k));
        return (
          <fieldset key={m.module} style={{ ...cardStyle, margin: 0 }}>
            <legend style={{ fontSize: 14, fontWeight: 700, textTransform: 'capitalize', padding: '0 6px' }}>{m.module}</legend>
            {!locked && <button type="button" style={{ ...secondaryBtn, alignSelf: 'flex-start', height: 30 }} onClick={() => toggleModule(keys, !all)}>{all ? 'Clear all' : 'Select all'}</button>}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '6px 16px' }}>
              {m.permissions.map((p) => (
                <label key={p.key} style={{ display: 'flex', gap: 8, fontSize: 13, alignItems: 'center', opacity: blocked.has(p.key) && !form.permissions.includes(p.key) ? 0.5 : 1 }}>
                  <input type="checkbox" checked={form.permissions.includes(p.key)} disabled={locked || (blocked.has(p.key) && !form.permissions.includes(p.key))} onChange={() => toggle(p.key)} />
                  <span>{p.label}{p.secondPerson && ' ✱'}</span>
                </label>
              ))}
            </div>
          </fieldset>
        );
      })}

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        {!locked && <button type="button" style={disabledStyle(primaryBtn, save.busy || form.name.trim().length < 2)} disabled={save.busy || form.name.trim().length < 2} onClick={submit}>{save.busy ? 'Saving…' : isNew ? 'Create role' : 'Save changes'}</button>}
        {!isNew && canManage && <Link to={`/roles/new?from=${id}`} style={{ ...secondaryBtn, display: 'inline-grid', placeItems: 'center', textDecoration: 'none' }}>Make a copy</Link>}
        {!isNew && !locked && <button type="button" style={disabledStyle(dangerOutlineBtn, del.busy || r!.users > 0)} disabled={del.busy || r!.users > 0} title={r!.users > 0 ? 'Move its users to another role first' : undefined} onClick={remove}>Delete role</button>}
      </div>
    </>
  );
}
