import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { SessionExpiredError } from '../../lib/apiClient';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { downloadBatchFile, formatWhen, tagsJson, type BatchDetail, type BatchItem } from './tagsApi';
import {
  cardStyle,
  disabledStyle,
  h2Style,
  HEADING_FONT,
  inputStyle,
  ItemStateBadge,
  monoStyle,
  Notice,
  Pager,
  primaryBtn,
  secondaryBtn,
  smallBtn,
  StatusBadge,
  tdStyle,
  thStyle,
} from './tagsUi';

const PAGE_SIZE = 50;

export function BatchDetailView({ code, onChanged }: { code: string; onChanged: () => void }) {
  const navigate = useNavigate();
  const [detail, setDetail] = useState<BatchDetail | null>(null);
  const [items, setItems] = useState<BatchItem[]>([]);
  const [itemsTotal, setItemsTotal] = useState(0);
  const [stateFilter, setStateFilter] = useState<'all' | 'printed' | 'applied' | 'voided'>('all');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Map<string, BatchItem['state']>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string; link?: string } | null>(null);
  const [voidOpen, setVoidOpen] = useState<null | 'selected' | 'all'>(null);
  const [voidReason, setVoidReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [downloadingFile, setDownloadingFile] = useState<number | null>(null);

  const loadDetail = useCallback(async () => {
    try {
      const d = await tagsJson<BatchDetail>(`/api/tags/batches/${encodeURIComponent(code)}`);
      setDetail(d);
      setError(null);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    }
  }, [code]);

  const loadItems = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
      if (stateFilter !== 'all') qs.set('state', stateFilter);
      const r = await tagsJson<{ items: BatchItem[]; total: number }>(`/api/tags/batches/${encodeURIComponent(code)}/items?${qs.toString()}`);
      setItems(r.items);
      setItemsTotal(r.total);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    }
  }, [code, page, stateFilter]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  // Live refresh while labels are still waiting for handheld confirmation
  const detailStatus = detail?.status;
  useEffect(() => {
    if (!detailStatus || detailStatus === 'voided' || detailStatus === 'applied') return;
    const t = window.setInterval(() => {
      void loadDetail();
      void loadItems();
    }, 10_000);
    return () => window.clearInterval(t);
  }, [detailStatus, loadDetail, loadItems]);

  function toggle(item: BatchItem) {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(item.id)) next.delete(item.id);
      else next.set(item.id, item.state);
      return next;
    });
  }

  const selectableOnPage = items.filter((i) => i.state !== 'applied');
  const allOnPage = selectableOnPage.length > 0 && selectableOnPage.every((i) => selected.has(i.id));
  const voidableSelected = Array.from(selected.entries())
    .filter(([, st]) => st === 'printed')
    .map(([id]) => id);

  function closeVoidModal() {
    setVoidOpen(null);
    setVoidReason('');
  }

  async function handleDownload(fileIndex: number) {
    if (downloadingFile !== null) return;
    setDownloadingFile(fileIndex);
    try {
      const name = await downloadBatchFile(code, fileIndex);
      setNotice({ tone: 'success', text: `Downloaded ${name}. The 5-minute link has been used and logged.` });
      void loadDetail();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setNotice({ tone: 'error', text: (err as Error).message });
    } finally {
      setDownloadingFile(null);
    }
  }

  async function handleReprint() {
    if (selected.size === 0 || busy) return;
    setBusy(true);
    try {
      const r = await tagsJson<{ code: string; assetCount: number }>(`/api/tags/batches/${encodeURIComponent(code)}/reprint`, {
        body: { itemIds: Array.from(selected.keys()) },
      });
      setNotice({ tone: 'success', text: `Reprinted ${r.assetCount} label(s) as ${r.code}. The originals are now voided.`, link: r.code });
      setSelected(new Map());
      await Promise.all([loadDetail(), loadItems()]);
      onChanged();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setNotice({ tone: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function handleVoid() {
    if (!voidOpen || !voidReason.trim() || busy) return;
    if (voidOpen === 'selected' && voidableSelected.length === 0) return;
    setBusy(true);
    try {
      const r = await tagsJson<{ voided: number; batchVoided: boolean }>(`/api/tags/batches/${encodeURIComponent(code)}/void`, {
        body: voidOpen === 'all' ? { all: true, reason: voidReason.trim() } : { itemIds: voidableSelected, reason: voidReason.trim() },
      });
      setNotice({
        tone: 'success',
        text: r.batchVoided ? `Voided batch ${code} (${r.voided} labels).` : `Voided ${r.voided} label(s). Their assets are back to Not tagged unless they have another label.`,
      });
      closeVoidModal();
      setSelected(new Map());
      await Promise.all([loadDetail(), loadItems()]);
      onChanged();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setNotice({ tone: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  if (error && !detail) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Link to="/tags/batches" style={{ fontWeight: 600, fontSize: 13 }}>
          ← All print batches
        </Link>
        <ErrorBanner message={error} onRetry={() => void loadDetail()} />
      </div>
    );
  }
  if (!detail) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <CardSkeleton lines={3} />
        <TableSkeleton rows={6} columns={6} />
      </div>
    );
  }

  const t = detail.tiles;
  const canAct = detail.canPrint && detail.rawStatus === 'ready';
  const tiles = [
    { label: 'Labels', value: t.labels, sub: `${detail.files.length} file(s) · ${detail.sortOrder === 'walk' ? 'walk order' : 'asset code order'}`, tint: '#F7F9FC', text: '#4A5A78' },
    {
      label: 'Confirmed on handheld',
      value: t.applied,
      sub: t.lastDevice ? `${t.lastDevice} · ${t.lastMethod?.replace(/_/g, ' ')} · ${formatWhen(t.lastBoundAt)}` : 'none yet',
      tint: '#F3EEFE',
      text: '#5B21B6',
    },
    { label: 'Not confirmed yet', value: t.notApplied, sub: 'printed, not yet read', tint: '#FFF4E0', text: '#8A4B00' },
    { label: 'Voided', value: t.voided, sub: 'lost, misprinted or reprinted', tint: '#EEF1F6', text: '#3B4A63' },
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
          <Link to="/tags/batches" style={{ fontWeight: 600, fontSize: 13 }}>
            ← All print batches
          </Link>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h2 style={{ ...h2Style, fontSize: 22, fontWeight: 800 }}>{detail.code}</h2>
            <StatusBadge status={detail.status} />
          </div>
          <span style={{ fontSize: 13, color: '#4A5A78' }}>
            {detail.scopeLabel} · {detail.tagTypeName} · {detail.templateName} v{detail.templateVersion} · created {formatWhen(detail.createdAt)} by{' '}
            {detail.createdBy}
            {detail.reprintOf && (
              <>
                {' '}
                · reprint of <Link to={`/tags/batches/${detail.reprintOf}`}>{detail.reprintOf}</Link>
              </>
            )}
          </span>
          {detail.voidedReason && <span style={{ fontSize: 13, color: '#9B1C1C' }}>Voided: {detail.voidedReason}</span>}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            style={disabledStyle(secondaryBtn, !canAct || voidableSelected.length === 0 || busy)}
            disabled={!canAct || voidableSelected.length === 0 || busy}
            onClick={() => setVoidOpen('selected')}
          >
            Void selected{voidableSelected.length > 0 ? ` (${voidableSelected.length})` : ''}
          </button>
          <button
            type="button"
            style={disabledStyle(secondaryBtn, !canAct || selected.size === 0 || busy)}
            disabled={!canAct || selected.size === 0 || busy}
            onClick={() => void handleReprint()}
          >
            Reprint selected{selected.size > 0 ? ` (${selected.size})` : ''}
          </button>
          {detail.files.length <= 1 && (
            <button
              type="button"
              style={disabledStyle(primaryBtn, !canAct || downloadingFile !== null)}
              disabled={!canAct || downloadingFile !== null}
              onClick={() => void handleDownload(1)}
            >
              {downloadingFile === 1 ? 'Downloading…' : 'Download .zpl'}
            </button>
          )}
        </div>
      </div>

      {error && (
        <ErrorBanner
          message={error}
          onRetry={() => {
            void loadDetail();
            void loadItems();
          }}
        />
      )}

      {notice && (
        <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>
          <span>{notice.text}</span>
          {notice.link && (
            <button type="button" style={smallBtn} onClick={() => navigate(`/tags/batches/${notice.link}`)}>
              Open {notice.link}
            </button>
          )}
        </Notice>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }} data-testid="batch-tiles">
        {tiles.map((tile) => (
          <div key={tile.label} style={{ padding: 14, borderRadius: 12, background: tile.tint, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: tile.text }}>{tile.label}</span>
            <span className="tabular-nums" style={{ fontFamily: HEADING_FONT, fontSize: 24, fontWeight: 800, color: '#0B1B3F' }}>
              {tile.value.toLocaleString('en-US')}
            </span>
            <span style={{ fontSize: 12, color: tile.text }}>{tile.sub}</span>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
        <section style={{ ...cardStyle, flex: '999 1 560px' }} aria-label="Labels in print order">
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <h2 style={h2Style}>Labels in print order</h2>
            <div role="group" aria-label="Filter labels by state" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(['all', 'printed', 'applied', 'voided'] as const).map((s) => {
                const on = stateFilter === s;
                const n = s === 'all' ? t.labels : s === 'printed' ? t.notApplied : s === 'applied' ? t.applied : t.voided;
                return (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={on}
                    onClick={() => {
                      setStateFilter(s);
                      setPage(1);
                    }}
                    style={{
                      ...smallBtn,
                      borderColor: on ? '#7C3AED' : '#D5DCE8',
                      background: on ? '#F3EEFE' : '#FFFFFF',
                      color: on ? '#5B21B6' : '#33415C',
                    }}
                  >
                    {s === 'all' ? 'All' : s === 'printed' ? 'Printed' : s === 'applied' ? 'Applied' : 'Voided'} ({n.toLocaleString('en-US')})
                  </button>
                );
              })}
            </div>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 680 }}>
              <thead>
                <tr>
                  <th style={{ ...thStyle, width: 32 }}>
                    <input
                      type="checkbox"
                      aria-label="Select all labels on this page"
                      checked={allOnPage}
                      disabled={!canAct || selectableOnPage.length === 0}
                      onChange={(e) =>
                        setSelected((prev) => {
                          const next = new Map(prev);
                          for (const i of selectableOnPage) {
                            if (e.target.checked) next.set(i.id, i.state);
                            else next.delete(i.id);
                          }
                          return next;
                        })
                      }
                    />
                  </th>
                  <th style={thStyle}>#</th>
                  <th style={thStyle}>Asset</th>
                  <th style={thStyle}>Planned EPC</th>
                  <th style={thStyle}>Bound EPC</th>
                  <th style={thStyle}>State</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.id}>
                    <td style={tdStyle}>
                      <input
                        type="checkbox"
                        aria-label={`Select label ${i.sequence} (${i.assetCode})`}
                        checked={selected.has(i.id)}
                        disabled={!canAct || i.state === 'applied'}
                        onChange={() => toggle(i)}
                      />
                    </td>
                    <td style={{ ...tdStyle, color: '#6B7A95' }} className="tabular-nums">
                      {i.sequence}
                    </td>
                    <td style={tdStyle}>
                      <Link to={`/assets/${i.assetId}`} style={{ fontWeight: 600 }}>
                        {i.assetCode}
                      </Link>
                      <div style={{ fontSize: 12, color: '#4A5A78' }}>
                        {i.assetName} · {i.location}
                      </div>
                    </td>
                    <td style={{ ...tdStyle, ...monoStyle }}>{i.epcPlanned ?? '—'}</td>
                    <td style={{ ...tdStyle, ...monoStyle }}>{i.boundEpc ?? '—'}</td>
                    <td style={tdStyle}>
                      <ItemStateBadge state={i.state} />
                      {i.state === 'applied' && i.appliedAt && <div style={{ fontSize: 11, color: '#6B7A95' }}>{formatWhen(i.appliedAt)}</div>}
                      {i.state === 'voided' && i.voidReason && <div style={{ fontSize: 11, color: '#6B7A95' }}>{i.voidReason}</div>}
                    </td>
                  </tr>
                ))}
                {items.length === 0 && (
                  <tr>
                    <td colSpan={6} style={{ ...tdStyle, color: '#6B7A95' }}>
                      No labels in this state.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <Pager page={page} pageSize={PAGE_SIZE} total={itemsTotal} onPage={setPage} label="Label pages" />
        </section>

        <div style={{ flex: '1 1 300px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
          {detail.files.length > 1 && (
            <section style={cardStyle} aria-label="Files">
              <h2 style={h2Style}>Files</h2>
              {detail.files.map((f) => (
                <div key={f.index} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 13 }}>
                  <span>
                    File {f.index} · labels {f.labelRange}
                  </span>
                  <button
                    type="button"
                    style={disabledStyle(smallBtn, !canAct || downloadingFile !== null)}
                    disabled={!canAct || downloadingFile !== null}
                    onClick={() => void handleDownload(f.index)}
                  >
                    {downloadingFile === f.index ? 'Downloading…' : 'Download .zpl'}
                  </button>
                </div>
              ))}
            </section>
          )}

          <section style={cardStyle} aria-label="Tagging job">
            <h2 style={h2Style}>Tagging job</h2>
            {detail.job ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                <span style={{ fontWeight: 700 }}>
                  {detail.job.code} · {detail.job.status.replace(/_/g, ' ')}
                </span>
                <span>
                  {detail.job.doneCount.toLocaleString('en-US')} of {detail.job.targetCount.toLocaleString('en-US')} done · {detail.job.problemCount} problem ·{' '}
                  {detail.job.skippedCount} skipped
                </span>
                <span style={{ color: '#6B7A95' }}>
                  {detail.job.assignedTo || detail.job.device
                    ? `Assigned to ${[detail.job.assignedTo, detail.job.device].filter(Boolean).join(' · ')}`
                    : 'Any handheld in the branch can pick it up'}
                  {detail.job.dueDate ? ` · due ${detail.job.dueDate}` : ''}
                </span>
              </div>
            ) : (
              <p style={{ margin: 0, fontSize: 13, color: '#6B7A95' }}>No tagging job linked.</p>
            )}
          </section>

          <section style={cardStyle} aria-label="Downloads">
            <h2 style={h2Style}>Downloads</h2>
            {detail.downloads.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, color: '#6B7A95' }}>Not downloaded yet. Download links last 5 minutes and every download is logged.</p>
            ) : (
              detail.downloads.map((d, idx) => (
                <div key={idx} style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 13, paddingBottom: 6, borderBottom: '1px solid #EEF1F6' }}>
                  <span style={{ fontWeight: 600 }}>{d.who}</span>
                  <span style={{ color: '#4A5A78' }}>
                    {formatWhen(d.when)}
                    {detail.files.length > 1 ? ` · file ${d.fileIndex}` : ''}
                    {d.isReprint ? ' · repeat download' : ''} · {d.ip ?? '—'}
                  </span>
                </div>
              ))
            )}
          </section>

          {canAct && detail.tiles.applied === 0 && (
            <button type="button" style={{ ...secondaryBtn, color: '#9B1C1C' }} onClick={() => setVoidOpen('all')}>
              Void whole batch
            </button>
          )}
        </div>
      </div>

      <ModalWindow
        open={voidOpen !== null}
        onClose={closeVoidModal}
        module="tags"
        destructive
        title={voidOpen === 'all' ? `Void batch ${detail.code}` : `Void ${voidableSelected.length} label(s)`}
        subtitle="Voided labels can no longer be confirmed on a handheld. Assets without another label go back to Not tagged."
        footer={
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" style={secondaryBtn} onClick={closeVoidModal}>
              Cancel
            </button>
            <button
              type="button"
              style={disabledStyle({ ...primaryBtn, background: '#DC2626' }, !voidReason.trim() || busy)}
              disabled={!voidReason.trim() || busy}
              onClick={() => void handleVoid()}
            >
              {busy ? 'Voiding…' : 'Void'}
            </button>
          </div>
        }
      >
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
          Reason
          <input
            value={voidReason}
            onChange={(e) => setVoidReason(e.target.value)}
            placeholder="e.g. Misprinted, labels lost, wrong tag type"
            style={inputStyle}
            autoFocus
          />
        </label>
      </ModalWindow>
    </div>
  );
}
