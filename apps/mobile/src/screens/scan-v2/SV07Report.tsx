import { useCallback, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';
import { ProgressStrip, SV } from '../../components/scan-v2';
import {
  loadAuditSnapshotV2,
  submitAuditSessionV2,
  type AuditSnapshotV2,
  type AuditTabKey,
} from '../../scan-v2/auditEngine';

/** SV-07: Audit Report (ToDecide & Ready states, §8.5 & §9). */
export function SV07Report() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const sessionId: string = route.params?.sessionId ?? '';
  const userName = useDevice((s) => s.user?.name ?? 'Counter');
  const deviceName = useDevice((s) => s.deviceName ?? 'Handheld');

  const [snap, setSnap] = useState<AuditSnapshotV2 | null>(null);
  const [note, setNote] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    if (!sessionId) return;
    const db = await openDb();
    const s = await loadAuditSnapshotV2(db, sessionId);
    if (s) setSnap(s);
  }, [sessionId]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const jumpToTab = (tab: AuditTabKey) => {
    nav.navigate('SV-03', { sessionId, initialTab: tab });
  };

  const handleSubmit = async () => {
    if (!snap || !confirmed || submitting) return;
    if (snap.pending > 0 && note.trim().length === 0) {
      Alert.alert('Note required', `Add a note explaining the ${snap.pending} open items before submitting.`);
      return;
    }
    setSubmitting(true);
    try {
      const db = await openDb();
      const res = await submitAuditSessionV2(db, sessionId, { confirmed, note });
      if (!res.ok) {
        Alert.alert('Cannot submit yet', res.error ?? 'Check your audit report and try again.');
        return;
      }
      Alert.alert('Audit saved', 'Your audit report and stats have been saved to history and queued to sync.', [
        { text: 'OK', onPress: () => nav.navigate('SV-01') },
      ]);
    } finally {
      setSubmitting(false);
    }
  };

  const pending = snap?.pending ?? 0;
  const hasNote = note.trim().length > 0;
  const canSubmit = confirmed && (pending === 0 || hasNote) && !submitting;
  const r = snap?.report;

  const lineRow = (
    dotColor: string,
    title: string,
    sub: string,
    openCount: number,
    tab?: AuditTabKey,
  ) => (
    <Pressable
      key={title}
      disabled={!tab || openCount === 0}
      onPress={() => tab && jumpToTab(tab)}
      style={styles.reportRow}
    >
      <View style={[styles.dot, { backgroundColor: dotColor }]} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText size={15} weight={800} color={SV.ink}>{title}</AppText>
        <AppText size={12} color={SV.muted} style={{ marginTop: 2 }}>{sub}</AppText>
      </View>
      {openCount > 0 ? (
        <View style={styles.openPill}>
          <AppText size={12} weight={800} color={SV.redDark}>{openCount} to decide ›</AppText>
        </View>
      ) : (
        <AppText size={18} weight={800} color={SV.auditGreen}>✓</AppText>
      )}
    </Pressable>
  );

  return (
    <ScreenFrame
      routeId="SV-07"
      frame="inner"
      title="Audit report"
      sub={snap ? `${snap.locationName} · ${new Date(snap.startedAt).toDateString()}` : ''}
    >
      <View style={styles.root}>
        <ScrollView contentContainerStyle={styles.body}>
          {/* On-hold amber banner */}
          <View style={styles.holdBanner}>
            <AppText size={13} weight={800} color={SV.amberDark} style={{ lineHeight: 19 }}>
              {pending > 0
                ? `Not submitted · ${pending} ${pending === 1 ? 'item still needs' : 'items still need'} a decision. The audit stays on hold until you confirm.`
                : 'Not submitted yet · the audit stays on hold until you confirm.'}
            </AppText>
          </View>

          {/* Summary ring card */}
          {snap ? (
            <View style={styles.summaryWrap}>
              <ProgressStrip
                tone="green"
                progress={snap.expectedCount > 0 ? snap.found.length / snap.expectedCount : 0}
                state="done"
                title={`${snap.found.length.toLocaleString()} of ${snap.expectedCount.toLocaleString()} found`}
                subtitle={`${snap.totalReads.toLocaleString()} tags read · ${userName} · ${deviceName}`}
                statusLabel={pending === 0 ? 'Ready' : 'On hold'}
              />
              {r && r.taggedDuringAudit > 0 ? (
                <AppText size={13} weight={800} color={SV.assignPurple} style={{ paddingHorizontal: 14, paddingBottom: 10 }}>
                  Includes {r.taggedDuringAudit} {r.taggedDuringAudit === 1 ? 'asset' : 'assets'} tagged during this audit
                </AppText>
              ) : null}
            </View>
          ) : null}

          <AppText size={12} weight={800} color={SV.muted} style={{ letterSpacing: 0.6 }}>
            WHAT WAS DECIDED
          </AppText>

          {snap && r ? (
            <View style={styles.card}>
              {lineRow(
                SV.auditGreen,
                `Found · ${snap.found.length}`,
                r.taggedDuringAudit > 0
                  ? `${r.foundRead} read + ${r.taggedDuringAudit} tagged during this audit`
                  : `${r.foundRead} read`,
                0,
              )}
              {lineRow(
                SV.red,
                `Missing · ${snap.missing.length}`,
                `${r.missingConfirmed} confirmed missing`,
                snap.pendingByTab.missing,
                'missing',
              )}
              {lineRow(
                SV.greyStripe,
                `Not tagged · ${snap.notTagged.length}`,
                `${r.notTaggedSeen} seen with no tag · ${r.notTaggedNotHere} not here`,
                snap.pendingByTab.not_tagged,
                'not_tagged',
              )}
              {lineRow(
                SV.assignPurple,
                `Unknown tags · ${snap.unknown.length}`,
                `${r.unknownAssigned} assigned · ${r.unknownIgnored} ignored${r.unknownWeak > 0 ? ` · ${r.unknownWeak} far-away reads not counted` : ''}`,
                snap.pendingByTab.unknown,
                'unknown',
              )}
              {lineRow(
                SV.amber,
                `Misplaced · ${snap.misplaced.length}`,
                `${r.misplacedMoved} moved here · ${r.misplacedFlagged} flagged to return${r.misplacedWeak > 0 ? ` · ${r.misplacedWeak} weak reads not counted` : ''}`,
                snap.pendingByTab.misplaced,
                'misplaced',
              )}
              {lineRow(
                SV.verifyBlue,
                `From lost · ${snap.fromLost.length}`,
                `${r.fromLostMarkedFound} marked found · ${r.fromLostMisplaced} misplaced`,
                snap.pendingByTab.from_lost,
                'from_lost',
              )}
              {r.tagsChanged > 0
                ? lineRow(SV.assignPurple, `Tags changed · ${r.tagsChanged}`, 'Replaced during this audit', 0)
                : null}
            </View>
          ) : null}

          {/* Reviewer note */}
          <View style={styles.noteCard}>
            <AppText size={13} weight={700} color={SV.ink}>
              {pending > 0 ? 'Note for reviewer (required to submit with open items)' : 'Note for reviewer (optional)'}
            </AppText>
            <TextInput
              value={note}
              onChangeText={setNote}
              placeholder={pending > 0 ? 'e.g. Partial audit — remaining assets yet to be tagged…' : 'Add any comment about this location…'}
              placeholderTextColor={SV.mutedLight}
              multiline
              style={styles.noteInput}
            />
          </View>

          {/* Confirmation tick */}
          <Pressable
            onPress={() => setConfirmed((v) => !v)}
            style={styles.confirmRow}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: confirmed }}
          >
            <View style={[styles.checkbox, confirmed && styles.checkboxChecked]}>
              {confirmed ? <AppText size={14} weight={800} color="#FFFFFF">✓</AppText> : null}
            </View>
            <AppText size={14} weight={600} color={SV.ink} style={{ flex: 1 }}>
              I confirm this audit count and all decisions above are accurate.
            </AppText>
          </Pressable>
        </ScrollView>

        {/* Sticky footer */}
        <View style={[styles.footer, { paddingBottom: Math.max(14, insets.bottom + 6) }]}>
          <AppText size={13} weight={700} color={canSubmit ? SV.auditGreenDark : SV.muted} style={{ textAlign: 'center' }}>
            {pending > 0 && !hasNote
              ? `Add a note above to submit with ${pending} open ${pending === 1 ? 'item' : 'items'}, or decide them first`
              : !confirmed
                ? 'Tick the confirmation box above to submit'
                : pending > 0
                  ? 'Ready to submit (with note)'
                  : 'Ready to submit'}
          </AppText>
          <View style={styles.footerBtns}>
            <Pressable onPress={() => nav.navigate('SV-01')} style={styles.holdBtn}>
              <AppText size={15} weight={800} color={SV.ink}>Keep on hold</AppText>
            </Pressable>
            <Pressable
              onPress={() => void handleSubmit()}
              disabled={!canSubmit}
              style={({ pressed }) => [
                styles.submitBtn,
                !canSubmit && { backgroundColor: '#CBD5E1' },
                pressed && canSubmit && { opacity: 0.85 },
              ]}
            >
              <AppText size={15} weight={800} color="#FFFFFF">Confirm and submit</AppText>
            </Pressable>
          </View>
        </View>
      </View>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: SV.bg },
  body: { padding: 14, gap: 12, paddingBottom: 28 },
  holdBanner: {
    backgroundColor: SV.amberSoft,
    borderWidth: 1,
    borderColor: '#FDE68A',
    borderRadius: 14,
    padding: 12,
  },
  summaryWrap: {
    backgroundColor: SV.card,
    borderRadius: 16,
    overflow: 'hidden',
  },
  card: {
    backgroundColor: SV.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: SV.border,
    overflow: 'hidden',
  },
  reportRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: SV.border,
    gap: 10,
  },
  dot: { width: 9, height: 9, borderRadius: 5 },
  openPill: {
    backgroundColor: SV.redSoft,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  noteCard: {
    backgroundColor: SV.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: SV.border,
    padding: 12,
    gap: 6,
  },
  noteInput: {
    minHeight: 56,
    fontSize: 14,
    color: SV.ink,
    textAlignVertical: 'top',
  },
  confirmRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 4,
  },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 7,
    borderWidth: 2,
    borderColor: SV.mutedLight,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: SV.card,
  },
  checkboxChecked: {
    backgroundColor: SV.auditGreen,
    borderColor: SV.auditGreen,
  },
  footer: {
    backgroundColor: SV.card,
    borderTopWidth: 1,
    borderColor: SV.border,
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 8,
  },
  footerBtns: { flexDirection: 'row', gap: 10 },
  holdBtn: {
    flex: 1,
    height: 48,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: SV.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: SV.card,
  },
  submitBtn: {
    flex: 1.35,
    height: 48,
    borderRadius: 14,
    backgroundColor: SV.auditGreen,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
