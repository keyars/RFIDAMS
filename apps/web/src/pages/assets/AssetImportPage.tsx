import { useState } from 'react';
import { Link } from 'react-router-dom';
import { SHOW_SAMPLE_DATA_BADGE } from '../../config/modules';
import { useJobs } from '../../context/JobsContext';
import { useActivity } from '../../context/ActivityContext';
import {
  createShortLivedDownload,
  toSafeCsvRow,
} from '../../services/security';
import { AppShell } from '../../components/shell/AppShell';
import { UiIcon } from '../../components/icons/Icons';

const STEPS = [
  { name: 'Upload file', sub: 'assets_dubai_floor3.xlsx', mark: '✓', dot: '#16A34A', bg: '#FFFFFF', border: '#E3E8F0', fg: '#0B1B3F' },
  { name: 'Map columns', sub: '14 of 14 mapped', mark: '✓', dot: '#16A34A', bg: '#FFFFFF', border: '#E3E8F0', fg: '#0B1B3F' },
  { name: 'Check rows', sub: 'Dry run · review below', mark: '3', dot: '#0284C7', bg: '#EAF5FC', border: '#9CCDEB', fg: '#0B1B3F' },
  { name: 'Import', sub: 'Background job', mark: '4', dot: '#B4BED0', bg: '#FFFFFF', border: '#E3E8F0', fg: '#6B7A95' },
];

const PROBLEMS = [
  { row: '214', col: 'Category', val: 'IT Equipments', msg: 'No category with this name. Did you mean "IT equipment"?', res: 'Skipped', bg: '#FDECEC', fg: '#A61B1B' },
  { row: '1,077', col: 'Location code', val: 'DXB-TA-F3-ITS', msg: 'Location code not found', res: 'Skipped', bg: '#FDECEC', fg: '#A61B1B' },
  { row: '1,078', col: 'Location code', val: 'DXB-TA-F3-ITS', msg: 'Location code not found', res: 'Skipped', bg: '#FDECEC', fg: '#A61B1B' },
  { row: '2,340', col: 'Serial number', val: 'DL7450-8KQ2', msg: 'Serial already used by AST-000412', res: 'Needs your choice', bg: '#F1ECFE', fg: '#5B21B6' },
  { row: '4,812', col: 'Cost', val: '5,850 AED', msg: 'Text in a number column; read as 5850.00', res: 'Imported with warning', bg: '#FFF4E0', fg: '#8A4B00' },
  { row: '6,005', col: 'RAM (GB)', val: '(blank)', msg: 'Required field for IT equipment is empty', res: 'Skipped', bg: '#FDECEC', fg: '#A61B1B' },
  { row: '9,931', col: 'Asset name', val: '=HYPERLINK("http…")', msg: 'Starts with = ; stored as plain text, never run', res: 'Imported with warning', bg: '#FFF4E0', fg: '#8A4B00' },
];

const MAPPING = [
  { from: 'Asset Description', to: 'Asset name' },
  { from: 'Cat', to: 'Category' },
  { from: 'Sub Cat', to: 'Sub-category' },
  { from: 'Loc Code', to: 'Location (by code)' },
  { from: 'Serial No', to: 'Serial number' },
  { from: 'Purchase Value', to: 'Cost' },
];

export function AssetImportPage() {
  const { enqueueJob } = useJobs();
  const { recordActivity } = useActivity();
  const [skipErrors, setSkipErrors] = useState(true);
  const [updateExisting, setUpdateExisting] = useState(false);
  const [queueTagging, setQueueTagging] = useState(true);
  const [started, setStarted] = useState(false);

  function handleDownloadErrorFile() {
    const header = toSafeCsvRow(['Row', 'Column', 'Value in file', 'Problem', 'Result']);
    const lines = PROBLEMS.map((p) =>
      toSafeCsvRow([p.row, p.col, p.val, p.msg, p.res]),
    );
    const dl = createShortLivedDownload(
      'assets_dubai_floor3_errors.csv',
      [header, ...lines].join('\n'),
      'text/csv;charset=utf-8',
    );
    const a = document.createElement('a');
    a.href = dl.url;
    a.download = dl.filename;
    a.click();
  }

  function handleStartImport() {
    setStarted(true);
    enqueueJob({
      title: 'Import 12,289 assets · assets_dubai_floor3.xlsx',
      kind: 'import',
      status: 'running',
      progress: 12,
      detail: `${skipErrors ? 'Skipping errors' : 'Strict mode'} · ${queueTagging ? 'Queued for handheld tagging' : 'Not queued'}`,
    });
    recordActivity({
      who: 'Company Admin',
      module: 'assets',
      summary: 'Started bulk import of 12,289 assets from assets_dubai_floor3.xlsx',
      from: '127.0.0.1',
    });
  }

  return (
    <AppShell activeModule="assets">
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <span style={{ width: 44, height: 44, borderRadius: 'var(--r-lg)', background: 'var(--m-assets)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <UiIcon name="download" size={24} color="#FFFFFF" />
          </span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <nav aria-label="Breadcrumb" style={{ display: 'flex', gap: 5, fontSize: 12, color: 'var(--c-text-muted)' }}>
              <Link to="/assets">Assets</Link>
              <span aria-hidden="true">/</span>
              <span>Import</span>
              {SHOW_SAMPLE_DATA_BADGE && (
                <>
                  <span aria-hidden="true">·</span>
                  <span style={{ color: 'var(--c-warning-fg)', fontWeight: 600 }}>Sample data</span>
                </>
              )}
            </nav>
            <h1 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 24, fontWeight: 800 }}>
              Import assets
            </h1>
          </div>
        </div>
        <button
          type="button"
          style={{
            height: 40,
            padding: '0 14px',
            border: '1px solid var(--c-border-input)',
            borderRadius: 'var(--r-md)',
            background: 'var(--c-card)',
            font: '600 14px var(--font-body)',
            color: 'var(--c-text)',
          }}
        >
          Download Excel template
        </button>
      </div>

      <ol
        aria-label="Import steps"
        style={{
          margin: 0,
          padding: 0,
          listStyle: 'none',
          display: 'grid',
          gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
          gap: 8,
        }}
      >
        {STEPS.map((st) => (
          <li
            key={st.name}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '12px 14px',
              borderRadius: 'var(--r-lg)',
              background: st.bg,
              border: `1px solid ${st.border}`,
            }}
          >
            <span
              style={{
                width: 26,
                height: 26,
                borderRadius: '50%',
                background: st.dot,
                color: '#FFFFFF',
                fontSize: 12,
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flex: 'none',
              }}
            >
              {st.mark}
            </span>
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: st.fg }}>{st.name}</span>
              <span style={{ fontSize: 12, color: 'var(--c-text-faint)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {st.sub}
              </span>
            </div>
          </li>
        ))}
      </ol>

      <section
        style={{
          background: 'var(--c-card)',
          border: '1px solid var(--c-border)',
          borderRadius: 'var(--r-card)',
          padding: 18,
          display: 'flex',
          flexWrap: 'wrap',
          gap: 16,
          alignItems: 'center',
        }}
      >
        <div style={{ flex: '1 1 260px', display: 'flex', flexDirection: 'column', gap: 4 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--c-text-faint)' }}>
            Dry run finished · nothing saved yet
          </span>
          <span style={{ fontFamily: 'var(--font-heading)', fontSize: 18, fontWeight: 800 }}>
            assets_dubai_floor3.xlsx
          </span>
          <span style={{ fontSize: 13, color: 'var(--c-text-muted)' }}>
            12,400 rows · 14 columns mapped · 2.1 MB
          </span>
        </div>
        <div style={{ flex: '2 1 420px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10 }}>
          <div style={{ padding: 12, borderRadius: 'var(--r-lg)', background: '#EAF7EF' }}>
            <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#126B34' }}>Ready to import</span>
            <span style={{ fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 800 }}>12,289</span>
          </div>
          <div style={{ padding: 12, borderRadius: 'var(--r-lg)', background: '#FFF4E0' }}>
            <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#8A4B00' }}>With warnings (included)</span>
            <span style={{ fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 800 }}>16</span>
          </div>
          <div style={{ padding: 12, borderRadius: 'var(--r-lg)', background: '#FDEEEE' }}>
            <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#A61B1B' }}>Errors (skipped)</span>
            <span style={{ fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 800 }}>88</span>
          </div>
          <div style={{ padding: 12, borderRadius: 'var(--r-lg)', background: '#F7F9FC' }}>
            <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#4A5A78' }}>Duplicates (your choice)</span>
            <span style={{ fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 800 }}>23</span>
          </div>
        </div>
      </section>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
        <section
          aria-label="Problems found"
          style={{
            flex: '999 1 600px',
            minWidth: 0,
            background: 'var(--c-card)',
            border: '1px solid var(--c-border)',
            borderRadius: 'var(--r-card)',
            overflow: 'hidden',
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: '14px 16px' }}>
            <h2 style={{ margin: 0, flex: 1, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>
              Rows that need attention
            </h2>
            <button
              type="button"
              onClick={handleDownloadErrorFile}
              style={{
                height: 34,
                padding: '0 12px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-btn-sm)',
                background: 'var(--c-card)',
                font: '600 13px var(--font-body)',
                color: 'var(--c-text)',
              }}
            >
              Download error file (.xlsx)
            </button>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', minWidth: 640, borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: 'var(--c-subtle)', textAlign: 'left', color: 'var(--c-text-muted)' }}>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Row</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Column</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Value in file</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Problem</th>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Result</th>
                </tr>
              </thead>
              <tbody>
                {PROBLEMS.map((p) => (
                  <tr key={`${p.row}-${p.col}`} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                    <td className="tabular-nums" style={{ padding: '10px 16px', color: 'var(--c-text-muted)' }}>{p.row}</td>
                    <td style={{ padding: '10px 12px', fontWeight: 600 }}>{p.col}</td>
                    <td className="mono" style={{ padding: '10px 12px', fontSize: 12, color: 'var(--c-text-2)' }}>{p.val}</td>
                    <td style={{ padding: '10px 12px' }}>{p.msg}</td>
                    <td style={{ padding: '10px 16px' }}>
                      <span style={{ padding: '3px 8px', borderRadius: 'var(--r-pill)', background: p.bg, color: p.fg, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>
                        {p.res}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <aside style={{ flex: '1 1 320px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <section
            aria-label="Column mapping"
            style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>Column mapping</h2>
              <button type="button" style={{ border: 0, background: 'transparent', padding: 0, font: '600 13px var(--font-body)', color: 'var(--c-primary)' }}>
                Edit
              </button>
            </div>
            {MAPPING.map((m) => (
              <div key={m.from} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                <span className="mono" style={{ flex: 1, fontSize: 12, color: 'var(--c-text-muted)' }}>{m.from}</span>
                <span style={{ color: 'var(--c-text-disabled)' }}>→</span>
                <span style={{ flex: 1, fontWeight: 600 }}>{m.to}</span>
              </div>
            ))}
            <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>
              + 8 more columns · saved as mapping &quot;Dubai format&quot;
            </span>
          </section>

          <section style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 'var(--r-card)', padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16, fontWeight: 700 }}>Import options</h2>
            <label style={{ display: 'flex', gap: 10, fontSize: 13 }}>
              <input type="checkbox" checked={skipErrors} onChange={(e) => setSkipErrors(e.target.checked)} />
              Skip rows with errors and import the rest
            </label>
            <label style={{ display: 'flex', gap: 10, fontSize: 13 }}>
              <input type="checkbox" checked={updateExisting} onChange={(e) => setUpdateExisting(e.target.checked)} />
              Update existing assets when the asset code matches
            </label>
            <label style={{ display: 'flex', gap: 10, fontSize: 13 }}>
              <input type="checkbox" checked={queueTagging} onChange={(e) => setQueueTagging(e.target.checked)} />
              Queue imported assets for tagging
            </label>
            <button
              type="button"
              disabled={started}
              onClick={handleStartImport}
              style={{
                height: 46,
                border: 0,
                borderRadius: 'var(--r-lg)',
                background: 'var(--c-primary)',
                font: '600 15px var(--font-body)',
                color: '#FFFFFF',
              }}
            >
              {started ? 'Import queued in background…' : 'Import 12,289 assets'}
            </button>
            <p style={{ margin: 0, fontSize: 12, color: 'var(--c-text-faint)' }}>
              Runs in the background; you&apos;ll see progress in the job tray and get a notification when it&apos;s done. Formulas in the file are never run.
            </p>
          </section>
        </aside>
      </div>
    </AppShell>
  );
}
