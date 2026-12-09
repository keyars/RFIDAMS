import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { SessionExpiredError } from '../../lib/apiClient';
import { KNOWN_ZPL_PLACEHOLDERS, validateZplTemplate } from '../../services/security';
import { downloadFromApi, formatWhen, tagsJson, type TemplateDetail, type TemplateGroup } from './tagsApi';
import { cardStyle, disabledStyle, h2Style, inputStyle, monoStyle, Notice, primaryBtn, secondaryBtn, smallBtn } from './tagsUi';

const PLACEHOLDERS = KNOWN_ZPL_PLACEHOLDERS.map((p) => `{{${p}}}`);

const BLANK_BODY = '^XA\n^CI28\n^FO30,30^A0N,28,28^FH\\^FD{{asset_name}}^FS\n^FO30,70^BY2,2,50^BCN,50,N,N,N^FH\\^FD{{barcode_value}}^FS\n^XZ';

function parseZplLine(line: string): { cmd: string; rest: string; ph: string; tail: string } {
  const cmdMatch = line.match(/^(\^[A-Z0-9,]+|~[A-Z0-9,]+)/);
  const cmd = cmdMatch ? cmdMatch[1] : '';
  const afterCmd = cmd ? line.slice(cmd.length) : line;
  const phMatch = afterCmd.match(/(\{\{[a-z0-9_]+\}\})/);
  if (!phMatch || phMatch.index === undefined) return { cmd, rest: afterCmd, ph: '', tail: '' };
  return {
    cmd,
    rest: afterCmd.slice(0, phMatch.index),
    ph: phMatch[1],
    tail: afterCmd.slice(phMatch.index + phMatch[1].length),
  };
}

export function TagsTemplatesPage() {
  const { id } = useParams<{ id?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  const [groups, setGroups] = useState<TemplateGroup[] | null>(null);
  const [canManage, setCanManage] = useState(false);
  const [detail, setDetail] = useState<TemplateDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [editingRaw, setEditingRaw] = useState(false);
  const [notes, setNotes] = useState('');
  const [sampleCode, setSampleCode] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [showNew, setShowNew] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [newTagTypeId, setNewTagTypeId] = useState('');
  const [newName, setNewName] = useState('');
  const [newDpi, setNewDpi] = useState<203 | 300 | 600>(203);
  const [newW, setNewW] = useState('400');
  const [newH, setNewH] = useState('160');
  const [startFrom, setStartFrom] = useState<'copy' | 'paste' | 'blank'>('copy');
  const [pasteBody, setPasteBody] = useState('');

  const loadGroups = useCallback(async () => {
    try {
      const r = await tagsJson<{ groups: TemplateGroup[]; canManage: boolean }>('/api/tags/templates');
      setGroups(r.groups);
      setCanManage(r.canManage);
      setLoadError(null);
      return r.groups;
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) setLoadError((err as Error).message);
      return null;
    }
  }, []);

  useEffect(() => {
    void loadGroups();
  }, [loadGroups]);

  // Default to the first current template when no id is in the URL
  useEffect(() => {
    if (id || !groups) return;
    const first = groups.flatMap((g) => g.versions).find((v) => v.isCurrent) ?? groups.flatMap((g) => g.versions)[0];
    if (first) navigate(`/tags/templates/${first.id}${searchParams.toString() ? `?${searchParams.toString()}` : ''}`, { replace: true });
  }, [id, groups, navigate, searchParams]);

  // ?new=<tagTypeId> opens the New template window
  useEffect(() => {
    const preset = searchParams.get('new');
    if (preset && groups) {
      if (canManage) openNew(preset);
      const next = new URLSearchParams(searchParams);
      next.delete('new');
      setSearchParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups, canManage]);

  useEffect(() => {
    if (!id) return;
    setDetail(null);
    setDraft(null);
    setEditingRaw(false);
    setErrorNotice(null);
    setLoadError(null);
    tagsJson<TemplateDetail>(`/api/tags/templates/${id}`)
      .then(setDetail)
      .catch((err) => {
        if (!(err instanceof SessionExpiredError)) setLoadError((err as Error).message);
      });
  }, [id]);

  const group = useMemo(() => groups?.find((g) => g.tagType.id === detail?.tagTypeId) ?? null, [groups, detail]);
  const nextVersion = group ? Math.max(...group.versions.map((v) => v.version), 0) + 1 : (detail?.version ?? 0) + 1;
  const source = draft ?? detail?.body ?? '';
  const dirty = draft !== null && draft !== detail?.body;
  const validation = useMemo(() => validateZplTemplate(source), [source]);
  const checks = useMemo(() => {
    const by = Object.fromEntries(validation.checks.map((c) => [c.id, c]));
    return [
      { label: 'Every placeholder sits in a ^FH escaped field', passed: !!by.fh_escape?.passed },
      { label: '{{epc}} only appears in the ^RFW (RFID write) field', passed: !!by.epc_rfw?.passed },
      { label: 'Only allowed ZPL commands are used', passed: !!by.no_forbidden?.passed, detail: by.no_forbidden?.detail },
      { label: `Label frame ^XA … ^XZ (${detail?.widthDots ?? 0} × ${detail?.heightDots ?? 0} dots at ${detail?.dpi ?? 203} dpi)`, passed: !!by.start_end?.passed },
      { label: 'All placeholders are recognised fields', passed: !!by.placeholders?.passed },
    ];
  }, [validation, detail]);
  const passed = checks.filter((c) => c.passed).length;
  const lines = useMemo(() => source.split(/\r?\n/).map((l, i) => ({ n: i + 1, ...parseZplLine(l) })), [source]);

  function insertPlaceholder(ph: string) {
    const ls = source.split(/\r?\n/);
    const at = Math.max(1, ls.length - 1);
    ls.splice(at, 0, ph === '{{epc}}' ? `^RFW,H^FD${ph}^FS` : `^FO30,110^A0N,24,24^FH\\^FD${ph}^FS`);
    setDraft(ls.join('\n'));
    setErrorNotice(null);
  }

  async function handleSave() {
    if (!detail || busy) return;
    if (!validation.valid) {
      setErrorNotice(
        validation.forbiddenFound.length > 0
          ? `Forbidden printer commands rejected: ${validation.forbiddenFound.join(', ')}.`
          : 'Fix the failing safety checks before saving a new version.',
      );
      return;
    }
    setBusy(true);
    try {
      const r = await tagsJson<{ id: string; version: number }>(`/api/tags/templates/${detail.id}/versions`, {
        body: { body: source, notes: notes.trim() || undefined },
      });
      setFeedback(`Saved as v${r.version}. It is now current; old print batches keep using their original versions.`);
      setNotes('');
      await loadGroups();
      navigate(`/tags/templates/${r.id}`);
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) setErrorNotice((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleMakeCurrent() {
    if (!detail || busy) return;
    setBusy(true);
    try {
      await tagsJson(`/api/tags/templates/${detail.id}/make-current`, { body: {} });
      setFeedback(`v${detail.version} is now the current template for ${detail.tagTypeName}.`);
      setDetail({ ...detail, isCurrent: true });
      await loadGroups();
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) setErrorNotice((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleApprove() {
    if (!detail || busy) return;
    setBusy(true);
    try {
      await tagsJson(`/api/tags/templates/${detail.id}/approve`, { body: {} });
      setFeedback(`Approved ${detail.name} v${detail.version}.`);
      setDetail(await tagsJson<TemplateDetail>(`/api/tags/templates/${detail.id}`));
      await loadGroups();
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) setErrorNotice((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleTestDownload() {
    if (!detail) return;
    if (!validation.valid) {
      setErrorNotice('Fix the failing safety checks before a test download.');
      return;
    }
    try {
      const name = await downloadFromApi(`/api/tags/templates/${detail.id}/test-render`, 'test.zpl', {
        method: 'POST',
        body: { body: source, assetCode: sampleCode.trim() || undefined },
      });
      setFeedback(`Downloaded ${name}: rendered on the server with a real asset, ^FH escaped.`);
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) setErrorNotice((err as Error).message);
    }
  }

  function openNew(tagTypeId?: string) {
    const tt = groups?.find((g) => g.tagType.id === tagTypeId) ?? groups?.find((g) => g.versions.length === 0) ?? groups?.[0];
    setNewTagTypeId(tt?.tagType.id ?? '');
    setNewName(tt ? tt.tagType.name : '');
    const dotsPerMm = 8; // 203 dpi
    setNewW(String(Math.round((tt?.tagType.widthMm ?? 50) * dotsPerMm)));
    setNewH(String(Math.round((tt?.tagType.heightMm ?? 20) * dotsPerMm)));
    setNewDpi(203);
    setStartFrom(tt && tt.versions.length > 0 ? 'copy' : 'blank');
    setPasteBody('');
    setModalError(null);
    setShowNew(true);
  }

  async function handleCreate() {
    if (busy || !newTagTypeId) return;
    setBusy(true);
    setModalError(null);
    try {
      const g = groups?.find((x) => x.tagType.id === newTagTypeId);
      let body = BLANK_BODY;
      if (startFrom === 'paste') body = pasteBody;
      if (startFrom === 'copy') {
        const cur = g?.versions.find((v) => v.isCurrent) ?? groups?.flatMap((x) => x.versions).find((v) => v.isCurrent);
        if (cur) body = (await tagsJson<TemplateDetail>(`/api/tags/templates/${cur.id}`)).body;
      }
      const r = await tagsJson<{ id: string; version: number }>('/api/tags/templates', {
        body: { tagTypeId: newTagTypeId, name: newName.trim(), dpi: newDpi, widthDots: Number(newW), heightDots: Number(newH), body },
      });
      setShowNew(false);
      setModalError(null);
      setFeedback(`Created ${newName.trim()} v${r.version}.`);
      await loadGroups();
      navigate(`/tags/templates/${r.id}`);
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) setModalError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const tabStyle = {
    height: 40,
    padding: '0 14px',
    display: 'flex',
    alignItems: 'center',
    borderBottom: '2px solid transparent',
    font: '600 14px Inter, sans-serif',
    color: '#4A5A78',
    textDecoration: 'none',
  } as const;

  return (
    <AppShell activeModule="tags">
      <PageHeader
        module="tags"
        breadcrumbs={[{ label: 'RFID' }, { label: 'Tags & Printing', to: '/tags/print' }, { label: 'ZPL templates' }]}
        hideSampleLabel={!detail?.isExample}
        sampleLabel="Example template"
        title={detail ? `${detail.tagTypeName}` : 'ZPL templates'}
        count={detail ? `· template v${detail.version}${detail.isCurrent ? ' (current)' : ''}` : undefined}
        actions={
          detail && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              <button type="button" onClick={() => void handleTestDownload()} style={secondaryBtn}>
                Test download (sample asset)
              </button>
              {canManage && (
                <>
                  <button
                    type="button"
                    disabled={!dirty}
                    onClick={() => {
                      setDraft(null);
                      setEditingRaw(false);
                      setErrorNotice(null);
                      setFeedback('Discarded unsaved edits.');
                    }}
                    style={disabledStyle(secondaryBtn, !dirty)}
                  >
                    Discard changes
                  </button>
                  <button type="button" onClick={() => void handleSave()} disabled={busy} style={disabledStyle(primaryBtn, busy)}>
                    Save as v{nextVersion}
                  </button>
                </>
              )}
            </div>
          )
        }
      />

      <div role="tablist" aria-label="Tags and printing" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, borderBottom: '1px solid #E3E8F0' }}>
        <Link to="/tags/print" role="tab" aria-selected={false} style={tabStyle}>
          Print tags
        </Link>
        <Link to="/tags/batches" role="tab" aria-selected={false} style={tabStyle}>
          Print batches
        </Link>
        <Link to="/tags/jobs" role="tab" aria-selected={false} style={tabStyle}>
          Tagging jobs
        </Link>
        <Link to="/tags/types" role="tab" aria-selected={false} style={tabStyle}>
          Tag types
        </Link>
        <button
          type="button"
          role="tab"
          aria-selected
          style={{ ...tabStyle, border: 0, borderBottom: '2px solid #7C3AED', background: 'transparent', color: '#5B21B6', cursor: 'pointer' }}
        >
          ZPL templates
        </button>
      </div>

      {loadError && <ErrorBanner message={loadError} onRetry={() => void loadGroups()} />}
      {errorNotice && <Notice tone="error" onDismiss={() => setErrorNotice(null)}>{errorNotice}</Notice>}
      {feedback && <Notice onDismiss={() => setFeedback(null)}>{feedback}</Notice>}

      {!groups ? (
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          <CardSkeleton lines={6} />
          <CardSkeleton lines={9} />
        </div>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
          {/* Left: templates grouped by tag type */}
          <nav
            aria-label="Templates by tag type"
            style={{ ...cardStyle, flex: '1 1 238px', maxWidth: 290, padding: 8, gap: 2 }}
          >
            {groups.map((g) => {
              const cur = g.versions.find((v) => v.isCurrent);
              const isActiveGroup = g.tagType.id === detail?.tagTypeId;
              const target = cur ?? g.versions[0];
              return (
                <div key={g.tagType.id} style={{ display: 'flex', flexDirection: 'column' }}>
                  {target ? (
                    <Link
                      to={`/tags/templates/${target.id}`}
                      aria-current={isActiveGroup ? 'page' : undefined}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 2,
                        padding: 10,
                        borderRadius: 9,
                        background: isActiveGroup ? '#F3EEFE' : 'transparent',
                        color: isActiveGroup ? '#5B21B6' : '#0B1B3F',
                        textDecoration: 'none',
                      }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 600 }}>{g.tagType.name}</span>
                      <span style={{ fontSize: 12, color: isActiveGroup ? '#5B21B6' : '#6B7A95' }}>
                        {cur ? `v${cur.version} · ${cur.encodesEpc ? 'encodes EPC' : 'barcode + QR'}${cur.isExample ? ' · example' : ''}` : 'No current version'}
                      </span>
                    </Link>
                  ) : (
                    <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{ fontSize: 13, fontWeight: 600, color: '#6B7A95' }}>{g.tagType.name}</span>
                      {canManage ? (
                        <button type="button" style={{ border: 0, background: 'transparent', padding: 0, textAlign: 'left', font: '600 12px Inter, sans-serif', color: '#1F5EFF', cursor: 'pointer' }} onClick={() => openNew(g.tagType.id)}>
                          Create template →
                        </button>
                      ) : (
                        <span style={{ fontSize: 12, color: '#6B7A95' }}>No template</span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {canManage && (
              <button
                type="button"
                onClick={() => openNew(detail?.tagTypeId)}
                style={{ marginTop: 6, height: 38, border: '1px dashed #C9B6F5', borderRadius: 9, background: '#FFFFFF', font: '600 13px Inter, sans-serif', color: '#5B21B6', cursor: 'pointer' }}
              >
                + New template
              </button>
            )}
          </nav>

          {/* Editor */}
          <section style={{ ...cardStyle, flex: '999 1 480px' }} aria-label="ZPL editor">
            {!detail ? (
              <CardSkeleton lines={9} />
            ) : (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, fontSize: 13, color: '#4A5A78' }}>
                  <span>
                    <strong style={{ color: '#0B1B3F' }}>{detail.dpi} dpi</strong> · {detail.widthDots} × {detail.heightDots} dots
                  </span>
                  <span>Encodes EPC: {validation.checks && source.includes('{{epc}}') ? 'yes (^RFW)' : 'no'}</span>
                  <span>
                    Saved {formatWhen(detail.createdAt)} · {detail.createdBy}
                  </span>
                  {detail.approvedBy && <span>Approved by {detail.approvedBy}</span>}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: '#6B7A95' }}>Insert:</span>
                  {PLACEHOLDERS.map((ph) => (
                    <button key={ph} type="button" disabled={!canManage} onClick={() => insertPlaceholder(ph)} style={disabledStyle({ ...smallBtn, ...monoStyle, color: '#5B21B6' }, !canManage)}>
                      {ph}
                    </button>
                  ))}
                </div>
                {editingRaw ? (
                  <textarea
                    aria-label="ZPL template source"
                    value={source}
                    onChange={(e) => {
                      setDraft(e.target.value);
                      setErrorNotice(null);
                    }}
                    rows={Math.max(10, lines.length + 2)}
                    spellCheck={false}
                    style={{ ...monoStyle, fontSize: 13, padding: 12, borderRadius: 10, border: '1px solid #D5DCE8', background: '#0B1B3F', color: '#E3E8F0', resize: 'vertical' }}
                  />
                ) : (
                  <>
                  {canManage && (
                    <button type="button" style={{ ...smallBtn, alignSelf: 'flex-start' }} onClick={() => setEditingRaw(true)}>
                      Edit ZPL source
                    </button>
                  )}
                  <div
                    onClick={() => canManage && setEditingRaw(true)}
                    style={{ background: '#0B1B3F', borderRadius: 10, padding: '10px 0', overflowX: 'auto', cursor: canManage ? 'text' : 'default' }}
                  >
                    {lines.map((l) => (
                      <div key={l.n} style={{ display: 'flex', gap: 12, ...monoStyle, fontSize: 13, lineHeight: '22px', whiteSpace: 'pre' }}>
                        <span style={{ width: 32, textAlign: 'right', color: '#6B7A95', flex: 'none' }}>{l.n}</span>
                        <span>
                          <span style={{ color: '#7DD3FC' }}>{l.cmd}</span>
                          <span style={{ color: '#E3E8F0' }}>{l.rest}</span>
                          {l.ph && <span style={{ color: '#FBBF24', fontWeight: 700 }}>{l.ph}</span>}
                          <span style={{ color: '#E3E8F0' }}>{l.tail}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                  </>
                )}
                {canManage && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
                    <label style={{ flex: '1 1 260px', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
                      Version note (optional)
                      <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What changed in this version" style={inputStyle} />
                    </label>
                    <label style={{ flex: '0 1 200px', display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
                      Sample asset for test
                      <input value={sampleCode} onChange={(e) => setSampleCode(e.target.value)} placeholder="e.g. AST-000427" style={inputStyle} />
                    </label>
                  </div>
                )}
              </>
            )}
          </section>

          {/* Right: safety + versions */}
          <div style={{ flex: '1 1 300px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <section style={cardStyle} aria-label="Safety checks">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h2 style={h2Style}>Safety checks</h2>
                <span style={{ fontSize: 13, fontWeight: 600, color: passed === 5 ? '#126B34' : '#9B1C1C' }}>{passed} of 5 passed</span>
              </div>
              {checks.map((c) => (
                <div key={c.label} style={{ display: 'flex', gap: 8, fontSize: 13, alignItems: 'flex-start' }}>
                  <span aria-hidden="true" style={{ color: c.passed ? '#16A34A' : '#DC2626', fontWeight: 700 }}>
                    {c.passed ? '✓' : '✗'}
                  </span>
                  <span>
                    {c.label}
                    {!c.passed && c.detail && <span style={{ display: 'block', color: '#9B1C1C', fontSize: 12 }}>{c.detail}</span>}
                  </span>
                </div>
              ))}
              <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>The server runs the same checks again when you save, generate a batch, or test-render.</p>
            </section>

            <section style={cardStyle} aria-label="Versions">
              <h2 style={h2Style}>Versions</h2>
              {(group?.versions ?? []).map((v) => {
                const isOpen = v.id === detail?.id;
                return (
                  <div key={v.id} style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: 8, borderRadius: 8, background: isOpen ? '#F7F3FF' : 'transparent' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                      <Link to={`/tags/templates/${v.id}`} style={{ fontWeight: 700, fontSize: 13 }}>
                        v{v.version}
                        {v.isCurrent ? ' · current' : ''}
                        {v.isExample ? ' · example' : ''}
                      </Link>
                      <span style={{ fontSize: 12, color: '#6B7A95' }}>{formatWhen(v.createdAt)}</span>
                    </div>
                    <span style={{ fontSize: 12, color: '#4A5A78' }}>
                      {v.notes ?? 'No note'} · {v.createdBy} · {v.batchesUsing} batch{v.batchesUsing === 1 ? '' : 'es'}
                      {v.approvedBy ? ` · approved by ${v.approvedBy}` : ''}
                    </span>
                  </div>
                );
              })}
              {detail && canManage && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {!detail.isCurrent && (
                    <button type="button" style={smallBtn} disabled={busy} onClick={() => void handleMakeCurrent()}>
                      Make v{detail.version} current
                    </button>
                  )}
                  {!detail.approvedBy && (
                    <button type="button" style={smallBtn} disabled={busy} onClick={() => void handleApprove()}>
                      Approve v{detail.version}
                    </button>
                  )}
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      <ModalWindow
        open={showNew}
        onClose={() => {
          setShowNew(false);
          setModalError(null);
        }}
        module="tags"
        title="New ZPL template"
        subtitle="Saved as version 1 for the chosen tag type and made current."
        footer={
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button
              type="button"
              style={secondaryBtn}
              onClick={() => {
                setShowNew(false);
                setModalError(null);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              style={disabledStyle(primaryBtn, busy || !newTagTypeId || newName.trim().length < 2 || (startFrom === 'paste' && pasteBody.trim().length < 6))}
              disabled={busy || !newTagTypeId || newName.trim().length < 2 || (startFrom === 'paste' && pasteBody.trim().length < 6)}
              onClick={() => void handleCreate()}
            >
              {busy ? 'Creating…' : 'Create template'}
            </button>
          </div>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {modalError && <Notice tone="error">{modalError}</Notice>}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
            Tag type
            <select value={newTagTypeId} onChange={(e) => setNewTagTypeId(e.target.value)} style={inputStyle}>
              {(groups ?? []).map((g) => (
                <option key={g.tagType.id} value={g.tagType.id}>
                  {g.tagType.name} ({g.versions.length} version{g.versions.length === 1 ? '' : 's'})
                </option>
              ))}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
            Template name
            <input value={newName} onChange={(e) => setNewName(e.target.value)} style={inputStyle} />
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
              DPI
              <select value={newDpi} onChange={(e) => setNewDpi(Number(e.target.value) as 203 | 300 | 600)} style={inputStyle}>
                <option value={203}>203 dpi</option>
                <option value={300}>300 dpi</option>
                <option value={600}>600 dpi</option>
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
              Width (dots)
              <input value={newW} inputMode="numeric" onChange={(e) => setNewW(e.target.value)} style={inputStyle} />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
              Height (dots)
              <input value={newH} inputMode="numeric" onChange={(e) => setNewH(e.target.value)} style={inputStyle} />
            </label>
          </div>
          <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <legend style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Start from</legend>
            {(
              [
                { key: 'copy', label: 'Copy the current template' },
                { key: 'paste', label: 'Paste ZPL from your label software' },
                { key: 'blank', label: 'Blank (^XA … ^XZ)' },
              ] as const
            ).map((o) => (
              <label key={o.key} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                <input type="radio" name="startFrom" checked={startFrom === o.key} onChange={() => setStartFrom(o.key)} />
                {o.label}
              </label>
            ))}
          </fieldset>
          {startFrom === 'paste' && (
            <textarea
              aria-label="Pasted ZPL"
              value={pasteBody}
              onChange={(e) => setPasteBody(e.target.value)}
              rows={8}
              spellCheck={false}
              style={{ ...monoStyle, padding: 10, borderRadius: 8, border: '1px solid #D5DCE8' }}
            />
          )}
        </div>
      </ModalWindow>
    </AppShell>
  );
}
