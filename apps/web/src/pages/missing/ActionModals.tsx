import { useEffect, useState, type ReactNode } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { disabledStyle, inputStyle, labelStyle, Notice, primaryBtn, secondaryBtn, smallBtn } from '../audits/auditsUi';
import { api, dateLabel, money, num, type MissingCase, type MissingOptions, type WriteOff, type WriteOffPreview } from './missingApi';
import { StepChips, WRITE_OFF_TONE } from './MissingViews';
import { dangerBtn, Pill } from './missingUi';

interface BaseProps {
  options: MissingOptions;
  onClose: () => void;
  onDone: (message: string) => void;
}

/** Shared submit state: one request at a time, server message shown in the window. */
function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return { busy, error, run };
}

const textArea = { ...inputStyle, height: 'auto', padding: 10, resize: 'vertical' } as const;
const box = { display: 'flex', flexDirection: 'column', gap: 6, padding: 12, borderRadius: 10, background: '#F7F9FC', fontSize: 13, maxHeight: 160, overflowY: 'auto' } as const;
const column = { display: 'flex', flexDirection: 'column', gap: 14 } as const;

function Frame({ title, subtitle, onClose, footer, children }: { title: string; subtitle: string; onClose: () => void; footer: ReactNode; children: ReactNode }) {
  return (
    <ModalWindow open onClose={onClose} module="missing" title={title} subtitle={subtitle} width={580} topOffset={80} footer={footer}>
      <div style={column}>{children}</div>
    </ModalWindow>
  );
}

const CaseList = ({ cases }: { cases: MissingCase[] }) => (
  <div style={box} tabIndex={0} aria-label="Selected assets">
    {cases.map((c) => (
      <span key={c.id}><strong>{c.assetCode}</strong> {c.name} · missing {c.days} day{c.days === 1 ? '' : 's'}</span>
    ))}
  </div>
);

// ---------------------------------------------------------------------------
export function WriteOffModal({ options, cases, onClose, onDone }: BaseProps & { cases: MissingCase[] }) {
  const [preview, setPreview] = useState<WriteOffPreview | null>(null);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const { busy, error, run } = useSubmit();
  const [loadError, setLoadError] = useState<string | null>(null);
  const caseIds = cases.map((c) => c.id);

  useEffect(() => {
    api<WriteOffPreview>('/api/missing/writeoffs/preview', 'POST', { caseIds }).then(setPreview).catch((e: Error) => setLoadError(e.message));
  }, [caseIds.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  const blocked = !preview || preview.alreadyRequested.length > 0 || !reason || busy;
  return (
    <Frame
      title="Request write-off"
      subtitle={`${cases.length} missing asset${cases.length === 1 ? '' : 's'}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
          <button
            type="button"
            style={disabledStyle(dangerBtn, blocked)}
            disabled={blocked}
            onClick={() =>
              void run(async () => {
                const r = await api<{ requests: Array<{ code: string }> }>('/api/missing/writeoffs', 'POST', { caseIds, reasonCode: reason, note });
                onDone(`${r.requests.map((x) => x.code).join(', ')} sent for approval.`);
              })
            }
          >
            Send for approval
          </button>
        </>
      }
    >
      {(error || loadError) && <Notice tone="error">{error ?? loadError}</Notice>}
      <CaseList cases={cases} />
      {preview?.warnings.length ? <Notice tone="warning">{preview.warnings.join(' ')}</Notice> : null}
      {preview?.alreadyRequested.length ? <Notice tone="error">Already on a request: {preview.alreadyRequested.join(', ')}. Remove them from the selection.</Notice> : null}
      {preview && preview.groups.length > 1 && <Notice tone="info">This makes {preview.groups.length} requests, one for each branch.</Notice>}
      <label style={labelStyle}>
        <span>Reason <span style={{ fontWeight: 400, color: '#A61B1B' }}>Required</span></span>
        <select value={reason} onChange={(e) => setReason(e.target.value)} style={inputStyle}>
          <option value="">Choose a reason</option>
          {options.writeOffReasons.map((r) => (
            <option key={r.code} value={r.code}>{r.label}</option>
          ))}
        </select>
      </label>
      <label style={labelStyle}>
        Evidence and notes
        <textarea rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Audits checked, people asked, CCTV reviewed…" style={textArea} />
      </label>
      {preview?.groups.map((g) => (
        <div key={g.branchName} style={column}>
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: 12, borderRadius: 10, background: '#FDEEEE', fontSize: 13 }}>
            <span>Book value to write off{preview.groups.length > 1 ? ` · ${g.branchName}` : ''}</span>
            <strong>{money(options.currency, g.value, 2)}</strong>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Pill tone="blue">You</Pill>
            {g.chain.map((role) => (
              <span key={role} style={{ display: 'contents' }}>
                <span aria-hidden="true" style={{ color: '#4A5A78' }}>→</span>
                <Pill tone="grey">{role}</Pill>
              </span>
            ))}
          </div>
        </div>
      ))}
    </Frame>
  );
}

// ---------------------------------------------------------------------------
export function ReAuditModal({ options, cases, onClose, onDone }: BaseProps & { cases: MissingCase[] }) {
  const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString('en-CA');
  const [due, setDue] = useState(tomorrow);
  const [assignee, setAssignee] = useState('');
  const { busy, error, run } = useSubmit();
  const places = Array.from(new Set(cases.map((c) => c.lastSeenPath ?? 'Unknown location')));
  return (
    <Frame
      title="Re-audit location"
      subtitle={`${places.length} location${places.length === 1 ? '' : 's'} where these were last seen`}
      onClose={onClose}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
          <button
            type="button"
            style={disabledStyle(primaryBtn, busy || !due)}
            disabled={busy || !due}
            onClick={() =>
              void run(async () => {
                const r = await api<{ tasksCreated: number; tasksReused: number }>('/api/missing/cases/re-audit', 'POST', { caseIds: cases.map((c) => c.id), dueDate: due, assigneeUserId: assignee || null });
                onDone(`Re-audit planned: ${r.tasksCreated} new task(s), ${r.tasksReused} already open. See Audits.`);
              })
            }
          >
            Plan re-audit
          </button>
        </>
      }
    >
      {error && <Notice tone="error">{error}</Notice>}
      <div style={box} tabIndex={0} aria-label="Locations">{places.map((p) => <span key={p}>{p}</span>)}</div>
      <label style={labelStyle}>Due date<input type="date" value={due} onChange={(e) => setDue(e.target.value)} style={inputStyle} /></label>
      <label style={labelStyle}>
        Assign to
        <select value={assignee} onChange={(e) => setAssignee(e.target.value)} style={inputStyle}>
          <option value="">Any counter in the branch</option>
          {options.assignees.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
      </label>
      <Notice tone="info">A location that already has an open task is not given a second one.</Notice>
    </Frame>
  );
}

// ---------------------------------------------------------------------------
export function RecoverModal({ options, cases, onClose, onDone }: BaseProps & { cases: MissingCase[] }) {
  const [note, setNote] = useState('');
  const [locationId, setLocationId] = useState('');
  const { busy, error, run } = useSubmit();
  const blocked = busy || note.trim().length < 3;
  return (
    <Frame
      title="Mark recovered"
      subtitle="Use this only when a handheld could not read the tag"
      onClose={onClose}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
          <button
            type="button"
            style={disabledStyle(primaryBtn, blocked)}
            disabled={blocked}
            onClick={() =>
              void run(async () => {
                const r = await api<{ recovered: number }>('/api/missing/cases/recover', 'POST', { caseIds: cases.map((c) => c.id), note: note.trim(), locationId: locationId || null });
                onDone(`${r.recovered} asset(s) marked recovered.`);
              })
            }
          >
            Mark recovered
          </button>
        </>
      }
    >
      {error && <Notice tone="error">{error}</Notice>}
      <CaseList cases={cases} />
      <label style={labelStyle}>
        <span>How was it found? <span style={{ fontWeight: 400, color: '#A61B1B' }}>Required</span></span>
        <textarea rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} style={textArea} />
      </label>
      <label style={labelStyle}>
        Found at
        <select value={locationId} onChange={(e) => setLocationId(e.target.value)} style={inputStyle}>
          <option value="">Not recorded</option>
          {options.locations.map((l) => (
            <option key={l.id} value={l.id}>{'· '.repeat(Math.max(0, l.depth - 1))}{l.name}</option>
          ))}
        </select>
      </label>
    </Frame>
  );
}

// ---------------------------------------------------------------------------
export function ReasonModal({ options, cases, onClose, onDone }: BaseProps & { cases: MissingCase[] }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useSubmit();
  return (
    <Frame
      title="Set missing reason"
      subtitle={`${cases.length} missing asset${cases.length === 1 ? '' : 's'}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
          <button
            type="button"
            style={disabledStyle(primaryBtn, busy)}
            disabled={busy}
            onClick={() =>
              void run(async () => {
                for (const c of cases) await api(`/api/missing/cases/${c.id}`, 'PATCH', { reasonCode: reason || null });
                onDone(`Reason saved for ${cases.length} asset(s).`);
              })
            }
          >
            Save reason
          </button>
        </>
      }
    >
      {error && <Notice tone="error">{error}</Notice>}
      <CaseList cases={cases} />
      <label style={labelStyle}>
        Reason
        <select value={reason} onChange={(e) => setReason(e.target.value)} style={inputStyle}>
          <option value="">No reason</option>
          {options.missingReasons.map((r) => (
            <option key={r.code} value={r.code}>{r.label}</option>
          ))}
        </select>
      </label>
      <span style={{ fontSize: 12, color: '#4A5A78' }}>Add or change reasons in Masters.</span>
    </Frame>
  );
}

// ---------------------------------------------------------------------------
export function WriteOffDetailModal({ request: w, onClose, onDone }: { request: WriteOff; onClose: () => void; onDone: (message: string) => void }) {
  const [comment, setComment] = useState('');
  const { busy, error, run } = useSubmit();
  const decide = (decision: 'approved' | 'rejected') =>
    void run(async () => {
      const r = await api<{ status: string }>(`/api/missing/writeoffs/${w.id}/decision`, 'POST', { decision, comment: comment.trim() || undefined });
      onDone(
        decision === 'rejected' ? `${w.code} rejected. The assets are back in the Workbench.`
          : r.status === 'completed' ? `${w.code} approved. The assets are written off.` : `${w.code}: your step is approved.`,
      );
    });

  return (
    <Frame
      title={w.code}
      subtitle={`${w.requestedBy} · ${w.branchName} · ${dateLabel(w.createdAt)}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Close</button>
          {w.canCancel && (
            <button type="button" style={disabledStyle(secondaryBtn, busy)} disabled={busy} onClick={() => void run(async () => { await api(`/api/missing/writeoffs/${w.id}/cancel`, 'POST', {}); onDone(`${w.code} cancelled.`); })}>
              Cancel request
            </button>
          )}
          {w.canDecide && (
            <>
              <button type="button" style={disabledStyle(dangerBtn, busy || !comment.trim())} disabled={busy || !comment.trim()} onClick={() => decide('rejected')}>Reject</button>
              <button type="button" style={disabledStyle(primaryBtn, busy)} disabled={busy} onClick={() => decide('approved')}>Approve</button>
            </>
          )}
        </>
      }
    >
      {error && <Notice tone="error">{error}</Notice>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Pill tone={WRITE_OFF_TONE[w.status]}>{w.statusLabel}</Pill>
        <StepChips steps={w.steps} />
      </div>
      <div style={box} tabIndex={0} aria-label="Assets on this request">
        {w.assets.map((a) => (
          <span key={a.assetId}><strong>{a.assetCode}</strong> {a.name}</span>
        ))}
      </div>
      {w.bookValue !== null && (
        <div style={{ display: 'flex', justifyContent: 'space-between', padding: 12, borderRadius: 10, background: '#FDEEEE', fontSize: 13 }}>
          <span>Book value · {num(w.assetCount)} asset(s)</span>
          <strong>{money(w.currency ?? '', w.bookValue, 2)}</strong>
        </div>
      )}
      <span style={{ fontSize: 13 }}><strong>Reason:</strong> {w.reason}</span>
      {w.note && <span style={{ fontSize: 13 }}><strong>Evidence and notes:</strong> {w.note}</span>}
      {w.steps.filter((s) => s.approver).map((s) => (
        <span key={s.step} style={{ fontSize: 13, color: '#33415C' }}>
          {s.roleName}: {s.decision} by {s.approver} on {dateLabel(s.decidedAt)}{s.comment ? ` · "${s.comment}"` : ''}
        </span>
      ))}
      {w.blockedReason && <Notice tone="info">{w.blockedReason}</Notice>}
      {w.canDecide && (
        <label style={labelStyle}>
          Comment (required to reject)
          <textarea rows={2} maxLength={500} value={comment} onChange={(e) => setComment(e.target.value)} style={textArea} />
        </label>
      )}
    </Frame>
  );
}

// ---------------------------------------------------------------------------
export function RulesModal({ options, onClose, onDone }: BaseProps) {
  const s = options.settings;
  const [buckets, setBuckets] = useState(s.ageBucketDays.join(', '));
  const [suggest, setSuggest] = useState(String(s.writeoffSuggestAfterDays));
  const [watchDays, setWatchDays] = useState(String(s.defaultWatchDays));
  const [dedupe, setDedupe] = useState(String(s.hitDedupeMinutes));
  const [refresh, setRefresh] = useState(String(s.liveRefreshSeconds));
  const [chain, setChain] = useState(options.chain.map((c) => c.roleId));
  const { busy, error, run } = useSubmit();
  const days = buckets.split(',').map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0);
  const blocked = busy || days.length === 0 || chain.length === 0 || chain.some((c) => !c);
  const field = (label: string, value: string, set: (v: string) => void) => (
    <label style={labelStyle}>{label}<input type="number" min={0} value={value} onChange={(e) => set(e.target.value)} style={inputStyle} /></label>
  );

  return (
    <Frame
      title="Missing rules"
      subtitle="Applies to the whole company"
      onClose={onClose}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
          <button
            type="button"
            style={disabledStyle(primaryBtn, blocked)}
            disabled={blocked}
            onClick={() =>
              void run(async () => {
                await api('/api/missing/rules', 'PUT', {
                  ageBucketDays: days,
                  writeoffSuggestAfterDays: Number(suggest),
                  defaultWatchDays: Number(watchDays),
                  hitDedupeMinutes: Number(dedupe),
                  liveRefreshSeconds: Number(refresh),
                  approvalRoleIds: chain,
                });
                onDone('Missing rules saved.');
              })
            }
          >
            Save rules
          </button>
        </>
      }
    >
      {error && <Notice tone="error">{error}</Notice>}
      <label style={labelStyle}>Age bucket limits in days, separated by commas<input value={buckets} onChange={(e) => setBuckets(e.target.value)} style={inputStyle} /></label>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
        {field('Suggest write-off after (days)', suggest, setSuggest)}
        {field('Default watch period (days)', watchDays, setWatchDays)}
        {field('One hit per handheld every (minutes)', dedupe, setDedupe)}
        {field('Refresh the page every (seconds)', refresh, setRefresh)}
      </div>
      <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Write-off approval chain</legend>
        {chain.map((roleId, i) => (
          <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <select aria-label={`Approval step ${i + 1}`} value={roleId} onChange={(e) => setChain(chain.map((c, j) => (j === i ? e.target.value : c)))} style={{ ...inputStyle, flex: 1 }}>
              <option value="">Choose a role</option>
              {options.roles.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
            <button type="button" style={disabledStyle(smallBtn, chain.length === 1)} disabled={chain.length === 1} onClick={() => setChain(chain.filter((_, j) => j !== i))}>Remove</button>
          </div>
        ))}
        {chain.length < 4 && <button type="button" style={{ ...smallBtn, alignSelf: 'flex-start' }} onClick={() => setChain([...chain, ''])}>Add step</button>}
      </fieldset>
      <Notice tone="info">Requests already waiting keep the chain they started with.</Notice>
    </Frame>
  );
}
