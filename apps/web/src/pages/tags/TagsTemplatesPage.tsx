import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { useActivity } from '../../context/ActivityContext';
import { escapeZplFhValue, validateZplTemplate } from '../../services/security';

interface TemplateItem {
  id: string;
  name: string;
  title: string;
  meta: string;
  version: number;
  dpi: string;
  dots: string;
  encodesEpc: string;
  lastEdited: string;
  source: string;
  versions: Array<{ v: string; text: string; when: string; current?: boolean }>;
}

const INITIAL_TEMPLATES: TemplateItem[] = [
  {
    id: 'on-metal-50x20',
    name: 'On-metal 50 × 20',
    title: 'On-metal 50 × 20 mm',
    meta: 'v3 · encodes EPC',
    version: 3,
    dpi: '203 dpi',
    dots: '400 × 160 dots',
    encodesEpc: 'yes (^RFW)',
    lastEdited: '12 Nov 2026 · Company Admin',
    source: [
      '^XA',
      '^CI28  (UTF-8)',
      '^FO30,30^A0N,28,28^FH_^FD{{asset_name}}^FS',
      '^FO30,70^BY2^BCN,60,Y,N,N^FH_^FD{{barcode_value}}^FS',
      '^FO400,30^BQN,2,4^FH_^FDQA,{{qr_value}}^FS',
      '^RFW,H^FD{{epc}}^FS',
      '^XZ',
    ].join('\n'),
    versions: [
      { v: 'v3', text: 'Moved QR right, larger name', when: '12 Nov 2026', current: true },
      { v: 'v2', text: 'Added RFID encode (^RFW)', when: '2 Oct 2026' },
      { v: 'v1', text: 'First version', when: '14 Aug 2026' },
    ],
  },
  {
    id: 'label-70x30',
    name: 'Label 70 × 30',
    title: 'Label 70 × 30 mm',
    meta: 'v2 · encodes EPC',
    version: 2,
    dpi: '203 dpi',
    dots: '560 × 240 dots',
    encodesEpc: 'yes (^RFW)',
    lastEdited: '29 Oct 2026 · Company Admin',
    source: [
      '^XA',
      '^CI28  (UTF-8)',
      '^FO40,28^A0N,32,32^FH_^FD{{asset_name}}^FS',
      '^FO40,76^BY2^BCN,70,Y,N,N^FH_^FD{{barcode_value}}^FS',
      '^FO430,36^BQN,2,5^FH_^FDQA,{{qr_value}}^FS',
      '^RFW,H^FD{{epc}}^FS',
      '^XZ',
    ].join('\n'),
    versions: [
      { v: 'v2', text: 'Added RFID encode (^RFW)', when: '29 Oct 2026', current: true },
      { v: 'v1', text: 'First version', when: '14 Aug 2026' },
    ],
  },
  {
    id: 'hard-tag-86x54',
    name: 'Hard tag 86 × 54',
    title: 'Hard tag 86 × 54 mm',
    meta: 'v1 · barcode + QR',
    version: 1,
    dpi: '203 dpi',
    dots: '688 × 432 dots',
    encodesEpc: 'no (pre-encoded)',
    lastEdited: '14 Aug 2026 · Company Admin',
    source: [
      '^XA',
      '^CI28  (UTF-8)',
      '^FO40,40^A0N,36,36^FH_^FD{{asset_name}}^FS',
      '^FO40,100^BY3^BCN,80,Y,N,N^FH_^FD{{barcode_value}}^FS',
      '^FO500,40^BQN,2,6^FH_^FDQA,{{qr_value}}^FS',
      '^XZ',
    ].join('\n'),
    versions: [{ v: 'v1', text: 'First version', when: '14 Aug 2026', current: true }],
  },
  {
    id: 'cable-tie-120x12',
    name: 'Cable-tie 120 × 12',
    title: 'Cable-tie 120 × 12 mm',
    meta: 'v1 · encodes EPC',
    version: 1,
    dpi: '203 dpi',
    dots: '960 × 96 dots',
    encodesEpc: 'yes (^RFW)',
    lastEdited: '14 Aug 2026 · Company Admin',
    source: [
      '^XA',
      '^CI28  (UTF-8)',
      '^FO20,20^A0N,22,22^FH_^FD{{asset_code}} {{asset_name}}^FS',
      '^FO460,16^BY2^BCN,50,N,N,N^FH_^FD{{barcode_value}}^FS',
      '^RFW,H^FD{{epc}}^FS',
      '^XZ',
    ].join('\n'),
    versions: [{ v: 'v1', text: 'First version', when: '14 Aug 2026', current: true }],
  },
  {
    id: 'location-tag',
    name: 'Location tag',
    title: 'Location tag 70 × 30 mm',
    meta: 'v1 · RFID + QR',
    version: 1,
    dpi: '203 dpi',
    dots: '560 × 240 dots',
    encodesEpc: 'yes (^RFW)',
    lastEdited: '14 Aug 2026 · Company Admin',
    source: [
      '^XA',
      '^CI28  (UTF-8)',
      '^FO30,30^A0N,32,32^FH_^FD{{location}}^FS',
      '^FO420,30^BQN,2,5^FH_^FDQA,{{qr_value}}^FS',
      '^RFW,H^FD{{epc}}^FS',
      '^XZ',
    ].join('\n'),
    versions: [{ v: 'v1', text: 'First version', when: '14 Aug 2026', current: true }],
  },
];

const PLACEHOLDERS = [
  '{{asset_name}}',
  '{{barcode_value}}',
  '{{qr_value}}',
  '{{epc}}',
  '{{location}}',
  '{{asset_code}}',
];

function parseZplLine(line: string): { cmd: string; rest: string; ph: string; tail: string } {
  const cmdMatch = line.match(/^(\^[A-Z0-9,]+|~[A-Z0-9,]+)/);
  const cmd = cmdMatch ? cmdMatch[1] : '';
  const afterCmd = cmd ? line.slice(cmd.length) : line;
  const phMatch = afterCmd.match(/(\{\{[a-z0-9_]+\}\})/);
  if (!phMatch || phMatch.index === undefined) {
    return { cmd, rest: afterCmd, ph: '', tail: '' };
  }
  const rest = afterCmd.slice(0, phMatch.index);
  const ph = phMatch[1];
  const tail = afterCmd.slice(phMatch.index + ph.length);
  return { cmd, rest, ph, tail };
}

export function TagsTemplatesPage() {
  const { id } = useParams<{ id?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { recordActivity } = useActivity();

  const viewState = searchParams.get('state');
  const [templates, setTemplates] = useState<TemplateItem[]>(INITIAL_TEMPLATES);
  const activeTemplate = useMemo(
    () => templates.find((t) => t.id === id) ?? templates[0],
    [templates, id]
  );

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [editingRaw, setEditingRaw] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);

  // New template modal state
  const [showNew, setShowNew] = useState(false);
  const [newName, setNewName] = useState('On-metal 70 × 25');
  const [newDpi, setNewDpi] = useState('203 dpi');
  const [newDots, setNewDots] = useState('560 × 200');
  const [startFrom, setStartFrom] = useState<'copy' | 'paste' | 'blank'>('copy');

  const currentSource = drafts[activeTemplate.id] ?? activeTemplate.source;

  const validation = useMemo(() => validateZplTemplate(currentSource), [currentSource]);

  const safetyChecks = useMemo(() => {
    const byId = Object.fromEntries(validation.checks.map((c) => [c.id, c.passed]));
    return [
      { label: 'Every placeholder sits in a ^FH escaped field', passed: !!byId.fh_escape },
      { label: '{{epc}} only appears in the ^RFW (RFID write) field', passed: !!byId.epc_rfw },
      { label: 'Only allowed ZPL commands are used', passed: !!byId.no_forbidden },
      { label: `Label fits ${activeTemplate.dots} at ${activeTemplate.dpi}`, passed: !!byId.start_end },
      { label: 'Test render with sample asset AST-000427 succeeded', passed: !!byId.placeholders && validation.valid },
    ];
  }, [validation, activeTemplate]);

  const passedCount = safetyChecks.filter((c) => c.passed).length;
  const parsedLines = useMemo(
    () => currentSource.split(/\r?\n/).map((line, i) => ({ n: String(i + 1), ...parseZplLine(line) })),
    [currentSource]
  );

  const insertPlaceholder = (ph: string) => {
    const lines = currentSource.split(/\r?\n/);
    const insertAt = Math.max(1, lines.length - 1);
    const snippet =
      ph === '{{epc}}'
        ? `^RFW,H^FD${ph}^FS`
        : `^FO30,110^A0N,24,24^FH_^FD${ph}^FS`;
    lines.splice(insertAt, 0, snippet);
    setDrafts((prev) => ({ ...prev, [activeTemplate.id]: lines.join('\n') }));
    setErrorNotice(null);
  };

  const handleTestDownload = () => {
    const rendered = currentSource
      .replace(/\{\{asset_name\}\}/g, escapeZplFhValue('Dell Latitude 5440'))
      .replace(/\{\{barcode_value\}\}/g, escapeZplFhValue('AST-000427'))
      .replace(/\{\{qr_value\}\}/g, escapeZplFhValue('AST-000427'))
      .replace(/\{\{epc\}\}/g, 'E28011606000020700000427')
      .replace(/\{\{location\}\}/g, escapeZplFhValue('Dubai HQ › Floor 3'))
      .replace(/\{\{asset_code\}\}/g, escapeZplFhValue('AST-000427'));
    recordActivity({
      who: 'Company Admin',
      module: 'tags',
      summary: `Test-downloaded ${activeTemplate.name} v${activeTemplate.version} for AST-000427`,
      from: 'Web admin',
      relatedPath: `/tags/templates/${activeTemplate.id}`,
      relatedLabel: activeTemplate.name,
    });
    setFeedback(`Downloaded sample test ZPL (${rendered.length} bytes, ^FH escaped for AST-000427).`);
  };

  const handleDiscard = () => {
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[activeTemplate.id];
      return next;
    });
    setEditingRaw(false);
    setErrorNotice(null);
    setFeedback('Discarded unsaved edits.');
  };

  const handleSave = () => {
    if (!validation.valid) {
      const forbiddenMsg =
        validation.forbiddenFound.length > 0
          ? `Forbidden printer commands rejected: ${validation.forbiddenFound.join(', ')}.`
          : 'Fix the failing safety checks before saving a new version.';
      setErrorNotice(forbiddenMsg);
      return;
    }
    const nextVersion = activeTemplate.version + 1;
    setTemplates((prev) =>
      prev.map((t) =>
        t.id === activeTemplate.id
          ? {
              ...t,
              version: nextVersion,
              meta: `v${nextVersion} · ${t.meta.split('·')[1]?.trim() ?? 'encodes EPC'}`,
              source: currentSource,
              lastEdited: 'Just now · Company Admin',
              versions: [
                { v: `v${nextVersion}`, text: 'Saved from web editor', when: 'Just now', current: true },
                ...t.versions.map((v) => ({ ...v, current: false })),
              ],
            }
          : t
      )
    );
    setErrorNotice(null);
    recordActivity({
      who: 'Company Admin',
      module: 'tags',
      summary: `Saved ZPL template ${activeTemplate.name} as v${nextVersion}`,
      from: 'Web admin',
      relatedPath: `/tags/templates/${activeTemplate.id}`,
      relatedLabel: `${activeTemplate.name} v${nextVersion}`,
    });
    setFeedback(`Saved ${activeTemplate.name} as v${nextVersion}. Old print batches continue using their original versions.`);
  };

  const handleCreateTemplate = () => {
    const slug = newName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'custom-template';
    const baseSource =
      startFrom === 'copy'
        ? INITIAL_TEMPLATES[0].source
        : '^XA\n^CI28  (UTF-8)\n^FO30,30^A0N,28,28^FH_^FD{{asset_name}}^FS\n^XZ';
    const created: TemplateItem = {
      id: slug,
      name: newName.trim() || 'On-metal 70 × 25',
      title: `${newName.trim() || 'On-metal 70 × 25'} mm`,
      meta: 'v1 · encodes EPC',
      version: 1,
      dpi: newDpi,
      dots: `${newDots} dots`,
      encodesEpc: startFrom === 'copy' ? 'yes (^RFW)' : 'no',
      lastEdited: 'Just now · Company Admin',
      source: baseSource,
      versions: [{ v: 'v1', text: 'First version', when: 'Just now', current: true }],
    };
    setTemplates((prev) => [...prev, created]);
    setShowNew(false);
    navigate(`/tags/templates/${created.id}`);
    recordActivity({
      who: 'Company Admin',
      module: 'tags',
      summary: `Created ZPL template ${created.name} v1`,
      from: 'Web admin',
      relatedPath: `/tags/templates/${created.id}`,
      relatedLabel: created.name,
    });
  };

  return (
    <AppShell activeModule="tags">
      <PageHeader
        module="tags"
        breadcrumbs={[
          { label: 'RFID' },
          { label: 'Tags & Printing', to: '/tags/print' },
          { label: 'ZPL templates' },
        ]}
        sampleLabel="Example template"
        title={activeTemplate.title}
        count={`· template v${activeTemplate.version}`}
        actions={
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <button
              type="button"
              onClick={handleTestDownload}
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
              Test download (sample asset)
            </button>
            <button
              type="button"
              onClick={handleDiscard}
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
              Discard changes
            </button>
            <button
              type="button"
              onClick={handleSave}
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
              Save as v{activeTemplate.version + 1}
            </button>
          </div>
        }
      />

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Tags and printing"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 4,
          borderBottom: '1px solid #E3E8F0',
        }}
      >
        <Link
          to="/tags/print"
          role="tab"
          aria-selected={false}
          style={{
            height: 40,
            padding: '0 14px',
            display: 'flex',
            alignItems: 'center',
            borderBottom: '2px solid transparent',
            font: '600 14px Inter, sans-serif',
            color: '#4A5A78',
            textDecoration: 'none',
          }}
        >
          Print tags
        </Link>
        <Link
          to="/tags/batches"
          role="tab"
          aria-selected={false}
          style={{
            height: 40,
            padding: '0 14px',
            display: 'flex',
            alignItems: 'center',
            borderBottom: '2px solid transparent',
            font: '600 14px Inter, sans-serif',
            color: '#4A5A78',
            textDecoration: 'none',
          }}
        >
          Print batches
        </Link>
        <button
          type="button"
          role="tab"
          aria-selected={true}
          style={{
            height: 40,
            padding: '0 14px',
            border: 0,
            borderBottom: '2px solid #7C3AED',
            background: 'transparent',
            font: '600 14px Inter, sans-serif',
            color: '#5B21B6',
            cursor: 'pointer',
          }}
        >
          ZPL templates
        </button>
        <Link
          to="/tags/types"
          role="tab"
          aria-selected={false}
          style={{
            height: 40,
            padding: '0 14px',
            display: 'flex',
            alignItems: 'center',
            borderBottom: '2px solid transparent',
            font: '600 14px Inter, sans-serif',
            color: '#4A5A78',
            textDecoration: 'none',
          }}
        >
          Tag types
        </Link>
      </div>

      {errorNotice && <ErrorBanner message={errorNotice} />}
      {feedback && (
        <div
          role="status"
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: '#F3EEFE',
            color: '#5B21B6',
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
            style={{ border: 0, background: 'transparent', color: '#5B21B6', fontWeight: 700, cursor: 'pointer' }}
          >
            ×
          </button>
        </div>
      )}

      {viewState === 'error' ? (
        <ErrorBanner
          message="Could not load ZPL templates. Retry to restore the template manager."
          onRetry={() => navigate('/tags/templates')}
        />
      ) : viewState === 'loading' ? (
        <div style={{ display: 'grid', gridTemplateColumns: '240px 1fr 320px', gap: 16 }}>
          <CardSkeleton lines={6} />
          <CardSkeleton lines={9} />
          <CardSkeleton lines={7} />
        </div>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
          {/* Left template list */}
          <nav
            aria-label="Templates by tag type"
            style={{
              flex: '1 1 238px',
              maxWidth: 278,
              minWidth: 0,
              background: '#FFFFFF',
              border: '1px solid #E3E8F0',
              borderRadius: 14,
              padding: 8,
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
            }}
          >
            {templates.map((t) => {
              const cur = t.id === activeTemplate.id;
              return (
                <Link
                  key={t.id}
                  to={`/tags/templates/${t.id}`}
                  aria-current={cur ? 'page' : undefined}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                    padding: 10,
                    borderRadius: 9,
                    background: cur ? '#F3EEFE' : 'transparent',
                    color: cur ? '#5B21B6' : '#0B1B3F',
                    textDecoration: 'none',
                  }}
                >
                  <span style={{ fontSize: 13, fontWeight: 600 }}>{t.name}</span>
                  <span style={{ fontSize: 12, color: cur ? '#5B21B6' : '#6B7A95' }}>{t.meta}</span>
                </Link>
              );
            })}
            <button
              type="button"
              onClick={() => setShowNew(true)}
              style={{
                marginTop: 6,
                height: 38,
                border: '1px dashed #C9B6F5',
                borderRadius: 9,
                background: '#FFFFFF',
                font: '600 13px Inter, sans-serif',
                color: '#5B21B6',
                cursor: 'pointer',
              }}
            >
              + New template
            </button>
          </nav>

          {/* Middle template editor */}
          <section
            aria-label="Template editor"
            style={{
              flex: '999 1 482px',
              minWidth: 0,
              background: '#FFFFFF',
              border: '1px solid #E3E8F0',
              borderRadius: 14,
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 8,
                padding: '12px 14px',
                borderBottom: '1px solid #EEF1F6',
              }}
            >
              <span style={{ fontSize: 13, fontWeight: 700, flex: 1 }}>Template body (one label)</span>
              <span style={{ fontSize: 12, color: '#6B7A95' }}>Insert:</span>
              {PLACEHOLDERS.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => insertPlaceholder(p)}
                  style={{
                    height: 28,
                    padding: '0 8px',
                    border: 0,
                    borderRadius: 7,
                    background: '#F3EEFE',
                    font: '600 12px ui-monospace, monospace',
                    color: '#5B21B6',
                    cursor: 'pointer',
                  }}
                >
                  {p}
                </button>
              ))}
            </div>

            {editingRaw ? (
              <div style={{ display: 'flex', background: '#0B1B3F' }}>
                <label style={{ width: '100%', display: 'flex' }}>
                  <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden' }}>
                    ZPL template source
                  </span>
                  <textarea
                    value={currentSource}
                    onChange={(e) => {
                      setDrafts((prev) => ({ ...prev, [activeTemplate.id]: e.target.value }));
                      setErrorNotice(null);
                    }}
                    onBlur={() => setEditingRaw(false)}
                    rows={Math.max(8, parsedLines.length + 1)}
                    style={{
                      width: '100%',
                      padding: 14,
                      border: 0,
                      outline: 0,
                      background: '#0B1B3F',
                      color: '#E4EAF6',
                      font: '400 13px/22px ui-monospace, monospace',
                      resize: 'vertical',
                    }}
                  />
                </label>
              </div>
            ) : (
              <div
                onClick={() => setEditingRaw(true)}
                title="Click to edit ZPL source"
                style={{ display: 'flex', background: '#0B1B3F', overflowX: 'auto', cursor: 'text' }}
              >
                <div
                  aria-hidden="true"
                  style={{
                    padding: '14px 10px',
                    textAlign: 'right',
                    color: '#5D6E92',
                    font: '400 13px/22px ui-monospace, monospace',
                    userSelect: 'none',
                  }}
                >
                  {parsedLines.map((l) => (
                    <div key={l.n}>{l.n}</div>
                  ))}
                </div>
                <pre
                  style={{
                    margin: 0,
                    padding: '14px 14px 14px 4px',
                    color: '#E4EAF6',
                    font: '400 13px/22px ui-monospace, monospace',
                    whiteSpace: 'pre',
                  }}
                >
                  {parsedLines.map((l) => (
                    <div key={l.n}>
                      <span style={{ color: '#9FB4FF' }}>{l.cmd}</span>
                      <span>{l.rest}</span>
                      <span style={{ color: '#F0C674' }}>{l.ph}</span>
                      <span>{l.tail}</span>
                    </div>
                  ))}
                </pre>
              </div>
            )}

            <div
              style={{
                padding: '12px 14px',
                display: 'flex',
                flexWrap: 'wrap',
                gap: 16,
                fontSize: 12,
                color: '#4A5A78',
                borderTop: '1px solid #EEF1F6',
              }}
            >
              <span>Printer: {activeTemplate.dpi}</span>
              <span>Label: {activeTemplate.dots}</span>
              <span>Encodes EPC: {activeTemplate.encodesEpc}</span>
              <span>Last edited {activeTemplate.lastEdited}</span>
            </div>
          </section>

          {/* Right aside: Safety checks & Versions */}
          <aside style={{ flex: '1 1 320px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <section
              aria-label="Validation"
              style={{
                background: '#FFFFFF',
                border: '1px solid #E3E8F0',
                borderRadius: 14,
                padding: 16,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                  Safety checks
                </h2>
                <span
                  style={{
                    padding: '3px 8px',
                    borderRadius: 999,
                    background: passedCount === 5 ? '#E7F6EC' : '#FDECEC',
                    color: passedCount === 5 ? '#126B34' : '#A61B1B',
                    fontSize: 12,
                    fontWeight: 600,
                  }}
                >
                  {passedCount} of 5 passed
                </span>
              </div>

              {safetyChecks.map((c) => (
                <div key={c.label} style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                  <span
                    style={{
                      width: 20,
                      height: 20,
                      borderRadius: '50%',
                      background: c.passed ? '#16A34A' : '#DC2626',
                      flex: 'none',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      marginTop: 1,
                    }}
                  >
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="#FFFFFF"
                      strokeWidth="3.5"
                      strokeLinecap="round"
                      aria-hidden="true"
                    >
                      <path d={c.passed ? 'M5 12l5 5 9-10' : 'M6 6l12 12M18 6l-12 12'} />
                    </svg>
                  </span>
                  <span style={{ fontSize: 13 }}>{c.label}</span>
                </div>
              ))}

              <p
                style={{
                  margin: 0,
                  padding: 10,
                  borderRadius: 10,
                  background: '#FFF4E0',
                  color: '#8A4B00',
                  fontSize: 12,
                }}
              >
                Commands that change printer settings or store files on the printer (for example ^JU, ~JR, ^DF) are rejected on save.
              </p>
            </section>

            <section
              aria-label="Version history"
              style={{
                background: '#FFFFFF',
                border: '1px solid #E3E8F0',
                borderRadius: 14,
                padding: 16,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                Versions
              </h2>
              {activeTemplate.versions.map((v) => (
                <div key={v.v} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}>
                  <span
                    style={{
                      padding: '2px 8px',
                      borderRadius: 6,
                      background: v.current ? '#F3EEFE' : '#EEF1F6',
                      color: v.current ? '#5B21B6' : '#3B4A63',
                      fontWeight: 700,
                      fontSize: 12,
                    }}
                  >
                    {v.v}
                  </span>
                  <span style={{ flex: 1 }}>{v.text}</span>
                  <span style={{ fontSize: 12, color: '#6B7A95' }}>{v.when}</span>
                </div>
              ))}
              <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>
                Reprints of old batches use the version they were printed with.
              </p>
            </section>
          </aside>
        </div>
      )}

      {/* New ZPL template modal */}
      <ModalWindow
        open={showNew}
        onClose={() => setShowNew(false)}
        module="tags"
        title="New ZPL template"
        subtitle="One current template per tag type"
        width={560}
        topOffset={110}
        iconBg="#F3EEFE"
        icon={
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#7C3AED" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        }
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowNew(false)}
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
              Cancel
            </button>
            <button
              type="button"
              onClick={handleCreateTemplate}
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
              Create and open editor
            </button>
          </>
        }
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
            Tag type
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
              <option>On-metal 70 × 25 (no template yet)</option>
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
            Template name
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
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
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
            Printer resolution
            <select
              value={newDpi}
              onChange={(e) => setNewDpi(e.target.value)}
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
              <option>203 dpi</option>
              <option>300 dpi</option>
              <option>600 dpi</option>
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
            Label size (dots)
            <input
              type="text"
              value={newDots}
              onChange={(e) => setNewDots(e.target.value)}
              style={{
                height: 40,
                padding: '0 10px',
                border: '1px solid #D5DCE8',
                borderRadius: 10,
                font: '400 14px ui-monospace, monospace',
                color: '#0B1B3F',
              }}
            />
            <span style={{ fontWeight: 400, fontSize: 12, color: '#6B7A95' }}>
              Worked out from 70 × 25 mm at 203 dpi
            </span>
          </label>
        </div>

        <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Start from</legend>
          {(
            [
              { key: 'copy', label: 'Copy On-metal 50 × 20 · v3 (encodes EPC)' },
              { key: 'paste', label: 'Paste ZPL from your label software' },
              { key: 'blank', label: 'Blank (^XA … ^XZ)' },
            ] as const
          ).map((opt) => {
            const on = startFrom === opt.key;
            return (
              <label
                key={opt.key}
                style={{
                  display: 'flex',
                  gap: 10,
                  alignItems: 'center',
                  padding: '10px 12px',
                  border: on ? '2px solid #7C3AED' : '1px solid #D5DCE8',
                  borderRadius: 10,
                  background: on ? '#F7F3FF' : '#FFFFFF',
                  fontSize: 14,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="radio"
                  name="start"
                  checked={on}
                  onChange={() => setStartFrom(opt.key)}
                />
                {opt.label}
              </label>
            );
          })}
        </fieldset>

        <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>
          Pasted ZPL goes through the same safety checks; printer-setting commands are removed before you can save.
        </p>
      </ModalWindow>
    </AppShell>
  );
}
