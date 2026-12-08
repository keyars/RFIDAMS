import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import Svg, { Circle } from 'react-native-svg';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Icon } from '../../ui/Icon';
import { openDb } from '../../data/db/open';
import { reader } from '../../reader';
import { SV } from '../../components/scan-v2';

type ContinueItem = {
  kind: 'audit' | 'assign';
  id: string;
  locationId: string;
  locationName: string;
  done: number;
  total: number;
  pausedLabel: string;
};

type TodayTask = {
  id: string;
  kind: 'audit' | 'assign';
  locationId: string;
  locationName: string;
  dueLabel: string;
  status: string;
};

const MINI_SIZE = 46;
const MINI_STROKE = 5;
const MINI_R = (MINI_SIZE - MINI_STROKE) / 2;
const MINI_CIRC = 2 * Math.PI * MINI_R;

function MiniRing({ pct, color }: { pct: number; color: string }) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const offset = MINI_CIRC * (1 - clamped / 100);
  return (
    <View style={{ width: MINI_SIZE, height: MINI_SIZE, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={MINI_SIZE} height={MINI_SIZE} style={{ position: 'absolute' }}>
        <Circle cx={MINI_SIZE / 2} cy={MINI_SIZE / 2} r={MINI_R} stroke="#E2E8F0" strokeWidth={MINI_STROKE} fill="none" />
        <Circle
          cx={MINI_SIZE / 2}
          cy={MINI_SIZE / 2}
          r={MINI_R}
          stroke={color}
          strokeWidth={MINI_STROKE}
          fill="none"
          strokeDasharray={`${MINI_CIRC} ${MINI_CIRC}`}
          strokeDashoffset={offset}
          strokeLinecap="round"
          rotation={-90}
          origin={`${MINI_SIZE / 2}, ${MINI_SIZE / 2}`}
        />
      </Svg>
      <AppText size={11} weight={800} color={SV.ink}>{clamped}%</AppText>
    </View>
  );
}

/** SV-01: Scan v2 Hub — Audit, Assign tags, Verify, Continue last session, My tasks today. */
export function SV01Hub() {
  const nav = useNavigation<any>();
  const [cont, setCont] = useState<ContinueItem | null>(null);
  const [tasks, setTasks] = useState<TodayTask[]>([]);

  const loadHub = useCallback(async () => {
    try {
      const db = await openDb();
      const [pausedAudits, pausedRuns, auditTasks] = await Promise.all([
        db.all<{ id: string; location_id: string; location_name: string; expected_count: number; started_at: number; status: string }>(
          `SELECT id, location_id, location_name, expected_count, started_at, status
             FROM scan_sessions
            WHERE purpose = 'audit' AND status IN ('scanning', 'paused', 'on_hold')
            ORDER BY started_at DESC LIMIT 1`,
        ),
        db.all<{ id: string; scope_id: string | null; scope_label: string; done_count: number; target_count: number; started_at: number }>(
          `SELECT id, scope_id, scope_label, done_count, target_count, started_at
             FROM tag_runs
            WHERE status IN ('in_progress', 'paused')
            ORDER BY started_at DESC LIMIT 1`,
        ),
        db.all<{ id: string; location_id: string; due_date: string | null; status: string; loc_name: string | null }>(
          `SELECT t.id, t.location_id, t.due_date, t.status, l.name AS loc_name
             FROM audit_tasks t
             LEFT JOIN locations l ON l.id = t.location_id
            WHERE t.status IN ('not_started', 'in_progress', 'on_hold')
            ORDER BY t.due_date ASC LIMIT 6`,
        ),
      ]);

      const a = pausedAudits[0];
      const r = pausedRuns[0];
      if (a && (!r || a.started_at >= r.started_at)) {
        const foundCnt = (await db.all<{ c: number }>(`SELECT COUNT(*) AS c FROM scan_reads WHERE session_id = ? AND class = 'found'`, [a.id]))[0]?.c ?? 0;
        setCont({
          kind: 'audit',
          id: a.id,
          locationId: a.location_id,
          locationName: a.location_name,
          done: foundCnt,
          total: Math.max(a.expected_count, foundCnt),
          pausedLabel: new Date(a.started_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        });
      } else if (r) {
        setCont({
          kind: 'assign',
          id: r.id,
          locationId: r.scope_id ?? '',
          locationName: r.scope_label,
          done: r.done_count,
          total: Math.max(r.target_count, r.done_count),
          pausedLabel: new Date(r.started_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        });
      } else {
        setCont(null);
      }

      setTasks(
        auditTasks.map((t) => ({
          id: t.id,
          kind: 'audit',
          locationId: t.location_id,
          locationName: t.loc_name ?? 'Location',
          dueLabel: t.due_date ? `Due ${t.due_date.slice(5)}` : 'Due today',
          status: t.status,
        })),
      );
    } catch {
      /* ignore */
    }
  }, []);

  useFocusEffect(useCallback(() => { void loadHub(); }, [loadHub]));

  // §9 SV-01: Pulling the physical trigger on the Hub opens SV-05 Verify — ONLY while SV-01 is focused!
  useFocusEffect(
    useCallback(() => {
      const unsub = reader.onTrigger((e) => {
        if (e.pressed) nav.navigate('SV-05');
      });
      return unsub;
    }, [nav]),
  );

  const openContinue = () => {
    if (!cont) return;
    if (cont.kind === 'audit') nav.navigate('SV-03', { sessionId: cont.id, locationId: cont.locationId });
    else nav.navigate('SV-04-ASSIGN', { runId: cont.id, locationId: cont.locationId });
  };

  return (
    <ScreenFrame routeId="SC-01" frame="tab" title="Scan">
      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        <AppText size={12} weight={800} color={SV.muted} style={styles.sectionLabel}>
          WHAT DO YOU WANT TO DO?
        </AppText>

        {/* 1. Audit a location (Green) */}
        <Pressable
          onPress={() => nav.navigate('SV-02', { mode: 'audit' })}
          style={({ pressed }) => [styles.choiceCard, pressed && { opacity: 0.85 }]}
        >
          <View style={[styles.leftBar, { backgroundColor: SV.auditGreen }]} />
          <View style={[styles.iconBox, { backgroundColor: SV.auditGreenSoft }]}>
            <Icon name="checkSquare" size={24} color={SV.auditGreenDark} />
          </View>
          <View style={styles.choiceText}>
            <AppText size={18} weight={800} color={SV.ink}>Audit a location</AppText>
            <AppText size={13} color={SV.muted} style={styles.choiceSub}>
              Count every asset in a room or area, and sort out what is missing or out of place.
            </AppText>
          </View>
          <AppText size={20} color={SV.mutedLight}>›</AppText>
        </Pressable>

        {/* 2. Assign tags (Purple) */}
        <Pressable
          onPress={() => nav.navigate('SV-02', { mode: 'assign' })}
          style={({ pressed }) => [styles.choiceCard, pressed && { opacity: 0.85 }]}
        >
          <View style={[styles.leftBar, { backgroundColor: SV.assignPurple }]} />
          <View style={[styles.iconBox, { backgroundColor: SV.assignPurpleSoft }]}>
            <Icon name="tag" size={24} color={SV.assignPurple} />
          </View>
          <View style={styles.choiceText}>
            <AppText size={18} weight={800} color={SV.ink}>Assign tags</AppText>
            <AppText size={13} color={SV.muted} style={styles.choiceSub}>
              Link new RFID tags to the assets of a location, or change a tag.
            </AppText>
          </View>
          <AppText size={20} color={SV.mutedLight}>›</AppText>
        </Pressable>

        {/* 3. Verify an asset (Blue) */}
        <Pressable
          onPress={() => nav.navigate('SV-05')}
          style={({ pressed }) => [styles.choiceCard, pressed && { opacity: 0.85 }]}
        >
          <View style={[styles.leftBar, { backgroundColor: SV.verifyBlue }]} />
          <View style={[styles.iconBox, { backgroundColor: SV.verifyBlueSoft }]}>
            <Icon name="shield" size={24} color={SV.verifyBlue} />
          </View>
          <View style={styles.choiceText}>
            <AppText size={18} weight={800} color={SV.ink}>Verify an asset</AppText>
            <AppText size={13} color={SV.muted} style={styles.choiceSub}>
              Check one asset you are standing next to. No location needed.
            </AppText>
            <View style={styles.triggerHint}>
              <AppText size={12} weight={800} color="#78350F">Or just pull the trigger</AppText>
            </View>
          </View>
          <AppText size={20} color={SV.mutedLight}>›</AppText>
        </Pressable>

        {/* Continue last paused session */}
        {cont ? (
          <>
            <AppText size={12} weight={800} color={SV.muted} style={[styles.sectionLabel, { marginTop: 8 }]}>
              CONTINUE
            </AppText>
            <Pressable
              onPress={openContinue}
              style={({ pressed }) => [styles.continueCard, pressed && { opacity: 0.85 }]}
            >
              <MiniRing
                pct={cont.total > 0 ? (cont.done / cont.total) * 100 : 0}
                color={cont.kind === 'audit' ? SV.auditGreen : SV.assignPurple}
              />
              <View style={{ flex: 1, minWidth: 0 }}>
                <AppText size={15} weight={800} color={SV.ink} numberOfLines={1}>
                  {cont.kind === 'audit' ? 'Audit' : 'Assign tags'} · {cont.locationName}
                </AppText>
                <AppText size={12} color={SV.muted} numberOfLines={1} style={{ marginTop: 2 }}>
                  {cont.done.toLocaleString()} of {cont.total.toLocaleString()} {cont.kind === 'audit' ? 'found' : 'tagged'} · paused {cont.pausedLabel}
                </AppText>
              </View>
              <AppText size={14} weight={800} color={cont.kind === 'audit' ? SV.auditGreenDark : SV.assignPurple}>
                Resume ›
              </AppText>
            </Pressable>
          </>
        ) : null}

        {/* My tasks today */}
        {tasks.length > 0 ? (
          <>
            <AppText size={12} weight={800} color={SV.muted} style={[styles.sectionLabel, { marginTop: 8 }]}>
              MY TASKS TODAY
            </AppText>
            {tasks.map((t) => (
              <Pressable
                key={t.id}
                onPress={() => nav.navigate('SV-02', { mode: t.kind, preselectLocationId: t.locationId })}
                style={({ pressed }) => [styles.taskCard, pressed && { opacity: 0.85 }]}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <AppText size={15} weight={800} color={SV.ink} numberOfLines={1}>
                    {t.locationName}
                  </AppText>
                  <AppText size={12} color={SV.muted} style={{ marginTop: 2 }}>
                    {t.kind === 'audit' ? 'Audit task' : 'Tagging task'} · {t.dueLabel}
                  </AppText>
                </View>
                <AppText size={18} color={SV.mutedLight}>›</AppText>
              </Pressable>
            ))}
          </>
        ) : null}
      </ScrollView>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  body: {
    padding: 14,
    gap: 12,
    paddingBottom: 28,
  },
  sectionLabel: {
    letterSpacing: 0.6,
    marginBottom: -2,
  },
  choiceCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SV.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: SV.border,
    paddingVertical: 14,
    paddingRight: 14,
    paddingLeft: 14,
    gap: 12,
    overflow: 'hidden',
    position: 'relative',
  },
  leftBar: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 5,
  },
  iconBox: {
    width: 48,
    height: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  choiceText: {
    flex: 1,
    minWidth: 0,
  },
  choiceSub: {
    marginTop: 3,
    lineHeight: 18,
  },
  triggerHint: {
    alignSelf: 'flex-start',
    backgroundColor: '#FEF3C7',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    marginTop: 8,
  },
  continueCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SV.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: SV.border,
    padding: 12,
    gap: 12,
  },
  taskCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SV.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: SV.border,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
});
