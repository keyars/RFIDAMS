import { useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, Modal, Pressable, ScrollView, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icon';
import { PinnedFooter } from '../../ui/PinnedFooter';
import { useTheme } from '../../theme/ThemeProvider';
import { handheldFile } from '../../api/client';
import { useDevice } from '../../device/deviceStore';
import { useShell } from '../../state/shellStore';
import { reader, requireScanner } from '../../reader';
import { dateInZone, formatDate, timeInZone } from '../../dashboard/dates';
import { int } from '../../dashboard/format';
import { useLocal } from '../../inventory/hooks';
import { setLocationOffline, useOfflineBusy } from '../../inventory/offline';
import { trailFn } from '../../tasks/load';
import { useTasks } from '../../tasks/useTasks';
import { taskAction } from '../../tasks/actions';
import { KIND_COLOR, KIND_LABEL, dueLabel, type TaskRow } from '../../tasks/model';
import { Bar, Caps, FactTable, Pill, pctLabel } from './parts';

type Params = { id?: string; kind?: string };
const WHAT: Record<string, string> = { assigned: 'Assigned', started: 'Started', submitted: 'Submitted for review', approved: 'Approved', rejected: 'Sent back for a re-audit' };
const sizeText = (b: number) => (b >= 1_048_576 ? `${(b / 1_048_576).toFixed(1)} MB` : b >= 1024 ? `${Math.round(b / 1024)} KB` : `${b} B`);

/** T-02: one task, with what to do next. Same frame for all five types; every value comes from the synced row. */
export function T02Task() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { id, kind } = (useRoute().params ?? {}) as Params;
  const { data, loading, error, reload, today, timeZone, dateFormat } = useTasks();
  const t = useMemo(() => data?.find((r) => r.id === id && (!kind || r.kind === kind)) ?? null, [data, id, kind]);
  const going = useRef(false);

  const extra = useLocal(async (db) => {
    if (!t) return null;
    const raw = t.raw;
    const trail = await trailFn(db);
    const path: string | null = raw.location_path ?? (t.locationId ? (await db.all<{ path: string | null }>('SELECT path FROM locations WHERE id = ?', [t.locationId]))[0]?.path ?? null : null);
    const scope = trail(path).join(' · ');
    const onHandheld = path ? Number((await db.all<{ n: number }>("SELECT count(*) AS n FROM assets WHERE (location_path = ? OR location_path LIKE ? || '.%') AND status <> 'disposed'", [path, path]))[0]?.n ?? 0) : 0;
    let counts: { found: number; unknown: number; misplaced: number; missing: number; savedAt: number | null } | null = null;
    if (raw.local?.sessionId) {
      const by = await db.all<{ class: string; n: number; last: number | null }>('SELECT class, count(DISTINCT coalesce(asset_id, epc)) AS n, max(last_seen) AS last FROM scan_reads WHERE session_id = ? GROUP BY class', [raw.local.sessionId]);
      const n = (k: string) => Number(by.find((b) => b.class === k)?.n ?? 0);
      const savedAt = by.reduce<number | null>((m, b) => (b.last && (!m || b.last > m) ? b.last : m), null) ?? raw.local.savedAt ?? null;
      const found = n('found') + n('found_from_lost');
      counts = { found, unknown: n('unknown'), misplaced: n('misplaced'), missing: Math.max(0, Number(raw.local.expected ?? 0) - found), savedAt };
    }
    return { scope, onHandheld, counts, path };
  }, [t?.key, t?.status, data]);

  const busy = useOfflineBusy((s) => (t?.locationId ? !!s.busy[t.locationId] : false));
  const user = useDevice((s) => s.user);

  if (!t) {
    return (
      <ScreenFrame routeId="T-02" frame="inner" title="Task">
        <View style={{ flex: 1, padding: 16, gap: 12 }}>
          {loading && !data ? <ActivityIndicator /> : error ? (
            <><EmptyState title="Could not read this task" hint={error} /><Button label="Try again" onPress={() => void reload()} /></>
          ) : (
            <><EmptyState title="This task is no longer assigned to you" hint="It was finished, cancelled or given to someone else. The list updates with every sync." /><Button label="Back" kind="secondary" onPress={() => nav.goBack()} /></>
          )}
        </View>
      </ScreenFrame>
    );
  }

  const raw = t.raw;
  const action = taskAction(t);
  const due = today ? dueLabel(t, today, dateFormat) : { text: '', late: false };
  const dueText = !t.due ? 'No due date' : t.done ? `Due ${formatDate(t.due, dateFormat, false)}` : due.text === 'Today' || due.text === 'Tomorrow' ? `Due ${due.text.toLowerCase()}` : due.late ? due.text : `Due ${due.text}`;
  const when = (iso: string | null | undefined) => {
    if (!iso) return '—';
    const d = dateInZone(iso, timeZone);
    return `${d === today ? 'Today' : formatDate(d, dateFormat, false)} ${timeInZone(iso, timeZone)}`;
  };

  const go = () => {
    if (!action || 'blocked' in action || going.current) return;
    if (!reader.integrated && t.kind === 'audit') {
      going.current = true;
      nav.navigate('MA-01', { locationId: t.locationId ?? undefined, locationName: t.place ?? undefined });
      setTimeout(() => { going.current = false; }, 800);
      return;
    }
    if (action.scanner && !requireScanner()) return;
    going.current = true;
    nav.navigate(action.route, action.params);
    setTimeout(() => { going.current = false; }, 800);
  };
  const download = async () => {
    if (!t.locationId) return;
    const r = await setLocationOffline(t.locationId, 'add');
    if (!r.ok) Alert.alert('Could not download this place', r.error);
    else void extra.reload();
  };

  // ---- the top card ----
  const audit = t.kind === 'audit';
  const local = extra.data?.counts ?? null;
  const expected = Number(raw.local?.expected ?? raw.expected_count ?? 0);
  const found = local ? local.found : Number(raw.found_count ?? 0);
  const missingNow = local ? local.missing : Number(raw.missing_count ?? 0);
  const pct = audit ? (t.progress ?? (expected ? (found / expected) * 100 : 0)) : t.progress;
  const countsLine = audit && (local || raw.latest_session_id)
    ? [`${int(found)} of ${int(expected)} found`, `${int(local ? local.unknown : Number(raw.unknown_count ?? 0))} unknown`, `${int(local ? local.misplaced : Number(raw.misplaced_count ?? 0))} misplaced`,
       local?.savedAt ? `last saved ${timeInZone(local.savedAt, timeZone)}` : raw.session_updated_at ? `last saved ${when(raw.session_updated_at).replace(/^Today /, '')}` : null].filter(Boolean).join(' · ')
    : null;
  const tagging = t.kind === 'tagging';
  const showBar = (audit && (t.status === 'in_progress' || !!local)) || (tagging && t.status !== 'open');

  const top = (
    <View style={{ gap: 8, padding: 14, borderRadius: 16, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: KIND_COLOR[t.kind].bg }}><AppText size={12} weight={800} color={KIND_COLOR[t.kind].fg}>{KIND_LABEL[t.kind]}</AppText></View>
        {t.chip ? <Pill label={t.chip.label} tone={t.chip.tone} /> : t.progress !== null ? <Pill label="In progress" tone="success" /> : null}
        <View style={{ flex: 1 }} />
        <AppText size={14} weight={800} color={due.late ? c.dangerText : c.text}>{dueText}</AppText>
      </View>
      {showBar && pct !== null ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}><Bar pct={pct} height={8} /><AppText size={15} weight={800}>{pctLabel(pct)}</AppText></View> : null}
      {countsLine ? <AppText size={13} color={c.muted}>{countsLine}</AppText> : null}
      {tagging ? <AppText size={13} color={c.muted}>{`${int(Number(raw.done_count ?? 0))} of ${int(Number(raw.target_count ?? 0))} tagged · ${int(Number(raw.skipped_count ?? 0))} skipped · ${int(Number(raw.problem_count ?? 0))} with a problem`}</AppText> : null}
    </View>
  );

  // ---- the facts per type ----
  const offline = extra.data ? (
    extra.data.onHandheld > 0 ? `Downloaded ✓ · ${int(extra.data.onHandheld)} assets` : (
      <Pressable accessibilityRole="button" disabled={busy} onPress={() => void download()} hitSlop={8}>
        <AppText size={14} weight={800} color={c.primary} style={{ textAlign: 'right' }}>{busy ? 'Downloading…' : 'Not on this handheld · Download'}</AppText>
      </Pressable>
    )
  ) : '—';
  const assignedTo = raw.assigned_user_name ? `${raw.assigned_user_name}${raw.assigned_to_this_device ? ' · this handheld' : ''}` : raw.assigned_to_this_device ? `${user?.name ?? 'You'} · this handheld` : raw.assigned_team ? String(raw.assigned_team) : 'Anyone in the branch';
  const facts: Array<[string, React.ReactNode]> = (() => {
    switch (t.kind) {
      case 'audit': return [
        ['Scope', extra.data?.scope || raw.location_name || '—'],
        ['Categories', Array.isArray(raw.category_names) && raw.category_names.length ? raw.category_names.join(', ') : 'All'],
        ['Expected', `${int(expected)} ${expected === 1 ? 'asset' : 'assets'}`],
        ['Assigned by', raw.assigned_by_name ? [raw.assigned_by_name, raw.assigned_by_role].filter(Boolean).join(' · ') : '—'],
        ['Assigned to', assignedTo],
        ['Offline', offline],
      ];
      case 'tagging': return [
        ['Job', raw.job_code ?? '—'],
        ['Method', raw.method ? String(raw.method).replace(/_/g, ' ') : '—'],
        ...(raw.batch_code ? [['Batch', String(raw.batch_code)] as [string, string]] : []),
        ['Scope', raw.scope_label || extra.data?.scope || raw.location_name || 'Any place'],
        ['To tag', `${int(Number(raw.target_count ?? 0))} assets`],
        ['Skipped / Problems', `${int(Number(raw.skipped_count ?? 0))} skipped · ${int(Number(raw.problem_count ?? 0))} problem`],
        ['Offline', t.locationId ? offline : '—'],
      ];
      case 'transfer': return [
        ['Transfer', raw.transfer_code ?? '—'], ['From', raw.from_branch_name ?? '—'], ['To', raw.to_branch_name ?? '—'], ['Assets', int(Number(raw.item_count ?? 0))],
        ['Needed by', raw.needed_by ? formatDate(raw.needed_by, dateFormat) : 'No date'], ['Your side', raw.outgoing ? 'Sending' : 'Receiving'],
      ];
      case 'return': return [
        ['Person', [raw.employee_name, raw.employee_code].filter(Boolean).join(' · ') || '—'],
        ['Asset', <Pressable key="a" accessibilityRole="link" onPress={() => nav.navigate('I-08', { id: raw.asset_id })} hitSlop={8}><AppText size={14} weight={800} color={c.primary} style={{ textAlign: 'right' }}>{[raw.asset_code, raw.asset_name].filter(Boolean).join(' · ')}</AppText></Pressable>],
        ['Out since', when(raw.checked_out_at)], ['Due back', raw.due_at ? when(raw.due_at) : 'No date'], ['Code', raw.checkout_code ?? '—'],
      ];
      case 'find': {
        const places = (raw.places ?? []) as Array<{ oldest: string | null }>;
        const oldest = places.map((p) => p.oldest).filter(Boolean).sort()[0] as string | undefined;
        return [['Missing', int(Number(raw.total ?? 0))], ['Places', int(places.length)], ['Missing since', oldest ? formatDate(dateInZone(oldest, timeZone), dateFormat) : '—']];
      }
    }
  })();

  const rejectNote: { who: string | null; note: string } | null = audit && t.status === 're_audit'
    ? (() => { const ev = (raw.activity ?? []).find((e: any) => e.what === 'rejected'); const note = ev?.note ?? raw.review_comment; return note ? { who: ev?.who ?? raw.reviewer_name ?? null, note } : null; })()
    : null;
  const files = (audit ? raw.files ?? [] : []) as Array<{ id: string; fileId: string; name: string | null; mime: string; size: number; caption: string | null }>;
  const activity = (audit ? raw.activity ?? [] : []) as Array<{ at: string; what: string; who: string | null; note?: string | null }>;
  const findMissing = audit && missingNow > 0 && !t.done && t.locationId && (t.status === 'in_progress' || t.status === 'on_hold' || !!local);

  const title = audit ? `Audit · ${(extra.data?.scope ?? '').split(' · ').slice(-2).join(' · ') || raw.location_name || 'Place'}` : t.title;
  const sub = audit ? [raw.plan_name ?? (raw.re_audit_of_task_id ? 'Re-audit' : 'Spot check'), raw.task_code ? `task ${raw.task_code}` : null].filter(Boolean).join(' · ') : t.sub;

  return (
    <ScreenFrame routeId="T-02" frame="inner" title={title} sub={sub}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: 24 }}>
        {top}
        {rejectNote ? (
          <View style={{ padding: 14, borderRadius: 14, backgroundColor: c.dangerTint, gap: 4 }}>
            <AppText size={13} weight={800} color={c.dangerText}>Sent back for a re-audit</AppText>
            <AppText size={14} color={c.dangerText}>{rejectNote.who ? <AppText size={14} weight={800} color={c.dangerText}>{rejectNote.who}: </AppText> : null}{rejectNote.note}</AppText>
          </View>
        ) : null}
        <FactTable rows={facts} />
        {t.kind === 'find' ? (
          <>
            <Caps>Places</Caps>
            <View style={{ borderRadius: 16, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder }}>
              {(raw.places ?? []).map((p: any, i: number) => (
                <Pressable key={p.locationId} accessibilityRole="button" onPress={() => { if (requireScanner()) nav.navigate('SC-08', { locationId: p.locationId }); }} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingHorizontal: 14, borderTopWidth: i ? 1 : 0, borderTopColor: c.line }}>
                  <AppText size={15} weight={700} style={{ flex: 1 }} numberOfLines={2}>{p.name}</AppText>
                  <AppText size={14} weight={800} color={c.dangerText}>{int(p.count)} missing</AppText>
                  <Icon name="chevronRight" size={16} color={c.faint} />
                </Pressable>
              ))}
            </View>
          </>
        ) : null}
        {audit && raw.assigner_note ? (
          <>
            <Caps>{`Notes from ${raw.assigned_by_name ?? 'the planner'}`}</Caps>
            <View style={{ padding: 14, borderRadius: 14, backgroundColor: '#FEF9E7', borderWidth: 1, borderColor: '#F6E3A1' }}><AppText size={15} color="#6B4E07">{raw.assigner_note}</AppText></View>
          </>
        ) : null}
        {files.length ? (<><Caps>Attachments</Caps><Attachments taskId={t.id} files={files} /></>) : null}
        {activity.length ? (
          <>
            <Caps>Activity</Caps>
            <View style={{ borderRadius: 16, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder }}>
              {activity.map((e, i) => (
                <View key={`${e.at}:${e.what}:${i}`} style={{ flexDirection: 'row', gap: 10, padding: 12, borderTopWidth: i ? 1 : 0, borderTopColor: c.line }}>
                  <View style={{ width: 8, height: 8, borderRadius: 4, marginTop: 6, backgroundColor: e.what === 'rejected' ? c.danger : e.what === 'approved' ? c.success : c.primary }} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <AppText size={14} weight={700}>{WHAT[e.what] ?? e.what}{e.who ? ` · ${e.who}` : ''}</AppText>
                    {e.note ? <AppText size={13} color={c.textSecondary}>{e.note}</AppText> : null}
                    <AppText size={12} color={c.muted}>{when(e.at)}</AppText>
                  </View>
                </View>
              ))}
            </View>
          </>
        ) : null}
        {action && 'blocked' in action ? <View style={{ padding: 12, borderRadius: 14, backgroundColor: c.warningTint }}><AppText size={14} weight={700} color={c.warningText}>{action.blocked}</AppText></View> : null}
        {!action && audit && (t.status === 'to_review' || t.status === 'approved') ? <AppText size={13} color={c.muted} style={{ textAlign: 'center' }}>{t.status === 'approved' ? 'This audit is approved. Nothing more to do.' : 'Your report is with the reviewer. You will be told if it is sent back.'}</AppText> : null}
      </ScrollView>
      {(action && !('blocked' in action)) || findMissing ? (
        <PinnedFooter>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            {findMissing ? <View style={{ flex: 1 }}><Button label="Find missing" kind="dangerSoft" onPress={() => { if (requireScanner()) nav.navigate('SC-08', { locationId: t.locationId }); }} /></View> : null}
            {action && !('blocked' in action) ? <View style={{ flex: findMissing ? 1.6 : 1 }}><Button label={action.label} color={t.kind === 'audit' ? '#16A34A' : undefined} onPress={go} /></View> : null}
          </View>
        </PinnedFooter>
      ) : null}
    </ScreenFrame>
  );
}

function Attachments({ taskId, files }: { taskId: string; files: Array<{ id: string; fileId: string; name: string | null; mime: string; size: number; caption: string | null }> }) {
  const { c } = useTheme();
  const online = useShell((s) => s.online);
  const [shown, setShown] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const open = async (fileId: string, mime: string) => {
    if (!mime.startsWith('image/')) { Alert.alert('Open on the web', 'Documents open on the web. Photos open here.'); return; }
    const dv = useDevice.getState();
    if (!online || !dv.server || !dv.deviceId || !dv.token) { Alert.alert('You are offline', 'Connect to Wi-Fi to open this photo.'); return; }
    setBusy(fileId);
    try {
      const f = await handheldFile(`audit-tasks/${taskId}/files/${fileId}?branch=${dv.workingBranch?.id ?? ''}`, { server: dv.server, deviceId: dv.deviceId, token: dv.token });
      setShown(`data:${f.mime};base64,${f.base64}`);
    } catch (e) { Alert.alert('Could not open the file', e instanceof Error ? e.message : 'Try again.'); } finally { setBusy(null); }
  };
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
      {files.map((f) => {
        const img = f.mime.startsWith('image/');
        return (
          <Pressable key={f.id} accessibilityRole="button" accessibilityLabel={`Open ${f.caption || f.name || 'file'}`} disabled={busy === f.fileId} onPress={() => void open(f.fileId, f.mime)}
            style={{ flexGrow: 1, flexBasis: '45%', flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 14, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder }}>
            {busy === f.fileId ? <ActivityIndicator /> : <Icon name={img ? 'camera' : 'file'} size={22} color={c.primary} />}
            <View style={{ flex: 1 }}>
              <AppText size={14} weight={800} numberOfLines={1}>{f.caption || f.name || 'File'}</AppText>
              <AppText size={12} color={c.muted}>{img ? 'Photo' : sizeText(f.size)}</AppText>
            </View>
          </Pressable>
        );
      })}
      <Modal visible={!!shown} transparent animationType="fade" onRequestClose={() => setShown(null)}>
        <Pressable accessibilityLabel="Close photo" onPress={() => setShown(null)} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.9)', alignItems: 'center', justifyContent: 'center' }}>
          {shown ? <Image source={{ uri: shown }} style={{ width: '100%', height: '80%' }} resizeMode="contain" /> : null}
          <AppText size={14} color="#FFFFFF" style={{ marginTop: 12 }}>Tap to close</AppText>
        </Pressable>
      </Modal>
    </View>
  );
}

export type { TaskRow };
