import { useCallback, useEffect, useState } from 'react';
import { useJobs } from '../../context/JobsContext';
import { apiFetch, SessionExpiredError } from '../../lib/apiClient';
import { createShortLivedDownload, toSafeCsvRow } from '../../services/security';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { Button } from '../../components/primitives/Button';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import {
  formatShortDate,
  type ImportBatchSummary,
  type ImportCommitResponse,
  type ImportPreviewResponse,
} from './assetsApi';

type WizardStep = 1 | 2 | 3 | 4;

const TARGET_FIELD_LABELS: Array<{ key: string; label: string; required?: boolean }> = [
  { key: 'assetCode', label: 'Asset Code' },
  { key: 'name', label: 'Asset Name', required: true },
  { key: 'category', label: 'Category', required: true },
  { key: 'subCategory', label: 'Sub-Category' },
  { key: 'locationCode', label: 'Location Code', required: true },
  { key: 'serialNumber', label: 'Serial Number' },
  { key: 'manufacturer', label: 'Manufacturer' },
  { key: 'model', label: 'Model' },
  { key: 'vendor', label: 'Vendor' },
  { key: 'cost', label: 'Cost' },
  { key: 'purchaseDate', label: 'Purchase Date' },
  { key: 'warrantyEnd', label: 'Warranty End' },
  { key: 'condition', label: 'Condition' },
  { key: 'description', label: 'Description' },
];

function formatCountdown(seconds: number): string {
  if (seconds <= 0) return 'Expired';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (hrs > 0) return `${hrs}h ${mins}m left`;
  return `${Math.max(1, mins)}m left`;
}

export function AssetImportPage() {
  const { enqueueJob } = useJobs();

  const [step, setStep] = useState<WizardStep>(1);
  const [fileName, setFileName] = useState('');
  const [csvText, setCsvText] = useState('');
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});

  const [skipErrors, setSkipErrors] = useState(true);
  const [updateExisting, setUpdateExisting] = useState(false);
  const [queueTagging, setQueueTagging] = useState(true);
  const [revertWindowMinutes, setRevertWindowMinutes] = useState(24 * 60);

  const [preview, setPreview] = useState<ImportPreviewResponse | null>(null);
  const [committed, setCommitted] = useState<ImportCommitResponse | null>(null);
  const [batches, setBatches] = useState<ImportBatchSummary[]>([]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  // Revert modal state
  const [revertTarget, setRevertTarget] = useState<ImportBatchSummary | { id: string; fileName: string; importedCount: number } | null>(null);
  const [revertKeyInput, setRevertKeyInput] = useState('');
  const [revertReason, setRevertReason] = useState('');
  const [revertError, setRevertError] = useState<string | null>(null);
  const [reverting, setReverting] = useState(false);

  const loadBatches = useCallback(async () => {
    try {
      const res = await apiFetch('/api/assets/import/batches');
      if (!res.ok) return;
      const body = (await res.json()) as { batches: ImportBatchSummary[] };
      setBatches(body.batches ?? []);
    } catch {
      // Handled by apiFetch if session expired
    }
  }, []);

  useEffect(() => {
    void loadBatches();
  }, [loadBatches]);

  async function handleDownloadTemplate() {
    setError(null);
    try {
      const res = await apiFetch('/api/assets/import/template');
      if (!res.ok) throw new Error('Could not download sample template.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'rfidams-asset-import-template.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
      setToast('Downloaded sample CSV template populated with your company codes.');
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    }
  }

  async function runPreview(
    nextFileName: string,
    nextCsvText: string,
    customMapping?: Record<string, string>,
    targetStep: WizardStep = 3,
  ) {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/assets/import/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: nextFileName,
          csvText: nextCsvText,
          mapping: customMapping,
          options: { skipErrors, updateExisting, queueTagging },
        }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to validate CSV.');
      }
      const body = (await res.json()) as ImportPreviewResponse;
      setFileName(nextFileName);
      setCsvText(nextCsvText);
      setHeaders(body.headers);
      setMapping(body.mapping);
      setPreview(body);
      setStep(targetStep);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleFileSelected(file: File | null) {
    if (!file) return;
    try {
      const text = await file.text();
      await runPreview(file.name, text, undefined, 2);
    } catch (err) {
      setError((err as Error).message || 'Could not read the selected CSV file.');
    }
  }

  async function handleLoadSampleIntoWizard() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/assets/import/template');
      if (!res.ok) throw new Error('Could not load sample template.');
      const text = await res.text();
      await runPreview('rfidams-asset-import-template.csv', text, undefined, 2);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
      setBusy(false);
    }
  }

  async function handleConfirmCommit() {
    if (!preview || !preview.canCommit || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch('/api/assets/import/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName,
          csvText,
          mapping,
          options: { skipErrors, updateExisting, queueTagging },
          revertWindowMinutes,
        }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to commit import.');
      }
      const body = (await res.json()) as ImportCommitResponse;
      setCommitted(body);
      setStep(4);
      setCopiedKey(false);
      enqueueJob({
        title: `Imported ${body.importedCount} assets · ${body.fileName}`,
        kind: 'import',
        status: 'ready',
        progress: 100,
        detail: `Revert key active until ${formatShortDate(body.revertExpiresAt)}`,
      });
      await loadBatches();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function handleDownloadErrorReport() {
    if (!preview || preview.problems.length === 0) return;
    const header = toSafeCsvRow(['Row', 'Column', 'Value', 'Severity', 'Message', 'Resolution']);
    const lines = preview.problems.map((p) =>
      toSafeCsvRow([p.row, p.column, p.value, p.severity, p.message, p.resolution]),
    );
    const dl = createShortLivedDownload(
      `${fileName.replace(/\.csv$/i, '')}_validation_report.csv`,
      [header, ...lines].join('\n'),
      'text/csv;charset=utf-8',
    );
    const a = document.createElement('a');
    a.href = dl.url;
    a.download = dl.filename;
    a.click();
  }

  async function handleConfirmRevert() {
    if (!revertTarget || reverting || !revertKeyInput.trim()) return;
    setReverting(true);
    setRevertError(null);
    try {
      const res = await apiFetch(`/api/assets/import/${revertTarget.id}/revert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          revertKey: revertKeyInput.trim(),
          reason: revertReason.trim() || undefined,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; revertedCount?: number };
      if (!res.ok) {
        setRevertError(body.error || 'Could not revert import batch.');
        return;
      }
      const revertedBatchId = revertTarget.id;
      const revertedFileName = revertTarget.fileName;
      setRevertTarget(null);
      setRevertKeyInput('');
      setRevertReason('');
      if (committed?.batchId === revertedBatchId) {
        setCommitted(null);
        setStep(1);
      }
      setToast(`Reverted import "${revertedFileName}" — removed ${body.revertedCount ?? 0} imported asset(s).`);
      await loadBatches();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setRevertError((err as Error).message);
    } finally {
      setReverting(false);
    }
  }

  const stepItems = [
    { n: 1, title: 'Upload CSV', sub: fileName || 'Choose or load template' },
    { n: 2, title: 'Map columns', sub: headers.length > 0 ? `${headers.length} columns detected` : 'Match headers' },
    { n: 3, title: 'Preview & confirm', sub: preview ? `${preview.validCount + preview.warningCount} ready · ${preview.errorCount} errors` : 'Dry run before commit' },
    { n: 4, title: 'Commit & Revert key', sub: committed ? `${committed.importedCount} imported` : 'Saves to database' },
  ];

  return (
    <AppShell activeModule="assets">
      <PageHeader
        module="assets"
        breadcrumbs={[
          { label: 'Assets', to: '/assets' },
          { label: 'Import' },
        ]}
        title="Import assets"
        hideSampleLabel
        actions={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button variant="secondary" onClick={() => void handleDownloadTemplate()}>
              Download sample template (.csv)
            </Button>
            <Button to="/assets" variant="secondary">
              Back to assets
            </Button>
          </div>
        }
      />

      {toast && (
        <div
          role="status"
          style={{
            padding: '10px 14px',
            borderRadius: 'var(--r-md)',
            background: 'var(--c-success-bg)',
            color: 'var(--c-success-fg)',
            fontSize: 13,
            fontWeight: 600,
          }}
        >
          {toast}
        </div>
      )}

      {error && <ErrorBanner message={error} />}

      {/* 4-Step Progress Bar */}
      <ol
        style={{
          listStyle: 'none',
          margin: 0,
          padding: 0,
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: 10,
        }}
      >
        {stepItems.map((s) => {
          const done = step > s.n;
          const active = step === s.n;
          return (
            <li
              key={s.n}
              style={{
                padding: '12px 14px',
                borderRadius: 'var(--r-card)',
                background: active ? 'var(--c-primary-tint)' : 'var(--c-card)',
                border: active ? '1px solid var(--c-primary)' : '1px solid var(--c-border)',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
              }}
            >
              <span
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: '50%',
                  background: done ? '#16A34A' : active ? 'var(--c-primary)' : '#CBD5E1',
                  color: '#FFFFFF',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 12,
                  fontWeight: 800,
                  flex: 'none',
                }}
              >
                {done ? '✓' : s.n}
              </span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{s.title}</div>
                <div style={{ fontSize: 11, color: 'var(--c-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {s.sub}
                </div>
              </div>
            </li>
          );
        })}
      </ol>

      {/* STEP 1: Upload CSV */}
      {step === 1 && (
        <section
          style={{
            background: 'var(--c-card)',
            border: '1px solid var(--c-border)',
            borderRadius: 'var(--r-card)',
            padding: 28,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 14,
            textAlign: 'center',
          }}
        >
          <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 18 }}>
            Upload your Assets CSV file
          </h2>
          <p style={{ margin: 0, maxWidth: 520, fontSize: 13, color: 'var(--c-text-muted)' }}>
            Every import runs a full database dry-run preview before anything is written. Once committed, you
            receive a one-time Revert Key to undo the batch within the revert window.
          </p>
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              height: 44,
              padding: '0 20px',
              borderRadius: 'var(--r-md)',
              background: 'var(--c-primary)',
              color: '#FFFFFF',
              fontSize: 14,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {busy ? 'Reading file…' : 'Choose CSV file'}
            <input
              type="file"
              accept=".csv,text/csv"
              disabled={busy}
              onChange={(e) => {
                void handleFileSelected(e.target.files?.[0] ?? null);
                e.currentTarget.value = '';
              }}
              style={{ display: 'none' }}
            />
          </label>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
            <Button variant="secondary" disabled={busy} onClick={() => void handleDownloadTemplate()}>
              Download sample template (.csv)
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => void handleLoadSampleIntoWizard()}>
              Load sample CSV directly into preview
            </Button>
          </div>
        </section>
      )}

      {/* STEP 2: Map Columns & Import Options */}
      {step === 2 && (
        <section
          style={{
            background: 'var(--c-card)',
            border: '1px solid var(--c-border)',
            borderRadius: 'var(--r-card)',
            padding: 20,
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div>
              <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16 }}>
                Map CSV columns ({fileName})
              </h2>
              <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--c-text-muted)' }}>
                Confirm how columns in your file map to RFIDAMS asset fields before running the dry-run preview.
              </p>
            </div>
            <Button variant="secondary" onClick={() => setStep(1)}>
              ← Choose different file
            </Button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
            {TARGET_FIELD_LABELS.map((f) => (
              <label key={f.key} style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                <span>
                  {f.label} {f.required ? <span style={{ color: 'var(--c-danger)' }}>*</span> : null}
                </span>
                <select
                  value={mapping[f.key] ?? ''}
                  onChange={(e) => setMapping((prev) => ({ ...prev, [f.key]: e.target.value }))}
                  style={{
                    height: 36,
                    padding: '0 10px',
                    borderRadius: 'var(--r-md)',
                    border: '1px solid var(--c-border-input)',
                    background: 'var(--c-card)',
                    fontSize: 13,
                  }}
                >
                  <option value="">— Ignore / Not mapped —</option>
                  {headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>

          <div
            style={{
              padding: 14,
              borderRadius: 'var(--r-md)',
              background: 'var(--c-subtle)',
              display: 'flex',
              flexWrap: 'wrap',
              gap: 18,
              alignItems: 'center',
            }}
          >
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600 }}>
              <input type="checkbox" checked={skipErrors} onChange={(e) => setSkipErrors(e.target.checked)} />
              Skip rows with errors
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600 }}>
              <input type="checkbox" checked={updateExisting} onChange={(e) => setUpdateExisting(e.target.checked)} />
              Update existing assets matching Asset Code
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600 }}>
              <input type="checkbox" checked={queueTagging} onChange={(e) => setQueueTagging(e.target.checked)} />
              Queue new assets for handheld tagging
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600 }}>
              Revert window:
              <select
                value={revertWindowMinutes}
                onChange={(e) => setRevertWindowMinutes(Number(e.target.value))}
                style={{
                  height: 32,
                  padding: '0 8px',
                  borderRadius: 'var(--r-sm)',
                  border: '1px solid var(--c-border-input)',
                  background: 'var(--c-card)',
                  fontSize: 13,
                }}
              >
                <option value={60}>1 hour</option>
                <option value={360}>6 hours</option>
                <option value={1440}>24 hours (Recommended)</option>
                <option value={4320}>72 hours</option>
              </select>
            </label>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => void runPreview(fileName, csvText, mapping, 3)}
            >
              {busy ? 'Validating against database…' : 'Preview & validate rows →'}
            </Button>
          </div>
        </section>
      )}

      {/* STEP 3: Dry-Run Preview & Explicit Confirmation Before Commit */}
      {step === 3 && preview && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div
            style={{
              padding: '12px 16px',
              borderRadius: 'var(--r-card)',
              background: '#EAF5FC',
              border: '1px solid #9CCDEB',
              color: '#035C8F',
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            Preview only — no assets have been saved to the database yet. Review every row below and click
            &ldquo;Confirm &amp; commit import&rdquo; when ready.
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
            {[
              { label: 'Total rows in file', value: preview.totalRows, color: 'var(--c-text)' },
              { label: 'Valid rows', value: preview.validCount, color: '#126B34' },
              { label: 'Warnings (will import)', value: preview.warningCount, color: '#8A4B00' },
              { label: 'Errors (skipped)', value: preview.errorCount, color: '#A61B1B' },
            ].map((k) => (
              <div
                key={k.label}
                style={{
                  background: 'var(--c-card)',
                  border: '1px solid var(--c-border)',
                  borderRadius: 'var(--r-card)',
                  padding: 14,
                }}
              >
                <div style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>{k.label}</div>
                <div style={{ fontFamily: 'var(--font-heading)', fontSize: 24, fontWeight: 800, color: k.color }}>
                  {k.value.toLocaleString('en-US')}
                </div>
              </div>
            ))}
          </div>

          {preview.problems.length > 0 && (
            <div
              style={{
                background: 'var(--c-card)',
                border: '1px solid var(--c-border)',
                borderRadius: 'var(--r-card)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  padding: '12px 16px',
                  borderBottom: '1px solid var(--c-border)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 15 }}>
                  Validation issues &amp; warnings ({preview.problems.length})
                </h2>
                <Button variant="secondary" onClick={handleDownloadErrorReport}>
                  Download issue report (.csv)
                </Button>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead>
                    <tr style={{ background: 'var(--c-subtle)', textAlign: 'left' }}>
                      <th style={{ padding: '8px 12px' }}>Row</th>
                      <th style={{ padding: '8px 12px' }}>Column</th>
                      <th style={{ padding: '8px 12px' }}>Value</th>
                      <th style={{ padding: '8px 12px' }}>Problem</th>
                      <th style={{ padding: '8px 12px' }}>Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.problems.map((p, idx) => (
                      <tr key={idx} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                        <td style={{ padding: '8px 12px', fontWeight: 700 }}>{p.row}</td>
                        <td style={{ padding: '8px 12px' }}>{p.column}</td>
                        <td style={{ padding: '8px 12px', fontFamily: 'monospace', fontSize: 12 }}>{p.value}</td>
                        <td style={{ padding: '8px 12px' }}>{p.message}</td>
                        <td style={{ padding: '8px 12px' }}>
                          <span
                            style={{
                              padding: '2px 8px',
                              borderRadius: 'var(--r-pill)',
                              background: p.severity === 'error' ? '#FDECEC' : '#FFF4E0',
                              color: p.severity === 'error' ? '#A61B1B' : '#8A4B00',
                              fontSize: 11,
                              fontWeight: 700,
                            }}
                          >
                            {p.resolution}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Row Preview Table */}
          <div
            style={{
              background: 'var(--c-card)',
              border: '1px solid var(--c-border)',
              borderRadius: 'var(--r-card)',
              overflow: 'hidden',
            }}
          >
            <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--c-border)' }}>
              <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 15 }}>
                Import preview ({preview.previewRows.length} of {preview.totalRows} rows shown)
              </h2>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: 'var(--c-subtle)', textAlign: 'left' }}>
                    <th style={{ padding: '8px 12px' }}>Row</th>
                    <th style={{ padding: '8px 12px' }}>Status</th>
                    <th style={{ padding: '8px 12px' }}>Asset Code</th>
                    <th style={{ padding: '8px 12px' }}>Asset Name</th>
                    <th style={{ padding: '8px 12px' }}>Category</th>
                    <th style={{ padding: '8px 12px' }}>Branch / Location</th>
                    <th style={{ padding: '8px 12px', textAlign: 'right' }}>Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.previewRows.map((r) => (
                    <tr key={r.rowNumber} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                      <td style={{ padding: '8px 12px', color: 'var(--c-text-muted)' }}>{r.rowNumber}</td>
                      <td style={{ padding: '8px 12px' }}>
                        <span
                          style={{
                            padding: '2px 8px',
                            borderRadius: 'var(--r-pill)',
                            background:
                              r.status === 'valid' ? '#E7F6EC' : r.status === 'warning' ? '#FFF4E0' : '#FDECEC',
                            color:
                              r.status === 'valid' ? '#126B34' : r.status === 'warning' ? '#8A4B00' : '#A61B1B',
                            fontSize: 11,
                            fontWeight: 700,
                          }}
                        >
                          {r.status}
                        </span>
                      </td>
                      <td style={{ padding: '8px 12px', fontFamily: 'monospace', fontSize: 12 }}>
                        {r.assetCode || 'Auto'}
                      </td>
                      <td style={{ padding: '8px 12px', fontWeight: 600 }}>{r.name || '—'}</td>
                      <td style={{ padding: '8px 12px' }}>{r.categoryName || '—'}</td>
                      <td style={{ padding: '8px 12px' }}>
                        {r.branchName ? `${r.branchName} › ${r.locationName}` : r.locationCode || '—'}
                      </td>
                      <td style={{ padding: '8px 12px', textAlign: 'right' }}>
                        {r.cost !== null ? `${preview.currency ?? 'AED'} ${r.cost.toLocaleString('en-US', { minimumFractionDigits: 2 })}` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <Button variant="secondary" disabled={busy} onClick={() => setStep(2)}>
              ← Back to column mapping
            </Button>
            <Button
              variant="primary"
              disabled={busy || !preview.canCommit}
              onClick={() => void handleConfirmCommit()}
            >
              {busy
                ? 'Committing to database…'
                : `Confirm & commit import (${preview.validCount + preview.warningCount} assets)`}
            </Button>
          </div>
        </section>
      )}

      {/* STEP 4: Committed + One-Time Revert Key */}
      {step === 4 && committed && (
        <section
          style={{
            background: 'var(--c-card)',
            border: '1px solid var(--c-border)',
            borderRadius: 'var(--r-card)',
            padding: 24,
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          <div>
            <span
              style={{
                display: 'inline-block',
                padding: '3px 10px',
                borderRadius: 'var(--r-pill)',
                background: '#E7F6EC',
                color: '#126B34',
                fontSize: 12,
                fontWeight: 700,
                marginBottom: 8,
              }}
            >
              Import committed to PostgreSQL
            </span>
            <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 20 }}>
              Imported {committed.importedCount.toLocaleString('en-US')} asset(s) from {committed.fileName}
            </h2>
            <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--c-text-muted)' }}>
              {committed.updatedCount > 0 ? `Updated ${committed.updatedCount} existing asset(s). ` : ''}
              {committed.skippedCount > 0 ? `Skipped ${committed.skippedCount} error row(s). ` : ''}
            </p>
          </div>

          {/* One-time Revert Key box */}
          <div
            style={{
              padding: 18,
              borderRadius: 'var(--r-card)',
              background: '#FFF8EB',
              border: '1px solid #F3D19E',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 700, color: '#8A4B00' }}>
              One-Time Import Revert Key (save this key now — shown once!)
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
              <code
                data-testid="import-revert-key"
                style={{
                  padding: '8px 14px',
                  borderRadius: 'var(--r-md)',
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  fontSize: 20,
                  fontWeight: 800,
                  letterSpacing: 2,
                  color: '#0B1B3F',
                }}
              >
                {committed.revertKey}
              </code>
              <Button
                variant="secondary"
                onClick={() => {
                  void navigator.clipboard?.writeText(committed.revertKey);
                  setCopiedKey(true);
                }}
              >
                {copiedKey ? 'Copied!' : 'Copy Revert Key'}
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  setRevertKeyInput('');
                  setRevertReason('');
                  setRevertError(null);
                  setRevertTarget({
                    id: committed.batchId,
                    fileName: committed.fileName,
                    importedCount: committed.importedCount,
                  });
                }}
              >
                Revert this import
              </Button>
            </div>
            <div style={{ fontSize: 12, color: '#8A4B00' }}>
              Revert is automatically disabled after{' '}
              <strong>{new Date(committed.revertExpiresAt).toLocaleString()}</strong> ({committed.revertWindowMinutes} min window)
              or once any imported asset is tagged/audited on a handheld.
            </div>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <Button to="/assets" variant="primary">
              View assets in register →
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setStep(1);
                setPreview(null);
                setCommitted(null);
                setFileName('');
                setCsvText('');
                setHeaders([]);
                setMapping({});
                setError(null);
                setToast(null);
              }}
            >
              Start another import
            </Button>
          </div>
        </section>
      )}

      {/* Recent Import Batches & Revert History */}
      <section
        style={{
          background: 'var(--c-card)',
          border: '1px solid var(--c-border)',
          borderRadius: 'var(--r-card)',
          overflow: 'hidden',
        }}
      >
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--c-border)' }}>
          <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16 }}>
            Recent import batches &amp; revert window
          </h2>
        </div>
        {batches.length === 0 ? (
          <div style={{ padding: 18, fontSize: 13, color: 'var(--c-text-muted)' }}>
            No CSV asset imports committed yet.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ background: 'var(--c-subtle)', textAlign: 'left' }}>
                  <th style={{ padding: '10px 14px' }}>File</th>
                  <th style={{ padding: '10px 14px' }}>Imported</th>
                  <th style={{ padding: '10px 14px' }}>Errors</th>
                  <th style={{ padding: '10px 14px' }}>By / Date</th>
                  <th style={{ padding: '10px 14px' }}>Status</th>
                  <th style={{ padding: '10px 14px', textAlign: 'right' }}>Revert</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                    <td style={{ padding: '10px 14px', fontWeight: 600 }}>{b.fileName}</td>
                    <td style={{ padding: '10px 14px' }}>{b.importedCount.toLocaleString('en-US')}</td>
                    <td style={{ padding: '10px 14px' }}>{b.errorRows}</td>
                    <td style={{ padding: '10px 14px', color: 'var(--c-text-muted)' }}>
                      {b.createdByName} · {formatShortDate(b.createdAt)}
                    </td>
                    <td style={{ padding: '10px 14px' }}>
                      <span
                        style={{
                          padding: '2px 8px',
                          borderRadius: 'var(--r-pill)',
                          background: b.status === 'reverted' ? '#EEF1F6' : '#E7F6EC',
                          color: b.status === 'reverted' ? '#4A5A78' : '#126B34',
                          fontSize: 11,
                          fontWeight: 700,
                        }}
                      >
                        {b.status === 'reverted' ? `Reverted (${b.revertedCount})` : 'Completed'}
                      </span>
                    </td>
                    <td style={{ padding: '10px 14px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {b.status === 'reverted' ? (
                        <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>
                          Reverted by {b.revertedByName ?? 'Admin'}
                        </span>
                      ) : b.canRevert ? (
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontSize: 11, color: '#8A4B00', fontWeight: 600 }}>
                            {formatCountdown(b.secondsRemaining)}
                          </span>
                          <Button
                            variant="destructive"
                            onClick={() => {
                              setRevertKeyInput('');
                              setRevertReason('');
                              setRevertError(null);
                              setRevertTarget(b);
                            }}
                          >
                            Revert import
                          </Button>
                        </div>
                      ) : (
                        <Button variant="secondary" disabled>
                          {b.revertExpired ? 'Revert expired' : 'Revert unavailable'}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Revert Key Confirmation Modal */}
      <ModalWindow
        open={revertTarget !== null}
        onClose={() => {
          if (!reverting) setRevertTarget(null);
        }}
        module="assets"
        destructive
        title={`Revert import: ${revertTarget?.fileName ?? ''}`}
        subtitle={`Removes ${revertTarget?.importedCount ?? 0} imported asset(s) and frees their Asset Codes for re-import`}
        width={480}
        footer={
          <>
            <Button variant="secondary" disabled={reverting} onClick={() => setRevertTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={reverting || revertKeyInput.trim().length < 4}
              onClick={() => void handleConfirmRevert()}
            >
              {reverting ? 'Reverting…' : 'Confirm revert'}
            </Button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {revertError && (
            <div
              role="alert"
              style={{
                padding: '10px 12px',
                borderRadius: 'var(--r-md)',
                background: 'var(--c-danger-bg)',
                color: 'var(--c-danger-fg)',
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              {revertError}
            </div>
          )}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
            Revert Key *
            <input
              type="text"
              value={revertKeyInput}
              onChange={(e) => setRevertKeyInput(e.target.value)}
              placeholder="e.g. REV-XXXX-XXXX"
              style={{
                height: 40,
                padding: '0 12px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                fontFamily: 'monospace',
                fontSize: 15,
                letterSpacing: 1,
              }}
            />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
            Reason (optional, logged in activity history)
            <input
              type="text"
              value={revertReason}
              onChange={(e) => setRevertReason(e.target.value)}
              placeholder="e.g. Wrong location codes in uploaded spreadsheet"
              style={{
                height: 40,
                padding: '0 12px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                fontSize: 14,
              }}
            />
          </label>
        </div>
      </ModalWindow>
    </AppShell>
  );
}
