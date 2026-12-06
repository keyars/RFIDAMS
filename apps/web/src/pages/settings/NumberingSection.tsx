import { useEffect, useState } from 'react';
import { disabledStyle, inputStyle, Notice, primaryBtn, secondaryBtn, dangerOutlineBtn } from '../audits/auditsUi';
import { noteStyle } from '../devices/devicesUi';
import { useLoad } from '../operations/opsUi';
import { api, num, type NumberKind, type NumberRule, type NumberingData } from './settingsApi';
import { Card, Field, HistoryCard, Loading, NumberInput, useSave } from './settingsUi';

const RESET = { never: 'Never', yearly: 'Every year', monthly: 'Every month' } as const;

/** One pattern with its live example. The next number can only go up. */
function RuleEditor({ kind, rule, branchId, branchName, canManage, onSaved, onRemove, base }: { kind: NumberKind; rule: NumberRule | null; branchId: string | null; branchName?: string; canManage: boolean; onSaved: (t: string) => void; onRemove?: () => void; base?: NumberRule | null }) {
  const start = rule ?? base ?? null;
  const [pattern, setPattern] = useState(start?.pattern ?? '');
  const [next, setNext] = useState(start?.nextValue ?? 1);
  const [reset, setReset] = useState<NumberRule['resetPeriod']>(start?.resetPeriod ?? 'never');
  const [example, setExample] = useState(rule?.example ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const save = useSave();
  const dirty = !rule || pattern !== rule.pattern || next !== rule.nextValue || reset !== rule.resetPeriod;

  useEffect(() => {
    setPattern(start?.pattern ?? ''); setNext(start?.nextValue ?? 1); setReset(start?.resetPeriod ?? 'never'); setExample(rule?.example ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rule?.version, rule?.nextValue, rule?.pattern]);

  useEffect(() => {
    const t = setTimeout(() => {
      api<{ ok: boolean; example?: string; problem?: string }>('/api/settings/numbering/preview', 'POST', { pattern, seq: Number.isFinite(next) && next > 0 ? next : 1, branchId })
        .then((r) => { setProblem(r.ok ? null : r.problem ?? 'Not a valid pattern.'); if (r.ok) setExample(r.example ?? ''); })
        .catch(() => undefined);
    }, 250);
    return () => clearTimeout(t);
  }, [pattern, next, branchId]);

  const tooLow = rule && next < rule.nextValue;
  const ok = !problem && !tooLow && Number.isFinite(next) && next >= 1 && pattern.length >= 3;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 12, border: '1px solid #EEF1F6', borderRadius: 12 }}>
      {branchName && <strong style={{ fontSize: 13 }}>Branch rule: {branchName}</strong>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
        <Field label="Pattern" error={problem}><input style={{ ...inputStyle, fontFamily: 'ui-monospace, Menlo, monospace' }} aria-label={`${kind.label} pattern${branchName ? ` for ${branchName}` : ''}`} value={pattern} disabled={!canManage} onChange={(e) => setPattern(e.target.value)} /></Field>
        <Field label="Next number" error={tooLow ? `Cannot go below ${num(rule!.nextValue)}.` : null}><NumberInput label={`${kind.label} next number`} value={next} min={rule?.nextValue ?? 1} disabled={!canManage} onChange={setNext} /></Field>
        <Field label="Start again at 1">
          <select style={inputStyle} value={reset} disabled={!canManage} onChange={(e) => setReset(e.target.value as NumberRule['resetPeriod'])}>{Object.entries(RESET).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </Field>
      </div>
      <div style={{ fontSize: 13 }}>Next one will look like <strong style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>{example || '…'}</strong></div>
      {save.error && <div role="alert" style={{ fontSize: 13, color: '#B42318' }}>{save.error}</div>}
      {canManage && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" style={disabledStyle(primaryBtn, !ok || !dirty || save.busy)} disabled={!ok || !dirty || save.busy} onClick={() => void save.run(() => api(`/api/settings/numbering/${kind.kind}`, 'PUT', { pattern, nextValue: next, resetPeriod: reset, branchId, ...(rule && { version: rule.version }) }), () => onSaved(`${kind.label} numbering saved.`))}>{rule ? 'Save' : 'Create rule'}</button>
          {onRemove && <button type="button" style={dangerOutlineBtn} onClick={onRemove}>Remove branch rule</button>}
        </div>
      )}
    </div>
  );
}

function KindCard({ kind, data, canManage, onSaved }: { kind: NumberKind; data: NumberingData; canManage: boolean; onSaved: (t: string) => void }) {
  const [adding, setAdding] = useState('');
  const free = data.branches.filter((b) => !kind.branchRules.some((r) => r.branchId === b.id));
  const remove = (r: NumberRule) => api(`/api/settings/numbering/rule/${r.id}`, 'DELETE').then(() => onSaved('Branch rule removed.')).catch((e: Error) => window.alert(e.message));
  return (
    <Card title={kind.label} help={kind.help}>
      <RuleEditor kind={kind} rule={kind.rule} branchId={null} canManage={canManage} onSaved={onSaved} />
      {kind.branchRules.map((r) => <RuleEditor key={r.id} kind={kind} rule={r} branchId={r.branchId} branchName={r.branch ?? ''} canManage={canManage} onSaved={onSaved} onRemove={() => remove(r)} />)}
      {canManage && free.length > 0 && kind.rule && (
        adding ? (
          <RuleEditor kind={kind} rule={null} branchId={adding} branchName={free.find((b) => b.id === adding)?.name} canManage onSaved={(t) => { setAdding(''); onSaved(t); }} base={kind.rule} onRemove={() => setAdding('')} />
        ) : (
          <label style={{ fontSize: 12, display: 'flex', gap: 8, alignItems: 'center' }}>
            Different rule for a branch:
            <select aria-label={`Add a branch rule for ${kind.label}`} style={{ ...inputStyle, height: 32 }} value="" onChange={(e) => setAdding(e.target.value)}>
              <option value="">Choose a branch…</option>
              {free.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        )
      )}
    </Card>
  );
}

export function NumberingSection({ canManage, tick, onSaved }: { canManage: boolean; tick: number; onSaved: (text: string) => void }) {
  const [local, setLocal] = useState(0);
  const { data, error, reload } = useLoad(() => api<NumberingData>('/api/settings/numbering'), 'numbering', tick + local);
  if (!data) return <Loading error={error} retry={() => void reload()} />;
  const saved = (t: string) => { setLocal((n) => n + 1); onSaved(t); };
  return (
    <>
      <Notice tone="info">Pattern parts: {data.patternHelp}. A branch rule is used instead of the company rule for that branch. Numbers already given out are never changed.</Notice>
      {data.kinds.map((k) => <KindCard key={k.kind} kind={k} data={data} canManage={canManage} onSaved={saved} />)}
      <p style={noteStyle}>Asset IDs are made from the “Asset ID” rule above. Tag EPC values are made by the printing flow and are not set here.</p>
      <button type="button" style={{ ...secondaryBtn, alignSelf: 'flex-start' }} onClick={() => void reload()}>Refresh</button>
      <HistoryCard sections={['numbering']} tick={tick + local} />
    </>
  );
}
