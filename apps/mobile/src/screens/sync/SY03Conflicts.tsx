import { useCallback, useMemo, useState } from 'react';
import { Alert, RefreshControl, ScrollView, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { ScreenFrame } from '../../shell/ScreenFrame';
import {
  readConflicts,
  resolveConflict,
  type ConflictView,
} from '../../sync/center';
import { body } from '../../theme/fonts';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { EmptyState } from '../../ui/EmptyState';
import { SectionLabel } from '../../ui/SectionLabel';

function fmtTime(ts: number | null): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function resolutionLabel(res: string | null): string {
  if (res === 'keep_mine' || res === 'client_wins') return 'Kept handheld change';
  if (res === 'keep_server' || res === 'server_wins') return 'Kept server data';
  if (res === 'send_to_admin' || res === 'manual') return 'Sent to admin';
  return 'Resolved';
}

export function SY03Conflicts() {
  const { c, scale } = useTheme();
  const [rows, setRows] = useState<ConflictView[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const db = await openDb();
      setRows(await readConflicts(db));
    } catch { /* ignore */ }
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const openRows = useMemo(() => rows.filter((r) => r.status === 'open'), [rows]);
  const resolvedRows = useMemo(() => rows.filter((r) => r.status === 'resolved'), [rows]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const decide = useCallback((cf: ConflictView, choice: 'keep_mine' | 'keep_server' | 'send_to_admin') => {
    const label = choice === 'keep_mine' ? 'Keep my change' : choice === 'keep_server' ? 'Keep server data' : 'Send to admin';
    const desc =
      choice === 'keep_mine'
        ? 'Your handheld change will be re-queued and sent again.'
        : choice === 'keep_server'
          ? 'Your local change will be discarded and the handheld will keep the server record.'
          : 'This conflict will be logged for an admin to review, and your local change will be cleared.';
    Alert.alert(label, desc, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Confirm',
        onPress: () => {
          setBusyId(cf.id);
          void (async () => {
            try {
              const db = await openDb();
              const res = await resolveConflict(db, cf.id, choice, notes[cf.id]);
              await load();
              if (res.reconflicted) {
                Alert.alert(
                  'Still conflicted on server',
                  `${res.reason || 'The server rejected this change again.'}\n\nChoose "Keep server" or "Send to admin" to clear this conflict.`,
                );
              }
            } finally {
              setBusyId(null);
            }
          })();
        },
      },
    ]);
  }, [notes, load]);

  return (
    <ScreenFrame
      routeId="SY-03"
      frame="inner"
      title="Conflicts"
      sub={openRows.length > 0 ? `${openRows.length} open` : 'All resolved'}
    >
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.primary} />}
      >
        {openRows.length === 0 ? (
          <Card>
            <EmptyState
              title="No open conflicts"
              hint="When a change on this handheld clashes with a newer update on the server, it will appear here for you to decide."
            />
          </Card>
        ) : (
          <View style={{ gap: 10 }}>
            <SectionLabel>{`Needs your decision (${openRows.length})`}</SectionLabel>
            {openRows.map((cf) => {
              const isBusy = busyId === cf.id;
              return (
                <Card key={cf.id} style={{ gap: 12 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <AppText size={16} weight={800}>{cf.label}</AppText>
                      <AppText size={13} color={c.muted}>{cf.kindLabel} · {fmtTime(cf.createdAt)}</AppText>
                    </View>
                    <Chip label="Conflict" tone="danger" />
                  </View>

                  {/* Side-by-side comparison */}
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <View style={{ flex: 1, backgroundColor: c.primaryTint, borderRadius: 10, padding: 10, gap: 4 }}>
                      <AppText size={11} weight={800} color={c.primary}>YOUR HANDHELD</AppText>
                      <AppText size={13} weight={600} color={c.text}>{cf.mineSummary}</AppText>
                    </View>
                    <View style={{ flex: 1, backgroundColor: c.dangerTint, borderRadius: 10, padding: 10, gap: 4 }}>
                      <AppText size={11} weight={800} color={c.dangerText}>SERVER</AppText>
                      <AppText size={13} weight={600} color={c.dangerText}>{cf.serverReason || 'Record changed on server'}</AppText>
                    </View>
                  </View>

                  {/* Optional note */}
                  <TextInput
                    placeholder="Optional note for audit trail or admin…"
                    placeholderTextColor={c.faint}
                    value={notes[cf.id] ?? ''}
                    onChangeText={(t) => setNotes((prev) => ({ ...prev, [cf.id]: t }))}
                    style={{
                      minHeight: 44,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: c.inputBorder,
                      backgroundColor: c.bg,
                      paddingHorizontal: 12,
                      color: c.text,
                      fontFamily: body[500],
                      fontSize: 14 * scale,
                    }}
                  />

                  <View style={{ gap: 8 }}>
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <View style={{ flex: 1 }}>
                        <Button
                          label="Keep mine"
                          onPress={() => decide(cf, 'keep_mine')}
                          busy={isBusy}
                          disabled={isBusy}
                          tall={false}
                        />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Button
                          label="Keep server"
                          kind="secondary"
                          onPress={() => decide(cf, 'keep_server')}
                          disabled={isBusy}
                          tall={false}
                        />
                      </View>
                    </View>
                    <Button
                      label="Send to admin"
                      kind="tealSoft"
                      onPress={() => decide(cf, 'send_to_admin')}
                      disabled={isBusy}
                      tall={false}
                    />
                  </View>
                </Card>
              );
            })}
          </View>
        )}

        {resolvedRows.length > 0 ? (
          <View style={{ gap: 8 }}>
            <SectionLabel>Recently resolved</SectionLabel>
            <Card style={{ padding: 12, gap: 10 }}>
              {resolvedRows.map((cf, idx) => (
                <View
                  key={cf.id}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    paddingBottom: idx === resolvedRows.length - 1 ? 0 : 10,
                    borderBottomWidth: idx === resolvedRows.length - 1 ? 0 : 1,
                    borderBottomColor: c.line,
                  }}
                >
                  <View style={{ flex: 1, gap: 2 }}>
                    <AppText size={14} weight={700}>{cf.label}</AppText>
                    <AppText size={12} color={c.muted}>
                      {resolutionLabel(cf.resolution)} · {fmtTime(cf.resolvedAt ?? cf.createdAt)}
                    </AppText>
                  </View>
                  <Chip label="Resolved" tone="success" />
                </View>
              ))}
            </Card>
          </View>
        ) : null}
      </ScrollView>
    </ScreenFrame>
  );
}
