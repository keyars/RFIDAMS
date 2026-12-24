import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { Notice } from '../audits/auditsUi';
import { useLoad } from '../operations/opsUi';
import { api, type SettingsAll } from './settingsApi';
import { AuditRulesSection } from './AuditRulesSection';
import { CompanySection } from './CompanySection';
import { DataSection } from './DataSection';
import { IntegrationsSection } from './IntegrationsSection';
import { NotificationsSection } from './NotificationsSection';
import { PublicLinksSection } from './PublicLinksSection';
import { NumberingSection } from './NumberingSection';
import { SecuritySection } from './SecuritySection';
import { IndustryModulesSection } from './IndustryModulesSection';
import { Loading } from './settingsUi';

type Slug = 'company' | 'modules' | 'numbering' | 'audit-rules' | 'security' | 'notifications' | 'integrations' | 'public-links' | 'data-and-backups';
const SECTIONS: Array<{ slug: Slug; name: string; d: string }> = [
  { slug: 'company', name: 'Company', d: 'Name, time zone, branding' },
  { slug: 'modules', name: 'Industry & Modules', d: 'Preset and feature flags' },
  { slug: 'numbering', name: 'Numbering', d: 'Asset IDs and document numbers' },
  { slug: 'audit-rules', name: 'Audit rules', d: 'Frequency and approval' },
  { slug: 'security', name: 'Security', d: 'Passwords, two-step, PIN, sessions' },
  { slug: 'notifications', name: 'Notifications', d: 'Who hears about what' },
  { slug: 'integrations', name: 'Integrations', d: 'Connections, API keys, webhooks' },
  { slug: 'public-links', name: 'Public links', d: 'QR and web links on labels' },
  { slug: 'data-and-backups', name: 'Data and backups', d: 'Retention, export, restore' },
];

export function SettingsPage() {
  const { section } = useParams<{ section?: string }>();
  const navigate = useNavigate();
  const active = SECTIONS.find((s) => s.slug === section) ?? SECTIONS[0];
  const [tick, setTick] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const dirtyRef = useRef(false);
  const all = useLoad(() => api<SettingsAll>('/api/settings'), 'settings', tick);
  const a = all.data;

  const onDirty = useCallback((d: boolean) => { dirtyRef.current = d; }, []);
  const saved = useCallback((text: string) => { setNotice(text); setTick((n) => n + 1); }, []);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirtyRef.current) e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible' && !dirtyRef.current) setTick((n) => n + 1); }, 60_000);
    return () => clearInterval(t);
  }, []);

  const go = (slug: Slug) => {
    if (slug === active.slug) return;
    if (dirtyRef.current && !window.confirm('You have unsaved changes in this section. Leave without saving?')) return;
    dirtyRef.current = false;
    setNotice(null);
    navigate(`/settings/${slug}`);
  };
  const canManage = Boolean(a?.can.manage);
  const canIntegrate = Boolean(a?.can.integrations);

  return (
    <AppShell activeModule="settings">
      <PageHeader module="settings" breadcrumbs={[{ label: 'Settings' }]} title={active.name} hideSampleLabel
        actions={<span style={{ fontSize: 13, color: '#4A5A78' }}>Only Company Admins can change settings. Every change is logged.</span>} />
      {notice && <Notice tone="success" onDismiss={() => setNotice(null)}>{notice}</Notice>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
        <nav aria-label="Settings sections" style={{ flex: '0 0 248px', display: 'flex', flexDirection: 'column', gap: 2, background: '#FFFFFF', border: '1px solid #E3E8F0', borderRadius: 14, padding: 8 }}>
          {SECTIONS.map((x) => {
            const on = x.slug === active.slug;
            return (
              <button key={x.slug} type="button" aria-current={on ? 'page' : undefined} onClick={() => go(x.slug)}
                style={{ display: 'flex', flexDirection: 'column', gap: 2, textAlign: 'left', padding: '10px 12px', border: 0, borderRadius: 10, background: on ? '#EEF1F6' : 'transparent', fontFamily: 'Inter, sans-serif', cursor: 'pointer' }}>
                <span style={{ fontSize: 14, fontWeight: 600, color: on ? '#0B1B3F' : '#33415C' }}>{x.name}</span>
                <span style={{ fontSize: 12, color: '#6B7A95' }}>{x.d}</span>
              </button>
            );
          })}
        </nav>
        <div style={{ flex: '1 1 640px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {!a ? <Loading error={all.error} retry={() => void all.reload()} /> : (
            <>
              {active.slug === 'company' && <CompanySection all={a} tick={tick} onSaved={saved} onDirty={onDirty} />}
              {active.slug === 'modules' && <IndustryModulesSection canManage={canManage} onSaved={saved} />}
              {active.slug === 'numbering' && <NumberingSection canManage={canManage} tick={tick} onSaved={saved} />}
              {active.slug === 'audit-rules' && <AuditRulesSection all={a} tick={tick} onSaved={saved} onDirty={onDirty} />}
              {active.slug === 'security' && <SecuritySection all={a} tick={tick} onSaved={saved} onDirty={onDirty} />}
              {active.slug === 'notifications' && <NotificationsSection canManage={canManage} tick={tick} onSaved={saved} onDirty={onDirty} />}
              {active.slug === 'integrations' && <IntegrationsSection canManage={canIntegrate} tick={tick} onSaved={saved} />}
              {active.slug === 'public-links' && <PublicLinksSection all={a} tick={tick} onSaved={saved} onDirty={onDirty} />}
              {active.slug === 'data-and-backups' && <DataSection all={a} tick={tick} onSaved={saved} onDirty={onDirty} />}
            </>
          )}
        </div>
      </div>
    </AppShell>
  );
}
