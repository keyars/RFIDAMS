import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useBranch } from '../../context/BranchContext';
import { useJobs } from '../../context/JobsContext';
import { SessionExpiredError } from '../../lib/apiClient';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import type { AssetsLookupsResponse } from '../assets/assetsApi';
import {
  downloadBatchFile,
  formatWhen,
  tagsJson,
  type BatchListResponse,
  type PreviewResponse,
  type TagSelection,
  type TagsLookups,
} from './tagsApi';
import {
  cardStyle,
  disabledStyle,
  h2Style,
  HEADING_FONT,
  inputStyle,
  LabelPreview,
  linkBtn,
  monoStyle,
  Notice,
  primaryBtn,
  ProgressBar,
  secondaryBtn,
  smallBtn,
  StatusBadge,
  StepHeader,
} from './tagsUi';

const TAG_STATE_OPTIONS = [
  { value: 'not_tagged', label: 'Not tagged only' },
  { value: 'not_tagged,printed', label: 'Not tagged + Tag printed' },
  { value: 'printed', label: 'Tag printed only (reprint)' },
  { value: 'all', label: 'Any tag state' },
];

const LABELS_PER_FILE = [100, 250, 500, 1000];
const AUTO_DOWNLOAD_MAX_FILES = 5;
const LARGE_BATCH_WARNING = 1000;

type GenPhase =
  | { step: 'confirm' }
  | { step: 'generating' }
  | { step: 'downloading'; code: string; done: number; total: number }
  | { step: 'done'; code: string; assetCount: number; fileCount: number; jobCode: string; downloaded: number; downloadError?: string }
  | { step: 'error'; message: string };

function splitParam(v: string | null): string[] {
  return (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

export function PrintTagsView({ lookups, onChanged }: { lookups: TagsLookups | null; onChanged: () => void }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { selectedBranch } = useBranch();
  const { enqueueJob, updateJob } = useJobs();

  const initialIds = splitParam(searchParams.get('ids'));
  const initialCodes = splitParam(searchParams.get('asset'));
  const explicitInitially = initialIds.length > 0 || initialCodes.length > 0;

  const [ids, setIds] = useState<string[]>(initialIds);
  const [assetCodes, setAssetCodes] = useState<string[]>(initialCodes);
  const [categoryId, setCategoryId] = useState(searchParams.get('categoryId') ?? '');
  const [departmentId, setDepartmentId] = useState(searchParams.get('departmentId') ?? '');
  const [tagState, setTagState] = useState(searchParams.get('tagState') ?? (explicitInitially ? 'all' : 'not_tagged'));
  const [q, setQ] = useState(searchParams.get('q') ?? '');
  const [debouncedQ, setDebouncedQ] = useState(q);
  const [includeTagged, setIncludeTagged] = useState(false);
  const [showFilters, setShowFilters] = useState(false);

  const [tagTypeId, setTagTypeId] = useState<string>('');
  const [userPickedType, setUserPickedType] = useState(false);
  const [sortOrder, setSortOrder] = useState<'walk' | 'asset_code'>('walk');
  const [labelsPerFile, setLabelsPerFile] = useState(500);
  const [showZpl, setShowZpl] = useState(false);

  const [assetLookups, setAssetLookups] = useState<AssetsLookupsResponse | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(true);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [recent, setRecent] = useState<BatchListResponse | null>(null);
  const [recentError, setRecentError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'generate' | 'job' | null>(null);
  const [gen, setGen] = useState<GenPhase | null>(null);
  const [result, setResult] = useState<{ tone: 'success' | 'error'; text: string; batchCode?: string; fileCount?: number } | null>(null);
  const seq = useRef(0);
  const recentAbort = useRef<AbortController | null>(null);

  const branch = selectedBranch.id !== 'all' ? selectedBranch.id : undefined;

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => window.clearTimeout(t);
  }, [q]);

  useEffect(() => {
    tagsJson<AssetsLookupsResponse>('/api/assets/lookups').then(setAssetLookups).catch(() => {});
  }, []);

  const selection: TagSelection = useMemo(
    () => ({
      branch,
      ids: ids.length > 0 ? ids : undefined,
      assetCodes: assetCodes.length > 0 ? assetCodes : undefined,
      categoryId: categoryId || undefined,
      departmentId: departmentId || undefined,
      tagState,
      q: debouncedQ || undefined,
      includeTagged,
    }),
    [branch, ids, assetCodes, categoryId, departmentId, tagState, debouncedQ, includeTagged],
  );

  const clearUrlParams = useCallback(
    (...keys: string[]) => {
      const next = new URLSearchParams(searchParams);
      let changed = false;
      for (const k of keys) {
        if (next.has(k)) {
          next.delete(k);
          changed = true;
        }
      }
      if (changed) setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  const loadRecent = useCallback(() => {
    recentAbort.current?.abort();
    const controller = new AbortController();
    recentAbort.current = controller;
    setRecentError(null);
    const qs = new URLSearchParams({ pageSize: '5' });
    if (branch) qs.set('branch', branch);
    tagsJson<BatchListResponse>(`/api/tags/batches?${qs.toString()}`, { signal: controller.signal })
      .then(setRecent)
      .catch((err) => {
        if (err instanceof SessionExpiredError || (err as DOMException)?.name === 'AbortError') return;
        setRecentError((err as Error).message);
      });
  }, [branch]);

  useEffect(() => {
    loadRecent();
    return () => recentAbort.current?.abort();
  }, [loadRecent]);

  const activeTypes = useMemo(() => (lookups?.tagTypes ?? []).filter((t) => t.isActive), [lookups]);
  const selectedType = activeTypes.find((t) => t.id === tagTypeId) ?? null;

  // Live preview (counts + first 4 labels rendered on the server)
  useEffect(() => {
    const mySeq = ++seq.current;
    const controller = new AbortController();
    setPreviewLoading(true);
    setPreviewError(null);
    tagsJson<PreviewResponse>('/api/tags/preview', {
      body: { ...selection, tagTypeId: tagTypeId || undefined, sortOrder },
      signal: controller.signal,
    })
      .then((p) => {
        if (mySeq !== seq.current) return;
        setPreview(p);
        if (!userPickedType) {
          const suggested = p.suggestedTagTypeId && activeTypes.find((t) => t.id === p.suggestedTagTypeId && t.currentTemplate);
          const fallback = activeTypes.find((t) => t.currentTemplate);
          const pick = (suggested || fallback)?.id ?? '';
          if (pick && pick !== tagTypeId) setTagTypeId(pick);
        }
      })
      .catch((err) => {
        if (err instanceof SessionExpiredError || (err as DOMException)?.name === 'AbortError') return;
        if (mySeq === seq.current) setPreviewError((err as Error).message);
      })
      .finally(() => {
        if (mySeq === seq.current) setPreviewLoading(false);
      });
    return () => controller.abort();
  }, [selection, tagTypeId, sortOrder, userPickedType, activeTypes]);

  const printable = preview?.printable ?? 0;
  const fileCount = printable > 0 ? Math.ceil(printable / labelsPerFile) : 0;
  const canPrint = lookups?.canPrint ?? false;

  const chips: Array<{ key: string; label: string; onRemove?: () => void }> = [];
  chips.push({ key: 'branch', label: selectedBranch.id === 'all' ? 'All branches' : selectedBranch.name });
  if (ids.length > 0) {
    chips.push({
      key: 'ids',
      label: `${ids.length.toLocaleString('en-US')} selected in Assets`,
      onRemove: () => {
        setIds([]);
        clearUrlParams('ids');
      },
    });
  }
  if (assetCodes.length > 0) {
    chips.push({
      key: 'codes',
      label: assetCodes.join(', '),
      onRemove: () => {
        setAssetCodes([]);
        clearUrlParams('asset');
      },
    });
  }
  if (departmentId) {
    const loc = assetLookups?.locations.find((l) => l.id === departmentId);
    chips.push({ key: 'dept', label: loc ? loc.name : 'Location', onRemove: () => setDepartmentId('') });
  }
  if (categoryId) {
    const cat = assetLookups?.categories.find((c) => c.id === categoryId);
    chips.push({ key: 'cat', label: cat ? cat.name : 'Category', onRemove: () => setCategoryId('') });
  }
  chips.push({ key: 'tag', label: TAG_STATE_OPTIONS.find((o) => o.value === tagState)?.label ?? tagState });
  if (debouncedQ) chips.push({ key: 'q', label: `"${debouncedQ}"`, onRemove: () => setQ('') });

  const locationOptions = useMemo(() => {
    const locs = (assetLookups?.locations ?? []).filter((l) => !branch || l.branchId === branch);
    return locs
      .map((l) => ({ ...l, depth: l.path.split('.').length - 1 }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }, [assetLookups, branch]);

  useEffect(() => {
    if (!departmentId || !assetLookups) return;
    if (!locationOptions.some((l) => l.id === departmentId)) {
      setDepartmentId('');
    }
  }, [departmentId, locationOptions, assetLookups]);

  async function handleGenerate() {
    if (!tagTypeId || printable === 0 || busy) return;
    setBusy('generate');
    setResult(null);
    setGen({ step: 'generating' });
    const job = enqueueJob({
      title: `Print batch · ${printable.toLocaleString('en-US')} labels (.zpl)`,
      kind: 'zpl',
      status: 'running',
      progress: 30,
      detail: `${selectedType?.name ?? 'Tag'} · generating ZPL on the server…`,
      format: 'ZPL',
    });
    try {
      const res = await tagsJson<{ code: string; assetCount: number; fileCount: number; taggingJobCode: string; scopeLabel: string }>(
        '/api/tags/batches',
        { body: { ...selection, tagTypeId, sortOrder, labelsPerFile } },
      );
      updateJob(job.id, {
        title: `Print batch ${res.code} · ${res.assetCount.toLocaleString('en-US')} labels (.zpl)`,
        status: 'ready',
        progress: 100,
        detail: `${selectedType?.name ?? 'Tag'} · ${res.fileCount} file(s) · tagging job ${res.taggingJobCode} · each download makes a fresh 5-minute link`,
        onDownload: () => downloadBatchFile(res.code, 1),
        linkTo: `/tags/batches/${res.code}`,
        linkLabel: `Open ${res.code}`,
      });
      loadRecent();
      onChanged();
      setIds([]);
      setAssetCodes([]);
      clearUrlParams('ids', 'asset');

      // Start the download(s) straight away
      let downloaded = 0;
      let downloadError: string | undefined;
      const toDownload = res.fileCount <= AUTO_DOWNLOAD_MAX_FILES ? res.fileCount : 0;
      for (let i = 1; i <= toDownload; i++) {
        setGen({ step: 'downloading', code: res.code, done: i - 1, total: toDownload });
        try {
          await downloadBatchFile(res.code, i);
          downloaded += 1;
          if (i < toDownload) await new Promise((r) => window.setTimeout(r, 400));
        } catch (err) {
          if (err instanceof SessionExpiredError) return;
          downloadError = (err as Error).message;
          break;
        }
      }
      setGen({
        step: 'done',
        code: res.code,
        assetCount: res.assetCount,
        fileCount: res.fileCount,
        jobCode: res.taggingJobCode,
        downloaded,
        downloadError,
      });
      setResult({
        tone: 'success',
        text: `Created ${res.code}: ${res.assetCount.toLocaleString('en-US')} labels in ${res.fileCount} file(s), and tagging job ${res.taggingJobCode} for the handhelds.`,
        batchCode: res.code,
        fileCount: res.fileCount,
      });
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      updateJob(job.id, { status: 'failed', progress: 100, detail: (err as Error).message });
      setGen({ step: 'error', message: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function handleJobOnly() {
    if (printable === 0 || busy) return;
    setBusy('job');
    setResult(null);
    try {
      const res = await tagsJson<{ code: string; targetCount: number }>('/api/tags/tagging-jobs', { body: selection });
      setResult({
        tone: 'success',
        text: `Saved tagging job ${res.code} for ${res.targetCount.toLocaleString('en-US')} assets. Handhelds will write the tags in the field (no labels printed).`,
      });
      onChanged();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setResult({ tone: 'error', text: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function handleDownload(code: string, fileIndex = 1) {
    try {
      const name = await downloadBatchFile(code, fileIndex);
      setResult({ tone: 'success', text: `Downloaded ${name}. The link was valid for 5 minutes and the download has been logged.` });
      loadRecent();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setResult({ tone: 'error', text: (err as Error).message });
    }
  }

  const first = preview?.labels[0];

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
      <div style={{ flex: '999 1 600px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <Notice>
          Printing only creates labels. Applied labels are confirmed on the handheld, never here.
        </Notice>

        {result && (
          <Notice tone={result.tone} onDismiss={() => setResult(null)}>
            <span>{result.text}</span>
            {result.batchCode && (
              <>
                <button type="button" style={smallBtn} onClick={() => void handleDownload(result.batchCode!, 1)}>
                  Download .zpl{result.fileCount && result.fileCount > 1 ? ' (file 1)' : ''}
                </button>
                <Link to={`/tags/batches/${result.batchCode}`} style={{ fontWeight: 600 }}>
                  Open {result.batchCode} →
                </Link>
              </>
            )}
          </Notice>
        )}

        {/* Step 1 */}
        <section style={cardStyle} aria-label="Step 1 Choose assets">
          <StepHeader
            n={1}
            title="Choose assets"
            right={
              <button type="button" style={linkBtn} aria-expanded={showFilters} onClick={() => setShowFilters((s) => !s)}>
                {showFilters ? 'Done' : 'Change'}
              </button>
            }
          />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {chips.map((c) => (
              <span
                key={c.key}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 10px',
                  borderRadius: 9,
                  background: '#F3EEFE',
                  color: '#5B21B6',
                  fontSize: 13,
                  fontWeight: 600,
                  maxWidth: '100%',
                }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.label}</span>
                {c.onRemove && (
                  <button
                    type="button"
                    aria-label={`Remove ${c.label}`}
                    onClick={c.onRemove}
                    style={{ border: 0, background: 'transparent', color: '#5B21B6', cursor: 'pointer', fontWeight: 700, padding: 0 }}
                  >
                    ×
                  </button>
                )}
              </span>
            ))}
          </div>

          {showFilters && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
                Location / department
                <select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} style={inputStyle}>
                  <option value="">All locations</option>
                  {locationOptions.map((l) => (
                    <option key={l.id} value={l.id}>
                      {'\u00A0\u00A0'.repeat(Math.min(l.depth, 5))}
                      {l.name}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
                Category
                <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} style={inputStyle}>
                  <option value="">All categories</option>
                  {(assetLookups?.categories ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
                Tag state
                <select value={tagState} onChange={(e) => setTagState(e.target.value)} style={inputStyle}>
                  {TAG_STATE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
                Search
                <input
                  type="search"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Code, name, serial…"
                  style={inputStyle}
                />
              </label>
            </div>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24, fontSize: 13, color: '#4A5A78', alignItems: 'baseline' }}>
            <span data-testid="printable-count">
              <strong style={{ fontSize: 20, color: '#0B1B3F', fontFamily: HEADING_FONT }}>
                {previewLoading && !preview ? '…' : printable.toLocaleString('en-US')}
              </strong>{' '}
              labels to print
            </span>
            <span>
              {(preview?.alreadyTagged ?? 0).toLocaleString('en-US')} already tagged{' '}
              {includeTagged ? '(replacement labels included)' : '(skipped)'}
            </span>
            {(preview?.alreadyPrinted ?? 0) > 0 && (
              <span>{(preview?.alreadyPrinted ?? 0).toLocaleString('en-US')} already have a printed label</span>
            )}
          </div>
          {(preview?.alreadyTagged ?? 0) > 0 && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
              <input type="checkbox" checked={includeTagged} onChange={(e) => setIncludeTagged(e.target.checked)} />
              Include {preview!.alreadyTagged.toLocaleString('en-US')} already-tagged asset(s) — prints replacement labels
            </label>
          )}
          {previewError && <Notice tone="error">{previewError}</Notice>}
        </section>

        {/* Step 2 */}
        <section style={cardStyle} aria-label="Step 2 Tag type">
          <StepHeader n={2} title="Tag type" right={<Link to="/tags/types" style={{ fontSize: 13, fontWeight: 600 }}>Manage</Link>} />
          {!lookups ? (
            <CardSkeleton lines={2} />
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
              {activeTypes.map((t) => {
                const sel = tagTypeId === t.id;
                const disabled = !t.currentTemplate;
                const isDefault = preview?.suggestedTagTypeId === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={sel}
                    disabled={disabled}
                    onClick={() => {
                      setTagTypeId(t.id);
                      setUserPickedType(true);
                    }}
                    style={{
                      textAlign: 'left',
                      padding: 12,
                      border: sel ? '2px solid #7C3AED' : '1px solid #D5DCE8',
                      borderRadius: 12,
                      background: sel ? '#F7F3FF' : disabled ? '#F7F9FC' : '#FFFFFF',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 5,
                      fontFamily: 'Inter, sans-serif',
                      color: '#0B1B3F',
                      cursor: disabled ? 'not-allowed' : 'pointer',
                      opacity: disabled ? 0.65 : 1,
                    }}
                  >
                    <span style={{ display: 'flex', justifyContent: 'space-between', gap: 6, width: '100%' }}>
                      <span style={{ fontSize: 14, fontWeight: 700 }}>{t.name}</span>
                      {isDefault && <span style={{ fontSize: 11, fontWeight: 600, color: '#5B21B6' }}>Category default</span>}
                    </span>
                    <span style={{ fontSize: 12, color: '#4A5A78' }}>
                      {t.code} · {t.widthMm} × {t.heightMm} mm
                    </span>
                    <span style={{ fontSize: 12, color: '#4A5A78' }}>
                      {t.currentTemplate
                        ? `Template v${t.currentTemplate.version} · ${t.currentTemplate.encodesEpc ? 'encodes EPC' : 'barcode + QR'}${t.currentTemplate.isExample ? ' · example' : ''}`
                        : 'No template yet'}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Step 3 */}
        <section style={cardStyle} aria-label="Step 3 Print order and files">
          <StepHeader n={3} title="Print order and files" />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-end' }}>
            <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
              <legend style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Order</legend>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {(
                  [
                    { v: 'walk', l: 'Walk order (room, then category)' },
                    { v: 'asset_code', l: 'Asset code' },
                  ] as const
                ).map((o) => (
                  <label
                    key={o.v}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      height: 40,
                      padding: '0 12px',
                      border: sortOrder === o.v ? '2px solid #7C3AED' : '1px solid #D5DCE8',
                      borderRadius: 10,
                      background: sortOrder === o.v ? '#F7F3FF' : '#FFFFFF',
                      fontSize: 13,
                      fontWeight: sortOrder === o.v ? 600 : 500,
                      cursor: 'pointer',
                    }}
                  >
                    <input type="radio" name="order" checked={sortOrder === o.v} onChange={() => setSortOrder(o.v)} />
                    {o.l}
                  </label>
                ))}
              </div>
            </fieldset>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, fontWeight: 600 }}>
              Labels per file
              <select value={labelsPerFile} onChange={(e) => setLabelsPerFile(Number(e.target.value))} style={{ ...inputStyle, height: 40 }}>
                {LABELS_PER_FILE.map((n) => (
                  <option key={n} value={n}>
                    {n} {printable > 0 ? `(${Math.ceil(printable / n)} file${Math.ceil(printable / n) === 1 ? '' : 's'})` : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </section>

        {/* Step 4 */}
        <section style={{ ...cardStyle, gap: 14 }} aria-label="Step 4 Preview">
          <StepHeader
            n={4}
            title="Preview"
            right={<span style={{ fontSize: 12, color: '#6B7A95' }}>{printable > 0 ? `Label 1 of ${printable.toLocaleString('en-US')}` : 'No labels'}</span>}
          />
          {first && selectedType ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
              <LabelPreview
                name={first.assetName}
                code={first.barcodeValue}
                qrValue={first.qrValue}
                location={preview?.template?.encodesEpc ? undefined : first.location}
                encodesEpc={!!preview?.template?.encodesEpc}
                widthMm={selectedType.widthMm}
                heightMm={selectedType.heightMm}
              />
              <div style={{ flex: '1 1 260px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span style={{ fontSize: 12, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: '#6B7A95' }}>
                  Field values (first {preview!.labels.length} labels)
                </span>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                    <thead>
                      <tr style={{ textAlign: 'left', color: '#4A5A78' }}>
                        <th style={{ padding: '6px 8px', fontWeight: 600 }}>#</th>
                        <th style={{ padding: '6px 8px', fontWeight: 600 }}>asset_name</th>
                        <th style={{ padding: '6px 8px', fontWeight: 600 }}>barcode_value</th>
                        <th style={{ padding: '6px 8px', fontWeight: 600 }}>epc</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview!.labels.map((l) => (
                        <tr key={l.assetId} style={{ borderTop: '1px solid #EEF1F6' }}>
                          <td style={{ padding: '6px 8px', color: '#6B7A95' }}>{l.n}</td>
                          <td style={{ padding: '6px 8px' }}>{l.assetName}</td>
                          <td style={{ padding: '6px 8px', ...monoStyle }}>{l.barcodeValue}</td>
                          <td style={{ padding: '6px 8px', ...monoStyle, color: '#33415C' }}>
                            {l.epc ? `${l.epc.slice(0, 4)}…${l.epc.slice(-6)}` : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>
                  Values are escaped before they go into the ZPL, so names with ^ or ~ can never add printer commands.
                  {preview?.template?.encodesEpc ? ' EPCs shown are a preview; they are reserved when you generate.' : ''}
                </p>
                {first.zpl && (
                  <button type="button" style={{ ...linkBtn, alignSelf: 'flex-start' }} aria-expanded={showZpl} onClick={() => setShowZpl((s) => !s)}>
                    {showZpl ? 'Hide ZPL for label 1' : 'Show ZPL for label 1'}
                  </button>
                )}
                {showZpl && first.zpl && (
                  <pre
                    aria-label="Rendered ZPL for label 1"
                    style={{ margin: 0, padding: 10, borderRadius: 8, background: '#0B1B3F', color: '#E3E8F0', ...monoStyle, overflowX: 'auto', whiteSpace: 'pre' }}
                  >
                    {first.zpl}
                  </pre>
                )}
              </div>
            </div>
          ) : (
            <p style={{ margin: 0, fontSize: 13, color: '#6B7A95' }}>
              {previewLoading ? 'Loading preview…' : printable === 0 ? 'No assets match this selection. Change the filters in step 1.' : 'Choose a tag type to preview the label.'}
            </p>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'flex-end', borderTop: '1px solid #EEF1F6', paddingTop: 14 }}>
            <button
              type="button"
              onClick={() => void handleJobOnly()}
              disabled={!canPrint || printable === 0 || busy !== null}
              style={disabledStyle({ ...secondaryBtn, height: 44 }, !canPrint || printable === 0 || busy !== null)}
            >
              {busy === 'job' ? 'Saving…' : 'Save as tagging job only'}
            </button>
            <button
              type="button"
              onClick={() => setGen({ step: 'confirm' })}
              disabled={!canPrint || printable === 0 || !tagTypeId || busy !== null}
              style={disabledStyle({ ...primaryBtn, height: 44, padding: '0 20px' }, !canPrint || printable === 0 || !tagTypeId || busy !== null)}
            >
              {busy === 'generate' ? 'Generating…' : `Generate ${printable.toLocaleString('en-US')} labels (.zpl)`}
            </button>
          </div>
          {!canPrint && <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>Your role can view tags but not print them (needs tag.print).</p>}
          {fileCount > 1 && <p style={{ margin: 0, fontSize: 12, color: '#6B7A95', textAlign: 'right' }}>Will be split into {fileCount} files.</p>}
        </section>
      </div>

      {/* Right: Recent print batches */}
      <aside aria-label="Recent print batches" style={{ ...cardStyle, flex: '1 1 358px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={h2Style}>Recent print batches</h2>
          <button type="button" style={linkBtn} onClick={() => navigate('/tags/batches')}>
            All batches
          </button>
        </div>
        {recentError ? (
          <Notice tone="error">{recentError}</Notice>
        ) : !recent ? (
          <CardSkeleton lines={4} />
        ) : recent.items.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: '#6B7A95' }}>No print batches yet.</p>
        ) : (
          recent.items.map((b) => {
            const live = b.labels - b.voided;
            const pct = live > 0 ? (100 * b.applied) / live : 0;
            return (
              <div key={b.id} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 12, border: '1px solid #EEF1F6', borderRadius: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <Link to={`/tags/batches/${b.code}`} style={{ fontWeight: 700, fontSize: 14 }}>
                    {b.code}
                  </Link>
                  <StatusBadge status={b.status} />
                </div>
                <span style={{ fontSize: 13, color: '#33415C', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.scopeLabel}</span>
                <span style={{ fontSize: 12, color: '#6B7A95' }}>
                  {b.labels.toLocaleString('en-US')} labels · {b.applied.toLocaleString('en-US')} confirmed on handheld · {formatWhen(b.createdAt)}
                </span>
                {b.status !== 'voided' && <ProgressBar pct={pct} label={`${b.code} confirmed on handheld`} />}
                {(b.status === 'ready' || b.status === 'applied') && canPrint && (
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" style={smallBtn} onClick={() => void handleDownload(b.code, 1)} aria-label={`Download ${b.code}`}>
                      Download
                    </button>
                    <button type="button" style={smallBtn} onClick={() => navigate(`/tags/batches/${b.code}`)} aria-label={`Reprint from ${b.code}`}>
                      Reprint
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </aside>

      <ModalWindow
        open={gen !== null}
        onClose={() => {
          if (gen?.step === 'generating' || gen?.step === 'downloading') return;
          setGen(null);
        }}
        module="tags"
        title={
          gen?.step === 'confirm'
            ? `Generate ${printable.toLocaleString('en-US')} labels?`
            : gen?.step === 'generating'
              ? 'Generating ZPL labels…'
              : gen?.step === 'downloading'
                ? `Downloading ${gen.code}…`
                : gen?.step === 'done'
                  ? `${gen.code} is ready`
                  : 'Could not generate labels'
        }
        footer={
          gen?.step === 'confirm' ? (
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" style={secondaryBtn} onClick={() => setGen(null)}>
                Cancel
              </button>
              <button type="button" style={primaryBtn} onClick={() => void handleGenerate()}>
                Generate and download
              </button>
            </div>
          ) : gen?.step === 'done' ? (
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
              <button type="button" style={secondaryBtn} onClick={() => setGen(null)}>
                Close
              </button>
              {gen.fileCount <= AUTO_DOWNLOAD_MAX_FILES && (
                <button type="button" style={secondaryBtn} onClick={() => void handleDownload(gen.code, 1)}>
                  Download again
                </button>
              )}
              <button type="button" style={primaryBtn} onClick={() => navigate(`/tags/batches/${gen.code}`)}>
                Open {gen.code}
              </button>
            </div>
          ) : gen?.step === 'error' ? (
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" style={secondaryBtn} onClick={() => setGen(null)}>
                Close
              </button>
            </div>
          ) : undefined
        }
      >
        {gen?.step === 'confirm' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }}>
            <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 14px' }}>
              <dt style={{ color: '#6B7A95' }}>Assets</dt>
              <dd style={{ margin: 0, fontWeight: 600 }}>{preview?.scopeLabel ?? '—'}</dd>
              <dt style={{ color: '#6B7A95' }}>Labels</dt>
              <dd style={{ margin: 0, fontWeight: 600 }}>{printable.toLocaleString('en-US')}</dd>
              <dt style={{ color: '#6B7A95' }}>Tag type</dt>
              <dd style={{ margin: 0 }}>
                {selectedType?.name} · template v{selectedType?.currentTemplate?.version}
                {selectedType?.currentTemplate?.encodesEpc ? ' · writes EPC' : ''}
              </dd>
              <dt style={{ color: '#6B7A95' }}>Files</dt>
              <dd style={{ margin: 0 }}>
                {fileCount} file{fileCount === 1 ? '' : 's'} of up to {labelsPerFile} labels ·{' '}
                {sortOrder === 'walk' ? 'walk order' : 'asset code order'}
              </dd>
            </dl>
            {printable > LARGE_BATCH_WARNING && (
              <Notice tone="error">
                This is a large batch ({printable.toLocaleString('en-US')} labels). All these assets will be marked “Tag printed”. Narrow the
                selection in step 1 if you only meant to print some of them.
              </Notice>
            )}
            <p style={{ margin: 0, color: '#4A5A78' }}>
              {fileCount <= AUTO_DOWNLOAD_MAX_FILES
                ? 'The .zpl file(s) will download automatically when ready.'
                : `With ${fileCount} files, download them one by one from the batch page.`}{' '}
              A tagging job is created so handhelds can confirm each label.
            </p>
          </div>
        )}
        {gen?.step === 'generating' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }} role="status">
            <span>Reserving EPCs, rendering and escaping {printable.toLocaleString('en-US')} labels on the server…</span>
            <div className="rfid-indeterminate" style={{ height: 6, borderRadius: 999, background: '#EEF1F6', overflow: 'hidden' }}>
              <div style={{ width: '40%', height: '100%', background: '#7C3AED', animation: 'rfidSlide 1.1s ease-in-out infinite' }} />
            </div>
            <style>{'@keyframes rfidSlide{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}'}</style>
          </div>
        )}
        {gen?.step === 'downloading' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }} role="status">
            <span>
              Downloading file {gen.done + 1} of {gen.total}…
            </span>
            <ProgressBar pct={(100 * gen.done) / gen.total} label="Download progress" />
          </div>
        )}
        {gen?.step === 'done' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 13 }} role="status">
            <span>
              Created <strong>{gen.code}</strong> with {gen.assetCount.toLocaleString('en-US')} labels in {gen.fileCount} file(s), and tagging job{' '}
              <strong>{gen.jobCode}</strong>.
            </span>
            {gen.downloaded > 0 && (
              <span style={{ color: '#126B34', fontWeight: 600 }}>
                ✓ Downloaded {gen.downloaded} file{gen.downloaded === 1 ? '' : 's'} — check your browser’s downloads.
              </span>
            )}
            {gen.fileCount > AUTO_DOWNLOAD_MAX_FILES && (
              <span>Open the batch to download each of the {gen.fileCount} files.</span>
            )}
            {gen.downloadError && <Notice tone="error">{gen.downloadError}</Notice>}
            <span style={{ color: '#6B7A95' }}>You can also download it later from the jobs tray (top bar) or the batch page.</span>
          </div>
        )}
        {gen?.step === 'error' && <Notice tone="error">{gen.message}</Notice>}
      </ModalWindow>
    </div>
  );
}
