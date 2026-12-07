import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { deleteUnfinishedAudit } from '../../scan/sessions';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Icon } from '../../ui/Icon';
import { ProgressRing } from '../../ui/ProgressRing';
import { Button } from '../../ui/Button';
import { useTheme } from '../../theme/ThemeProvider';
import { useSync } from '../../sync/syncStore';
import { useDevice } from '../../device/deviceStore';
import { openDb } from '../../data/db/open';
import { useLocal } from '../../inventory/hooks';
import { readLocations } from '../../inventory/tree';
import { useAudit } from '../../scan/useAudit';
import { buildReport, clockText } from '../../scan/report';
import { submitAudit } from '../../scan/submit';
import { dateInZone, formatDate } from '../../dashboard/dates';
import { int } from '../../dashboard/format';
import { KIND_COLOR } from './kinds';
import { PreviewRibbon } from './PreviewRibbon';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const weekday = (ymd: string) => WEEKDAYS[new Date(`${ymd}T00:00:00Z`).getUTCDay()] ?? '';

type Sent = { status: string; failed: string | null; server: { found: number; expected: number; missing: number; misplaced: number; unknown: number; foundFromLost: number; pendingDecisions: number; foundPct: number; status: string } | null };

/** SC-10: the final report of an audit. Confirm and submit only when nothing is pending and the box is ticked. */
export function SC10Report() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { sessionId } = (useRoute().params ?? {}) as { sessionId?: string };
  const settings = useSync((s) => s.settings);
  const user = useDevice((s) => s.user);
  const deviceName = useDevice((s) => s.deviceName);
  const { session, version, bump, reload, error, loading } = useAudit(sessionId);
  const locs = useLocal(readLocations, []);
  const [ticked, setTicked] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<Sent | null>(null);

  const nameOf = (id: string) => locs.data?.find((l) => l.id === id)?.name?.trim() ?? null;
  const report = useMemo(() => (session ? buildReport(session, session.locationName, nameOf) : null), [session, version, locs.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // While waiting to send, look at the upload now and then.
  const status = session?.status;
  useEffect(() => {
    if (!session || !['queued', 'uploaded'].includes(status ?? '')) return;
    let off = false;
    const look = async () => {
      const db = await openDb();
      const row = (await db.all<{ status: string; server_result: string | null }>('SELECT status, server_result FROM scan_sessions WHERE id = ?', [session.id]))[0];
      const failed = (await db.all<{ last_error: string | null }>("SELECT last_error FROM outbox WHERE entity_id = ? AND status = 'failed'", [session.id]))[0];
      const waiting = (await db.all<{ last_error: string | null }>("SELECT last_error FROM outbox WHERE entity_id = ? AND status IN ('waiting', 'sending')", [session.id]))[0];
      let server: Sent['server'] = null;
      try { server = row?.server_result ? JSON.parse(row.server_result) : null; } catch { server = null; }
      if (!off) setSent({ status: row?.status ?? 'queued', failed: failed?.last_error ?? (waiting?.last_error ? `Will try again: ${waiting.last_error}` : null), server });
      if (row?.status === 'uploaded' && status !== 'uploaded' && !off) void reload();
    };
    void look();
    const t = setInterval(() => void look(), 2500);
    return () => { off = true; clearInterval(t); };
  }, [session, status, reload]);

  if (error) return <ScreenFrame routeId="SC-10" frame="inner" title="Audit report"><View style={{ padding: 16, gap: 12 }}><PreviewRibbon /><AppText weight={800} size={18}>Could not open this report</AppText><AppText color={c.muted}>{error}</AppText><Button label="Go back" kind="secondary" onPress={() => nav.goBack()} /></View></ScreenFrame>;
  if (loading || !session || !report) return <ScreenFrame routeId="SC-10" frame="inner" title="Audit report"><View style={{ padding: 32, alignItems: 'center' }}><ActivityIndicator color={c.primary} /></View></ScreenFrame>;

  const tz = settings?.company.timeZone ?? 'UTC';
  const fmt = settings?.company.dateFormat ?? 'DD MMM YYYY';
  const when = session.finished ?? Date.now();
  const ymd = dateInZone(when, tz);
  const sub = `${session.locationName} · ${weekday(ymd)} ${formatDate(ymd, fmt)}`;
  const counts = report.counts;
  const found = counts.found + counts.foundFromLost;
  const editable = session.status === 'on_hold';
  const submitted = session.status === 'queued' || session.status === 'uploaded';
  const noteText = note ?? session.note;
  const ready = editable && ticked && report.pending === 0;

  const go = (to: string) => nav.navigate('Main', { screen: to });
  const back = async (tab?: string) => { await session.reopen(Date.now()); nav.replace('SC-03', { sessionId: session.id, tab }); };
  const submit = async () => {
    if (busy) return;
    if (report.pending > 0) { setMsg(`${int(report.pending)} item${report.pending === 1 ? '' : 's'} still need a decision.`); return; }
    if (!ticked) { setMsg('Tick the box to confirm this report is correct.'); return; }
    setBusy(true); setMsg(null);
    try {
      await session.setNote(noteText);
      const e = await submitAudit(await openDb(), session, ticked);
      if (e) setMsg(e); else bump();
    } catch (e) { setMsg(e instanceof Error ? e.message : 'Could not submit.'); }
    finally { setBusy(false); }
  };

  const strip = submitted
    ? (sent?.status === 'uploaded' ? { bg: c.successTint, fg: c.successText, text: 'Submitted · waiting for the reviewer' } : sent?.failed && !sent.failed.startsWith('Will try again') ? { bg: c.dangerTint, fg: c.dangerText, text: 'Could not be sent' } : { bg: c.primaryTint, fg: c.primary, text: 'Submitted on this handheld · sending…' })
    : { bg: c.warningTint, fg: c.warningText, text: 'Not submitted yet · the audit stays on hold until you confirm' };

  return (
    <ScreenFrame routeId="SC-10" frame="inner" title="Audit report" sub={sub}>
      <PreviewRibbon />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled">
        <View accessibilityRole="alert" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: 14, backgroundColor: strip.bg }}>
          <View style={{ width: 8, height: 16, borderRadius: 4, backgroundColor: strip.fg }} />
          <AppText weight={800} size={14} color={strip.fg} style={{ flex: 1 }}>{strip.text}</AppText>
        </View>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16, padding: 14, borderRadius: 16, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder }}>
          <ProgressRing fraction={counts.pct / 100} size={96} stroke={9}><AppText head weight={800} size={20}>{Math.round(counts.pct)}%</AppText></ProgressRing>
          <View style={{ flex: 1, gap: 2 }}>
            <AppText head weight={800} size={20}>{int(found)} of {int(counts.expected)} found</AppText>
            <AppText size={14} color={c.muted}>{int(counts.tagsRead)} tags read · {clockText(session.elapsedMs(when))} scanning</AppText>
            <AppText size={14} color={c.muted} numberOfLines={1}>{[user?.name, deviceName].filter(Boolean).join(' · ')}</AppText>
          </View>
        </View>

        <View style={{ borderRadius: 16, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder, overflow: 'hidden' }}>
          {report.kinds.map((k, i) => {
            const col = KIND_COLOR[k.kind];
            const todo = k.pending > 0;
            const row = (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderTopWidth: i ? 1 : 0, borderTopColor: c.line, opacity: k.count === 0 ? 0.6 : 1 }}>
                <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: col.fg }} />
                <View style={{ flex: 1 }}>
                  <AppText head weight={800} size={16}>{k.label} · {int(k.count)}</AppText>
                  <AppText size={13} weight={600} color={todo ? c.dangerText : k.count === 0 ? c.muted : c.successText}>{k.outcome}</AppText>
                </View>
                {k.count > 0 && !todo ? <Icon name="check" size={18} color={c.success} /> : todo && editable ? <AppText size={20} color={c.faint}>›</AppText> : null}
              </View>
            );
            return todo && editable ? <Pressable key={k.kind} accessibilityRole="button" accessibilityLabel={`${k.label}, ${k.pending} need action. Open them`} onPress={() => void back(k.kind)}>{row}</Pressable> : <View key={k.kind}>{row}</View>;
          })}
        </View>

        {editable ? (
          <>
            <TextInput value={noteText} onChangeText={(t) => setNote(t.slice(0, 1000))} onEndEditing={() => void session.setNote(noteText)} placeholder="Note for the reviewer (optional)…" placeholderTextColor={c.faint} multiline maxLength={1000} accessibilityLabel="Note for the reviewer" style={{ minHeight: 88, borderRadius: 14, borderWidth: 1, borderColor: c.cardBorder, backgroundColor: c.card, padding: 14, fontSize: 16, color: c.text, textAlignVertical: 'top' }} />
            {noteText.length >= 900 ? <AppText size={13} color={c.muted} style={{ textAlign: 'right' }}>{noteText.length} / 1000</AppText> : null}
            <Pressable accessibilityRole="button" onPress={() => void back()} style={{ minHeight: 44, justifyContent: 'center' }}><AppText weight={800} color={c.primary}>‹ Back to the audit (keep scanning or change decisions)</AppText></Pressable>
            <Button
              label="Delete unfinished audit"
              kind="dangerSoft"
              tall={false}
              onPress={() => {
                Alert.alert(
                  'Delete unfinished audit?',
                  `Permanently delete this unfinished audit for ${session.locationName}? All unsaved scans for this session will be removed.`,
                  [
                    { text: 'Cancel', style: 'cancel' },
                    {
                      text: 'Delete audit',
                      style: 'destructive',
                      onPress: () => {
                        void openDb().then((db) => deleteUnfinishedAudit(db, session.id)).then(() => go('D-01'));
                      },
                    },
                  ],
                );
              }}
            />
          </>
        ) : (
          <View style={{ gap: 10 }}>
            {session.note ? <View style={{ padding: 14, borderRadius: 14, backgroundColor: c.card, borderWidth: 1, borderColor: c.cardBorder }}><AppText size={13} weight={800} color={c.textSecondary}>YOUR NOTE</AppText><AppText>{session.note}</AppText></View> : null}
            {sent?.failed ? <View style={{ padding: 14, borderRadius: 14, backgroundColor: sent.failed.startsWith('Will try again') ? c.warningTint : c.dangerTint }}><AppText weight={800} color={sent.failed.startsWith('Will try again') ? c.warningText : c.dangerText}>{sent.failed}</AppText></View> : null}
            {sent?.server ? <ServerNumbers phone={counts} server={sent.server} /> : null}
            <AppText size={13} color={c.muted}>Changes to assets, such as moves and missing cases, are applied when a reviewer approves this audit.</AppText>
          </View>
        )}
        {msg ? <AppText accessibilityRole="alert" weight={800} color={c.dangerText}>{msg}</AppText> : null}
      </ScrollView>

      <View style={{ padding: 16, paddingTop: 10, gap: 10, backgroundColor: c.bg, borderTopWidth: 1, borderTopColor: c.cardBorder }}>
        {editable ? (
          <>
            <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: ticked }} onPress={() => { setTicked(!ticked); setMsg(null); }} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
              <View style={{ width: 28, height: 28, borderRadius: 8, borderWidth: 2, borderColor: ticked ? c.success : c.inputBorder, backgroundColor: ticked ? c.success : c.card, alignItems: 'center', justifyContent: 'center' }}>{ticked ? <Icon name="check" size={18} color="#FFFFFF" /> : null}</View>
              <AppText weight={700} size={15}>I confirm this report is correct</AppText>
            </Pressable>
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <Pressable accessibilityRole="button" onPress={() => go('D-01')} style={{ flex: 1, minHeight: 56, borderRadius: 16, borderWidth: 2, borderColor: c.inputBorder, backgroundColor: c.card, alignItems: 'center', justifyContent: 'center' }}><AppText head weight={800} size={16} color={c.warningText}>Keep on hold</AppText></Pressable>
              <Pressable accessibilityRole="button" accessibilityState={{ disabled: !ready }} onPress={() => void submit()} style={{ flex: 1.2, minHeight: 56, borderRadius: 16, backgroundColor: ready ? c.success : '#B8E4C8', alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 }}>{busy ? <ActivityIndicator color="#FFFFFF" /> : null}<AppText head weight={800} size={16} color="#FFFFFF">Confirm and submit</AppText></Pressable>
            </View>
          </>
        ) : <Button label="Done" onPress={() => go('D-01')} />}
      </View>
    </ScreenFrame>
  );
}

function ServerNumbers({ phone, server }: { phone: { found: number; foundFromLost: number; missing: number; misplaced: number; unknown: number; expected: number }; server: NonNullable<Sent['server']> }) {
  const { c } = useTheme();
  const rows: Array<[string, number, number]> = [['Found', phone.found, server.found], ['Missing', phone.missing, server.missing], ['Unknown', phone.unknown, server.unknown], ['Misplaced', phone.misplaced, server.misplaced], ['From lost', phone.foundFromLost, server.foundFromLost]];
  const differ = rows.filter((r) => r[1] !== r[2]);
  return (
    <View style={{ padding: 14, borderRadius: 14, backgroundColor: server.pendingDecisions > 0 ? c.warningTint : c.card, borderWidth: 1, borderColor: c.cardBorder, gap: 4 }}>
      <AppText weight={800} color={server.pendingDecisions > 0 ? c.warningText : c.text}>{server.pendingDecisions > 0 ? `${server.pendingDecisions} item${server.pendingDecisions === 1 ? '' : 's'} still need a decision on the web` : 'The server counted the same'}</AppText>
      {differ.length ? differ.map(([n, p, s]) => <AppText key={n} size={13} color={c.muted}>{n}: this handheld {int(p)}, server {int(s)}</AppText>) : null}
      {differ.length ? <AppText size={13} color={c.muted}>The server checks every tag again against the whole register, so a few differences can happen when a tag belongs to a place not on this handheld.</AppText> : null}
    </View>
  );
}
