import { Link } from 'react-router-dom';
import { inputStyle } from '../audits/auditsUi';
import { noteStyle } from '../devices/devicesUi';
import { api, type AuditSettings, type SettingsAll } from './settingsApi';
import { Card, Check, Field, grid, HistoryCard, NumberInput, SaveBar, useDraft, useReportDirty, useSave } from './settingsUi';

const MISPLACED = { flag_to_move: 'Flag it so someone moves it', move_automatically: 'Move it to where it was found', ignore: 'Ignore it' } as const;

export function AuditRulesSection({ all, tick, onSaved, onDirty }: { all: SettingsAll; tick: number; onSaved: (text: string) => void; onDirty: (d: boolean) => void }) {
  const { draft, set, reset, dirty } = useDraft<AuditSettings>(all.audit, all.audit.version);
  useReportDirty(dirty, onDirty);
  const save = useSave();
  const can = all.can.manage;
  const valid = draft.defaultFrequencyDays >= 1 && draft.autoCompleteIdleSeconds >= 3 && draft.reviewerNoteOverPct >= 0 && draft.reviewerNoteOverPct <= 100;
  return (
    <>
      <Card title="Audit rules" help="These apply to every new audit and to every approval.">
        <div style={grid}>
          <Field label="Default audit frequency (days)" hint="For locations that have no frequency of their own. Sets the next due date.">
            <NumberInput label="Default audit frequency in days" value={draft.defaultFrequencyDays} min={1} max={365} disabled={!can} onChange={(n) => set({ defaultFrequencyDays: n })} />
          </Field>
          <Field label="Finish a count after idle (seconds)" hint="The handheld offers to finish when no tag is read for this long.">
            <NumberInput label="Finish a count after idle seconds" value={draft.autoCompleteIdleSeconds} min={3} max={120} disabled={!can} onChange={(n) => set({ autoCompleteIdleSeconds: n })} />
          </Field>
          <Field label="Reviewer note needed when missing is above (%)" hint="A manual approval must have a note when more than this share is missing.">
            <NumberInput label="Reviewer note needed above percent missing" value={draft.reviewerNoteOverPct} min={0} max={100} disabled={!can} onChange={(n) => set({ reviewerNoteOverPct: n })} />
          </Field>
          <Field label="Asset found in the wrong location" hint="What happens when the audit is approved.">
            <select style={inputStyle} value={draft.misplacedAction} disabled={!can} onChange={(e) => set({ misplacedAction: e.target.value as AuditSettings['misplacedAction'] })}>
              {Object.entries(MISPLACED).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
        </div>
        <Check checked={draft.foundFromLostAutoRecover} disabled={!can} onChange={(v) => set({ foundFromLostAutoRecover: v })} label="Close a missing case when the asset is found in an audit" />
        <SaveBar dirty={dirty && valid} busy={save.busy} error={save.error} canManage={can} onSave={() => void save.run(() => api('/api/settings/audit-rules', 'PUT', draft), () => onSaved('Audit rules saved.'))} onDiscard={() => { reset(); save.clear(); }} />
      </Card>
      <p style={noteStyle}>Rules for missing assets (watch days, write-off approvers) are in <Link to="/missing" style={{ textDecoration: "underline" }}>Missing</Link> under “Missing rules”. Rules for transfers, check-outs and disposals are in <Link to="/operations" style={{ textDecoration: "underline" }}>Operations</Link> under “Operations rules”.</p>
      <HistoryCard sections={['audit_rules']} tick={tick} />
    </>
  );
}
