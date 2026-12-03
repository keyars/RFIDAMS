import { useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { MODULES, type ModuleKey } from '../../config/modules';
import { useActivity } from '../../context/ActivityContext';

type SettingsSection =
  | 'company'
  | 'numbering'
  | 'audit-rules'
  | 'security'
  | 'notifications'
  | 'integrations'
  | 'data-and-backups';

type SettingsModal = null | 'key' | 'hook';

const SECTIONS: Array<{ slug: SettingsSection; name: string; d: string }> = [
  { slug: 'company', name: 'Company', d: 'Name, time zone, branding' },
  { slug: 'numbering', name: 'Numbering', d: 'Asset IDs and tag numbers' },
  { slug: 'audit-rules', name: 'Audit rules', d: 'Frequency and tolerance' },
  { slug: 'security', name: 'Security', d: 'Passwords, two-step, PIN, sessions' },
  { slug: 'notifications', name: 'Notifications', d: 'Who hears about what' },
  { slug: 'integrations', name: 'Integrations', d: 'ERP, sign-in, API keys, webhooks' },
  { slug: 'data-and-backups', name: 'Data and backups', d: 'Retention, export, restore' },
];

const COMPANY_FIELDS = [
  { k: 'Company name', v: 'Example Trading LLC' },
  { k: 'Short code (used in asset IDs)', v: 'EXT' },
  { k: 'Time zone', v: 'Asia/Dubai (UTC+4)' },
  { k: 'Currency', v: 'AED' },
  { k: 'Financial year starts', v: '1 January' },
  { k: 'Date format', v: 'DD MMM YYYY' },
];

const NUMBER_RULES = [
  { name: 'Asset ID', help: 'Given when an asset is created', pattern: '{COMPANY}-{BRANCH}-{SEQ:6}', example: 'EXT-DXB-004812' },
  { name: 'Barcode / QR value', help: 'Printed on labels', pattern: '{COMPANY}{SEQ:8}', example: 'EXT00004812' },
  { name: 'RFID EPC (96-bit)', help: 'Written to the tag by the printer', pattern: 'Header 0x35 + company + serial', example: '35A1 0EXT 0000 4812' },
];

const AUDIT_RULES = [
  { name: 'Default audit frequency', help: 'For locations without their own plan', val: 'Every 30 days' },
  { name: 'High-value assets', help: 'Assets above AED 50,000', val: 'Every 7 days' },
  { name: 'Mark as missing after', help: 'Not found in this many audits in a row', val: '2 audits' },
  { name: 'Audit result needs approval', help: 'Before missing assets are flagged', val: 'Yes · Branch Manager' },
  { name: 'Found in wrong location', help: 'What the handheld does', val: 'Ask the auditor to move it' },
  { name: 'Allowed tolerance', help: 'Below this the result is flagged for review', val: '98% found' },
];

const SECURITY_GROUPS = [
  {
    name: 'Web admin sign-in',
    rows: [
      { name: 'Password', help: 'Checked against known breached passwords', val: 'At least 12 characters', warn: false },
      { name: 'Two-step verification', help: 'Authenticator app or security key', val: 'Required for everyone', warn: false },
      { name: 'Lock after wrong attempts', help: 'Unlocks after 15 minutes or by an admin', val: '5 attempts', warn: false },
      { name: 'Session timeout', help: 'Signs out when idle', val: '30 minutes idle · 12 h max', warn: false },
    ],
  },
  {
    name: 'Handheld sign-in',
    rows: [
      { name: 'PIN length', help: 'Only works on approved handhelds', val: '6 digits', warn: false },
      { name: 'Wrong PIN limit', help: 'Then the user is locked until an admin resets it', val: '5 attempts', warn: false },
      { name: 'Offline work limit', help: 'Must sync before more work after this', val: '72 hours', warn: false },
    ],
  },
  {
    name: 'Network',
    rows: [
      { name: 'Allowed IP addresses for web admin', help: 'Leave empty to allow any address', val: 'Office and VPN only', warn: false },
      { name: 'Single sign-on', help: 'Microsoft Entra ID or Google', val: 'Not set up', warn: true },
      { name: 'Sign-in alerts', help: 'New country or device', val: 'Email the user and admins', warn: false },
    ],
  },
];

const NOTIF_ROWS: Array<{ moduleKey: ModuleKey; name: string; who: string; e: boolean; a: boolean; h: boolean }> = [
  { moduleKey: 'missing', name: 'Asset marked missing above AED 5,000', who: 'Branch Managers, Finance', e: true, a: true, h: false },
  { moduleKey: 'audits', name: 'Audit overdue', who: 'Branch Manager, assigned auditor', e: true, a: true, h: true },
  { moduleKey: 'audits', name: 'Audit result waiting for approval', who: 'Branch Manager', e: true, a: true, h: false },
  { moduleKey: 'operations', name: 'Transfer waiting to be received', who: 'Receiving branch', e: false, a: true, h: true },
  { moduleKey: 'operations', name: 'Check-out overdue', who: 'Store Keeper, employee', e: true, a: true, h: false },
  { moduleKey: 'devices', name: 'Handheld offline more than 24 h', who: 'Company Admin', e: true, a: true, h: false },
  { moduleKey: 'users', name: 'User locked out', who: 'Company Admin', e: true, a: true, h: false },
];

const INTEGRATIONS = [
  { name: 'ERP (finance)', status: 'Not set up', d: 'Send asset values and depreciation to your ERP, and import purchases.', btn: 'Connect' },
  { name: 'Single sign-on', status: 'Not set up', d: 'Let staff sign in to the web admin with their work account.', btn: 'Set up' },
  { name: 'Email delivery', status: 'Connected', d: 'Reports and alerts go out from no-reply@company.example.', btn: 'Change' },
];

const API_KEYS = [
  { name: 'Power BI reporting', key: 'rak_…4F2a', scope: 'Read reports', used: '2 h ago' },
  { name: 'Purchase import script', key: 'rak_…9Bc1', scope: 'Create assets', used: '28 Nov' },
];

const WEBHOOKS = [
  { url: 'https://erp.company.example/hooks/assets', ev: 'asset.created, asset.disposed', last: '200 OK · 14 min ago', c: '#126B34' },
];

const RETENTION_ROWS = [
  { name: 'Activity log', help: 'Who did what, including sign-ins', val: '7 years' },
  { name: 'Raw scan data from handhelds', help: 'Every tag read during audits', val: '13 months' },
  { name: 'Disposed and written-off assets', help: 'Kept read-only', val: '10 years' },
  { name: 'Report exports', help: 'Files ready to download', val: '7 days' },
  { name: 'Deactivated users', help: 'Name kept in history; contact details removed', val: 'Anonymise after 1 year' },
];

const KEY_SCOPES = [
  { t: 'Read assets', on: true },
  { t: 'Read reports', on: true },
  { t: 'Create assets', on: false },
  { t: 'Update assets', on: false },
  { t: 'Read audits', on: false },
  { t: 'Read locations', on: true },
];

const HOOK_EVENTS = [
  { t: 'asset.created', on: true },
  { t: 'asset.updated', on: false },
  { t: 'asset.disposed', on: true },
  { t: 'asset.missing', on: false },
  { t: 'audit.approved', on: false },
  { t: 'transfer.received', on: false },
];

export function SettingsPage() {
  const { section } = useParams<{ section?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { recordActivity } = useActivity();

  const viewState = searchParams.get('state');
  const activeSec = useMemo(
    () => SECTIONS.find((s) => s.slug === section) ?? SECTIONS[0],
    [section]
  );

  const [modal, setModal] = useState<SettingsModal>(null);
  const [keyMade, setKeyMade] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState('https://erp.company.example/hooks/assets');
  const [webhookError, setWebhookError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const closeModal = () => {
    setModal(null);
    setKeyMade(false);
    setCopiedKey(false);
    setWebhookError(null);
  };

  const handleModalGo = () => {
    if (modal === 'key' && !keyMade) {
      setKeyMade(true);
      recordActivity({
        who: 'Company Admin',
        module: 'settings',
        summary: 'Created API key "Power BI reporting" (shown once, stored hashed)',
        from: 'Web admin',
        isSecurity: true,
        relatedPath: '/settings/integrations',
        relatedLabel: 'Integrations',
      });
      return;
    }
    if (modal === 'hook') {
      const trimmed = webhookUrl.trim();
      if (!trimmed.startsWith('https://') || /^https:\/\/(localhost|127\.|10\.|192\.168\.|169\.254\.)/i.test(trimmed)) {
        setWebhookError('Webhooks must use a public HTTPS URL. Private and internal addresses are blocked.');
        return;
      }
      recordActivity({
        who: 'Company Admin',
        module: 'settings',
        summary: `Added signed webhook ${trimmed}`,
        from: 'Web admin',
        isSecurity: true,
        relatedPath: '/settings/integrations',
        relatedLabel: 'Webhooks',
      });
      setFeedback(`Added HMAC-SHA256 signed webhook to ${trimmed}.`);
    }
    closeModal();
  };

  const modalTitle =
    modal === 'key' ? (keyMade ? 'API key created' : 'Create API key') : 'Add webhook';
  const modalSub =
    modal === 'key'
      ? 'For your own systems to call the API'
      : 'Tell your systems when something changes';
  const modalBtn = modal === 'key' ? (keyMade ? 'Done' : 'Create key') : 'Add webhook';
  const modalCancel = modal === 'key' && keyMade ? 'Close' : 'Cancel';

  return (
    <AppShell activeModule="settings">
      <PageHeader
        module="settings"
        breadcrumbs={[{ label: 'Settings' }]}
        title={activeSec.name}
        customTile={
          <span
            style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              background: '#475569',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flex: 'none',
            }}
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
              <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 14H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 3V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 2.9 1.2l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 21 10h.1a2 2 0 1 1 0 4H21a1.7 1.7 0 0 0-1.6 1z" />
            </svg>
          </span>
        }
        actions={
          <span style={{ fontSize: 13, color: '#4A5A78' }}>
            Only Company Admins can change settings. Every change is logged.
          </span>
        }
      />

      {feedback && (
        <div
          role="status"
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: '#EFF2F6',
            color: '#334155',
            fontSize: 13,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>{feedback}</span>
          <button
            type="button"
            aria-label="Dismiss notice"
            onClick={() => setFeedback(null)}
            style={{ border: 0, background: 'transparent', color: '#334155', fontWeight: 700, cursor: 'pointer' }}
          >
            ×
          </button>
        </div>
      )}

      {viewState === 'error' ? (
        <ErrorBanner
          message="Could not load settings. Retry to reload company configuration."
          onRetry={() => navigate(`/settings/${activeSec.slug}`)}
        />
      ) : viewState === 'loading' ? (
        <div style={{ display: 'grid', gridTemplateColumns: '240px 1fr', gap: 20 }}>
          <CardSkeleton lines={7} />
          <CardSkeleton lines={8} />
        </div>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
          {/* Left sections menu */}
          <nav
            aria-label="Settings sections"
            style={{
              flex: '0 0 248px',
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              background: '#FFFFFF',
              border: '1px solid #E3E8F0',
              borderRadius: 14,
              padding: 8,
            }}
          >
            {SECTIONS.map((x) => {
              const on = x.slug === activeSec.slug;
              return (
                <button
                  key={x.slug}
                  type="button"
                  aria-current={on ? 'page' : undefined}
                  onClick={() => navigate(`/settings/${x.slug}`)}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                    textAlign: 'left',
                    padding: '10px 12px',
                    border: 0,
                    borderRadius: 10,
                    background: on ? '#EEF1F6' : 'transparent',
                    fontFamily: 'Inter, sans-serif',
                    cursor: 'pointer',
                  }}
                >
                  <span style={{ fontSize: 14, fontWeight: 600, color: on ? '#0B1B3F' : '#33415C' }}>
                    {x.name}
                  </span>
                  <span style={{ fontSize: 12, color: '#6B7A95' }}>{x.d}</span>
                </button>
              );
            })}
          </nav>

          {/* Right section content */}
          <div style={{ flex: '1 1 640px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
            {activeSec.slug === 'company' && (
              <section
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  padding: 18,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 14,
                }}
              >
                <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 17, fontWeight: 700 }}>
                  Company
                </h2>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
                  {COMPANY_FIELDS.map((f) => (
                    <label key={f.k} style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                      {f.k}
                      <input
                        type="text"
                        defaultValue={f.v}
                        style={{
                          height: 40,
                          padding: '0 10px',
                          border: '1px solid #D5DCE8',
                          borderRadius: 10,
                          font: '400 14px Inter, sans-serif',
                          color: '#0B1B3F',
                        }}
                      />
                    </label>
                  ))}
                </div>
                <h3 style={{ margin: '6px 0 0', fontSize: 15, fontWeight: 700 }}>Branding</h3>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'center' }}>
                  <div
                    style={{
                      width: 140,
                      height: 64,
                      border: '1px dashed #D5DCE8',
                      borderRadius: 12,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      font: "800 18px 'Plus Jakarta Sans', sans-serif",
                      color: '#1F5EFF',
                    }}
                  >
                    Your logo
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, color: '#4A5A78' }}>
                    <button
                      type="button"
                      style={{
                        alignSelf: 'flex-start',
                        height: 36,
                        padding: '0 12px',
                        border: '1px solid #D5DCE8',
                        borderRadius: 9,
                        background: '#FFFFFF',
                        font: '600 13px Inter, sans-serif',
                        color: '#0B1B3F',
                        cursor: 'pointer',
                      }}
                    >
                      Upload logo
                    </button>
                    <span>PNG or SVG, up to 1 MB. Shown on the sign-in page, the handheld app, PDF reports and emails.</span>
                  </div>
                </div>
              </section>
            )}

            {activeSec.slug === 'numbering' && (
              <section
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  padding: 18,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 14,
                }}
              >
                <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 17, fontWeight: 700 }}>
                  Asset ID and tag numbering
                </h2>
                {NUMBER_RULES.map((n) => (
                  <div
                    key={n.name}
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 12,
                      alignItems: 'center',
                      padding: 12,
                      border: '1px solid #EEF1F6',
                      borderRadius: 12,
                    }}
                  >
                    <div style={{ flex: '1 1 220px', display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{ fontSize: 14, fontWeight: 600 }}>{n.name}</span>
                      <span style={{ fontSize: 12, color: '#6B7A95' }}>{n.help}</span>
                    </div>
                    <input
                      type="text"
                      defaultValue={n.pattern}
                      aria-label={`${n.name} pattern`}
                      style={{
                        flex: '0 1 260px',
                        height: 38,
                        padding: '0 10px',
                        border: '1px solid #D5DCE8',
                        borderRadius: 9,
                        font: "500 13px 'SFMono-Regular', Consolas, monospace",
                        color: '#0B1B3F',
                      }}
                    />
                    <span
                      style={{
                        flex: '0 0 auto',
                        padding: '6px 10px',
                        borderRadius: 8,
                        background: '#F7F9FC',
                        font: "600 13px 'SFMono-Regular', Consolas, monospace",
                        color: '#0B1B3F',
                      }}
                    >
                      {n.example}
                    </span>
                  </div>
                ))}
                <div style={{ padding: '10px 12px', borderRadius: 10, background: '#F7F9FC', color: '#4A5A78', fontSize: 13 }}>
                  Building blocks: {'{COMPANY}'} {'{BRANCH}'} {'{CAT}'} {'{YYYY}'} {'{SEQ:6}'}. Numbers already given out never change. The RFID EPC is written in hex from the asset ID and checked for duplicates before printing.
                </div>
              </section>
            )}

            {activeSec.slug === 'audit-rules' && (
              <section
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  padding: 18,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <h2 style={{ margin: '0 0 8px', fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 17, fontWeight: 700 }}>
                  Audit rules
                </h2>
                {AUDIT_RULES.map((r) => (
                  <label
                    key={r.name}
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 12,
                      padding: '10px 0',
                      borderTop: '1px solid #EEF1F6',
                      fontSize: 13,
                    }}
                  >
                    <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{ fontWeight: 600, fontSize: 14 }}>{r.name}</span>
                      <span style={{ fontSize: 12, color: '#6B7A95' }}>{r.help}</span>
                    </span>
                    <select
                      defaultValue={r.val}
                      style={{
                        height: 38,
                        padding: '0 8px',
                        border: '1px solid #D5DCE8',
                        borderRadius: 9,
                        font: '400 13px Inter, sans-serif',
                        background: '#FFFFFF',
                        minWidth: 220,
                        color: '#0B1B3F',
                      }}
                    >
                      <option>{r.val}</option>
                    </select>
                  </label>
                ))}
              </section>
            )}

            {activeSec.slug === 'security' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                {SECURITY_GROUPS.map((g) => (
                  <section
                    key={g.name}
                    style={{
                      background: '#FFFFFF',
                      border: '1px solid #E3E8F0',
                      borderRadius: 14,
                      padding: 18,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <h2 style={{ margin: '0 0 8px', fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 17, fontWeight: 700 }}>
                      {g.name}
                    </h2>
                    {g.rows.map((r) => (
                      <div
                        key={r.name}
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 12,
                          padding: '10px 0',
                          borderTop: '1px solid #EEF1F6',
                        }}
                      >
                        <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <span style={{ fontWeight: 600, fontSize: 14 }}>{r.name}</span>
                          <span style={{ fontSize: 12, color: '#6B7A95' }}>{r.help}</span>
                        </span>
                        <span
                          style={{
                            padding: '6px 10px',
                            borderRadius: 8,
                            background: r.warn ? '#FEF6E0' : '#EEF1F6',
                            color: r.warn ? '#8A4B00' : '#0B1B3F',
                            fontSize: 13,
                            fontWeight: 600,
                          }}
                        >
                          {r.val}
                        </span>
                      </div>
                    ))}
                  </section>
                ))}
              </div>
            )}

            {activeSec.slug === 'notifications' && (
              <section
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  overflow: 'hidden',
                }}
              >
                <div style={{ padding: '16px 18px 8px' }}>
                  <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 17, fontWeight: 700 }}>
                    Notifications
                  </h2>
                </div>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', minWidth: 640, borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                        <th style={{ padding: '10px 18px', fontSize: 12, fontWeight: 600 }}>When</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Who</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'center' }}>Email</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'center' }}>In app</th>
                        <th style={{ padding: '10px 18px', fontSize: 12, fontWeight: 600, textAlign: 'center' }}>Handheld</th>
                      </tr>
                    </thead>
                    <tbody>
                      {NOTIF_ROWS.map((n) => (
                        <tr key={n.name} style={{ borderTop: '1px solid #EEF1F6' }}>
                          <td style={{ padding: '10px 18px' }}>
                            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span
                                style={{
                                  width: 8,
                                  height: 8,
                                  borderRadius: 3,
                                  background: MODULES[n.moduleKey].colorVar,
                                }}
                              />
                              {n.name}
                            </span>
                          </td>
                          <td style={{ padding: '10px 12px', color: '#33415C' }}>{n.who}</td>
                          <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                            <input type="checkbox" aria-label={`Email for ${n.name}`} defaultChecked={n.e} />
                          </td>
                          <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                            <input type="checkbox" aria-label={`In app for ${n.name}`} defaultChecked={n.a} />
                          </td>
                          <td style={{ padding: '10px 18px', textAlign: 'center' }}>
                            <input type="checkbox" aria-label={`Handheld for ${n.name}`} defaultChecked={n.h} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {activeSec.slug === 'integrations' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
                  {INTEGRATIONS.map((i) => {
                    const conn = i.status === 'Connected';
                    return (
                      <section
                        key={i.name}
                        style={{
                          background: '#FFFFFF',
                          border: '1px solid #E3E8F0',
                          borderRadius: 14,
                          padding: 16,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ font: "700 15px 'Plus Jakarta Sans', sans-serif" }}>{i.name}</span>
                          <span
                            style={{
                              padding: '3px 8px',
                              borderRadius: 999,
                              background: conn ? '#E7F6EC' : '#EEF1F6',
                              color: conn ? '#126B34' : '#3B4A63',
                              fontSize: 12,
                              fontWeight: 600,
                            }}
                          >
                            {i.status}
                          </span>
                        </div>
                        <span style={{ fontSize: 13, color: '#4A5A78' }}>{i.d}</span>
                        <button
                          type="button"
                          style={{
                            alignSelf: 'flex-start',
                            height: 34,
                            padding: '0 12px',
                            border: '1px solid #D5DCE8',
                            borderRadius: 9,
                            background: '#FFFFFF',
                            font: '600 13px Inter, sans-serif',
                            color: '#0B1B3F',
                            cursor: 'pointer',
                          }}
                        >
                          {i.btn}
                        </button>
                      </section>
                    );
                  })}
                </div>

                <section
                  style={{
                    background: '#FFFFFF',
                    border: '1px solid #E3E8F0',
                    borderRadius: 14,
                    overflow: 'hidden',
                  }}
                >
                  <div style={{ padding: '14px 18px 8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                      API keys
                    </h2>
                    <button
                      type="button"
                      onClick={() => {
                        setKeyMade(false);
                        setModal('key');
                      }}
                      style={{
                        height: 36,
                        padding: '0 12px',
                        border: 0,
                        borderRadius: 9,
                        background: '#1F5EFF',
                        font: '600 13px Inter, sans-serif',
                        color: '#FFFFFF',
                        cursor: 'pointer',
                      }}
                    >
                      + Create key
                    </button>
                  </div>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                        <th style={{ padding: '9px 18px', fontSize: 12, fontWeight: 600 }}>Name</th>
                        <th style={{ padding: '9px 12px', fontSize: 12, fontWeight: 600 }}>Key</th>
                        <th style={{ padding: '9px 12px', fontSize: 12, fontWeight: 600 }}>Access</th>
                        <th style={{ padding: '9px 12px', fontSize: 12, fontWeight: 600 }}>Last used</th>
                        <th style={{ padding: '9px 18px' }} />
                      </tr>
                    </thead>
                    <tbody>
                      {API_KEYS.map((k) => (
                        <tr key={k.name} style={{ borderTop: '1px solid #EEF1F6' }}>
                          <td style={{ padding: '10px 18px', fontWeight: 600 }}>{k.name}</td>
                          <td style={{ padding: '10px 12px', fontFamily: "'SFMono-Regular', Consolas, monospace", color: '#33415C' }}>
                            {k.key}
                          </td>
                          <td style={{ padding: '10px 12px', color: '#33415C' }}>{k.scope}</td>
                          <td style={{ padding: '10px 12px', color: '#33415C' }}>{k.used}</td>
                          <td style={{ padding: '10px 18px', textAlign: 'right' }}>
                            <button
                              type="button"
                              onClick={() => setFeedback(`Revoked API key "${k.name}".`)}
                              style={{
                                border: 0,
                                background: 'transparent',
                                padding: 0,
                                font: '600 13px Inter, sans-serif',
                                color: '#B42318',
                                cursor: 'pointer',
                              }}
                            >
                              Revoke
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>

                <section
                  style={{
                    background: '#FFFFFF',
                    border: '1px solid #E3E8F0',
                    borderRadius: 14,
                    overflow: 'hidden',
                  }}
                >
                  <div style={{ padding: '14px 18px 8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                      Webhooks
                    </h2>
                    <button
                      type="button"
                      onClick={() => {
                        setWebhookError(null);
                        setModal('hook');
                      }}
                      style={{
                        height: 36,
                        padding: '0 12px',
                        border: '1px solid #D5DCE8',
                        borderRadius: 9,
                        background: '#FFFFFF',
                        font: '600 13px Inter, sans-serif',
                        color: '#0B1B3F',
                        cursor: 'pointer',
                      }}
                    >
                      + Add webhook
                    </button>
                  </div>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                        <th style={{ padding: '9px 18px', fontSize: 12, fontWeight: 600 }}>Sends to</th>
                        <th style={{ padding: '9px 12px', fontSize: 12, fontWeight: 600 }}>Events</th>
                        <th style={{ padding: '9px 18px', fontSize: 12, fontWeight: 600 }}>Last delivery</th>
                      </tr>
                    </thead>
                    <tbody>
                      {WEBHOOKS.map((h) => (
                        <tr key={h.url} style={{ borderTop: '1px solid #EEF1F6' }}>
                          <td style={{ padding: '10px 18px', fontFamily: "'SFMono-Regular', Consolas, monospace" }}>{h.url}</td>
                          <td style={{ padding: '10px 12px', color: '#33415C' }}>{h.ev}</td>
                          <td style={{ padding: '10px 18px' }}>
                            <span style={{ color: h.c, fontWeight: 600 }}>{h.last}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              </div>
            )}

            {activeSec.slug === 'data-and-backups' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <section
                  style={{
                    background: '#FFFFFF',
                    border: '1px solid #E3E8F0',
                    borderRadius: 14,
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                  }}
                >
                  <h2 style={{ margin: '0 0 8px', fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 17, fontWeight: 700 }}>
                    How long we keep data
                  </h2>
                  {RETENTION_ROWS.map((r) => (
                    <label
                      key={r.name}
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 12,
                        padding: '10px 0',
                        borderTop: '1px solid #EEF1F6',
                      }}
                    >
                      <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span style={{ fontWeight: 600, fontSize: 14 }}>{r.name}</span>
                        <span style={{ fontSize: 12, color: '#6B7A95' }}>{r.help}</span>
                      </span>
                      <select
                        defaultValue={r.val}
                        style={{
                          height: 38,
                          padding: '0 8px',
                          border: '1px solid #D5DCE8',
                          borderRadius: 9,
                          font: '400 13px Inter, sans-serif',
                          background: '#FFFFFF',
                          minWidth: 180,
                          color: '#0B1B3F',
                        }}
                      >
                        <option>{r.val}</option>
                      </select>
                    </label>
                  ))}
                </section>

                <section
                  style={{
                    background: '#FFFFFF',
                    border: '1px solid #E3E8F0',
                    borderRadius: 14,
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 17, fontWeight: 700 }}>
                      Backups
                    </h2>
                    <span
                      style={{
                        padding: '3px 8px',
                        borderRadius: 999,
                        background: '#E7F6EC',
                        color: '#126B34',
                        fontSize: 12,
                        fontWeight: 600,
                      }}
                    >
                      Last backup today 03:00 · 4.8 GB
                    </span>
                  </div>
                  <span style={{ fontSize: 13, color: '#4A5A78' }}>
                    Daily encrypted backups kept 30 days, with point-in-time restore for the last 7 days. Restores are done by the support team after two Company Admins confirm.
                  </span>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => setFeedback('Queued full company data export (logged in Activity log).')}
                      style={{
                        height: 38,
                        padding: '0 12px',
                        border: '1px solid #D5DCE8',
                        borderRadius: 10,
                        background: '#FFFFFF',
                        font: '600 13px Inter, sans-serif',
                        color: '#0B1B3F',
                        cursor: 'pointer',
                      }}
                    >
                      Export all company data
                    </button>
                    <button
                      type="button"
                      onClick={() => setFeedback('Restore request started — requires confirmation from a second Company Admin.')}
                      style={{
                        height: 38,
                        padding: '0 12px',
                        border: '1px solid #D5DCE8',
                        borderRadius: 10,
                        background: '#FFFFFF',
                        font: '600 13px Inter, sans-serif',
                        color: '#0B1B3F',
                        cursor: 'pointer',
                      }}
                    >
                      Request a restore
                    </button>
                  </div>
                </section>
              </div>
            )}

            {/* Bottom Discard / Save changes */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                onClick={() => setFeedback('Discarded unsaved changes.')}
                style={{
                  height: 40,
                  padding: '0 14px',
                  border: '1px solid #D5DCE8',
                  borderRadius: 10,
                  background: '#FFFFFF',
                  font: '600 14px Inter, sans-serif',
                  color: '#0B1B3F',
                  cursor: 'pointer',
                }}
              >
                Discard
              </button>
              <button
                type="button"
                onClick={() => {
                  recordActivity({
                    who: 'Company Admin',
                    module: 'settings',
                    summary: `Saved settings in Settings › ${activeSec.name}`,
                    from: 'Web admin',
                    relatedPath: `/settings/${activeSec.slug}`,
                    relatedLabel: activeSec.name,
                  });
                  setFeedback(`Saved changes in ${activeSec.name} (logged in Activity log).`);
                }}
                style={{
                  height: 40,
                  padding: '0 16px',
                  border: 0,
                  borderRadius: 10,
                  background: '#1F5EFF',
                  font: '600 14px Inter, sans-serif',
                  color: '#FFFFFF',
                  cursor: 'pointer',
                }}
              >
                Save changes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modals: Create API key & Add webhook */}
      <ModalWindow
        open={modal !== null}
        onClose={closeModal}
        module="settings"
        title={modalTitle}
        subtitle={modalSub}
        width={560}
        topOffset={120}
        iconBg="#EEF1F6"
        icon={
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#475569" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M15 7a4 4 0 1 1-3.9 4.9L3 20v-3l1-1v-2h2l1-1 4.1-4.1A4 4 0 0 1 15 7z" />
          </svg>
        }
        footer={
          <>
            <button
              type="button"
              onClick={closeModal}
              style={{
                height: 42,
                padding: '0 16px',
                border: '1px solid #D5DCE8',
                borderRadius: 10,
                background: '#FFFFFF',
                font: '600 14px Inter, sans-serif',
                color: '#0B1B3F',
                cursor: 'pointer',
              }}
            >
              {modalCancel}
            </button>
            <button
              type="button"
              onClick={handleModalGo}
              style={{
                height: 42,
                padding: '0 18px',
                border: 0,
                borderRadius: 10,
                background: '#1F5EFF',
                font: '600 14px Inter, sans-serif',
                color: '#FFFFFF',
                cursor: 'pointer',
              }}
            >
              {modalBtn}
            </button>
          </>
        }
      >
        {modal === 'key' && keyMade && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <span style={{ fontSize: 14, fontWeight: 600 }}>Copy this key now. It won&apos;t be shown again.</span>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <code
                style={{
                  flex: 1,
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: '#0B1B3F',
                  color: '#E3E8F0',
                  fontSize: 13,
                  overflowWrap: 'anywhere',
                }}
              >
                rak_EXAMPLE·7Hq2·sample·not·a·real·key
              </code>
              <button
                type="button"
                onClick={() => setCopiedKey(true)}
                style={{
                  height: 38,
                  padding: '0 12px',
                  border: '1px solid #D5DCE8',
                  borderRadius: 9,
                  background: '#FFFFFF',
                  font: '600 13px Inter, sans-serif',
                  color: '#0B1B3F',
                  cursor: 'pointer',
                }}
              >
                {copiedKey ? 'Copied' : 'Copy'}
              </button>
            </div>
            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#FEF6E0', color: '#8A4B00', fontSize: 13 }}>
              We store only a hash of the key. If it&apos;s lost, revoke it and create a new one.
            </div>
          </div>
        )}

        {modal === 'key' && !keyMade && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              Name
              <input
                type="text"
                defaultValue="Power BI reporting"
                style={{
                  height: 40,
                  padding: '0 10px',
                  border: '1px solid #D5DCE8',
                  borderRadius: 10,
                  font: '400 14px Inter, sans-serif',
                  color: '#0B1B3F',
                }}
              />
            </label>
            <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
              <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Access</legend>
              {KEY_SCOPES.map((s) => (
                <label key={s.t} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
                  <input type="checkbox" defaultChecked={s.on} />
                  {s.t}
                </label>
              ))}
            </fieldset>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Expires
                <select
                  style={{
                    height: 40,
                    padding: '0 8px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    font: '400 14px Inter, sans-serif',
                    background: '#FFFFFF',
                    color: '#0B1B3F',
                  }}
                >
                  <option>In 90 days</option>
                  <option>In 1 year</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Allowed IP addresses
                <input
                  type="text"
                  placeholder="For example: 10.20.0.0/16"
                  style={{
                    height: 40,
                    padding: '0 10px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    font: '400 14px Inter, sans-serif',
                    color: '#0B1B3F',
                  }}
                />
              </label>
            </div>
          </div>
        )}

        {modal === 'hook' && (
          <>
            {webhookError && <ErrorBanner message={webhookError} />}
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              Send to (HTTPS only)
              <input
                type="url"
                value={webhookUrl}
                onChange={(e) => {
                  setWebhookUrl(e.target.value);
                  setWebhookError(null);
                }}
                style={{
                  height: 40,
                  padding: '0 10px',
                  border: '1px solid #D5DCE8',
                  borderRadius: 10,
                  font: '400 14px Inter, sans-serif',
                  color: '#0B1B3F',
                }}
              />
            </label>
            <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
              <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Events</legend>
              {HOOK_EVENTS.map((s) => (
                <label key={s.t} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
                  <input type="checkbox" defaultChecked={s.on} />
                  {s.t}
                </label>
              ))}
            </fieldset>
            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#F7F9FC', color: '#4A5A78', fontSize: 13 }}>
              Each call is signed with a secret (HMAC-SHA256) so your system can check it came from us. Private and internal addresses are blocked. Failed calls are retried for 24 hours.
            </div>
          </>
        )}
      </ModalWindow>
    </AppShell>
  );
}
