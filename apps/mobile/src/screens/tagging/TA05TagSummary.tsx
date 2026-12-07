import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { flushOutbox } from '../../outbox/outbox';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { countUnsentTagOps } from '../../tagging/store';
import { useTagRun } from '../../tagging/useTagRun';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { PinnedFooter } from '../../ui/PinnedFooter';
import { ProgressRing } from '../../ui/ProgressRing';
import { SectionLabel } from '../../ui/SectionLabel';

const PURPLE = '#7C3AED';
const PURPLE_TINT = '#F3EEFE';
const PURPLE_TEXT = '#5B21B6';

const METHOD_LABEL: Record<string, string> = {
  batch_confirm: 'Pre-printed labels',
  guided_queue: 'Guided queue',
  scan_to_bind: 'QR + tag',
};

/** TA-05: tagging run summary with ring, 3 tiles, Still to tag ("Tag now"), and sync status card. */
export function TA05TagSummary() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { runId } = (useRoute().params ?? {}) as { runId?: string };
  const { run, counts, loading, error, listByState, resetAsset } = useTagRun(runId ?? null);

  const [waiting, setWaiting] = useState(0);
  const [syncing, setSyncing] = useState(false);

  const refreshWaiting = useCallback(async () => {
    if (!runId) return;
    const db = await openDb();
    setWaiting(await countUnsentTagOps(db, runId));
  }, [runId]);

  useEffect(() => {
    void refreshWaiting();
  }, [refreshWaiting, counts.done]);

  const syncNow = async () => {
    setSyncing(true);
    try {
      await flushOutbox();
      await refreshWaiting();
    } finally {
      setSyncing(false);
    }
  };

  if (loading) {
    return (
      <ScreenFrame routeId="TA-05" frame="inner" title="Tagging summary">
        <View style={{ padding: 32, alignItems: 'center' }}><ActivityIndicator color={PURPLE} /></View>
      </ScreenFrame>
    );
  }

  if (error || !run) {
    return (
      <ScreenFrame routeId="TA-05" frame="inner" title="Tagging summary">
        <View style={{ padding: 16 }}><AppText color={c.dangerText}>{error ?? 'Summary not found.'}</AppText></View>
      </ScreenFrame>
    );
  }

  const stillToTag = [...listByState('pending'), ...listByState('skipped'), ...listByState('problem')];

  return (
    <ScreenFrame routeId="TA-05" frame="inner" title="Tagging summary" sub={`Assign tags · ${run.scopeLabel}`}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }}>
        {/* Ring summary */}
        <Card style={{ alignItems: 'center', gap: 10 }}>
          <ProgressRing fraction={counts.total > 0 ? counts.done / counts.total : 0} size={148} stroke={10} color={PURPLE}>
            <AppText head weight={800} size={28} color={PURPLE_TEXT}>{counts.percent}%</AppText>
          </ProgressRing>
          <AppText head weight={800} size={20}>
            {counts.done.toLocaleString()} of {counts.total.toLocaleString()} tagged
          </AppText>
          <AppText size={13} color={c.muted}>
            {[run.scopeLabel, run.batchCode, METHOD_LABEL[run.method] ?? run.method].filter(Boolean).join(' · ')}
          </AppText>
        </Card>

        {/* 3 tiles */}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          {[
            { label: 'Bound', value: counts.done, color: '#166534' },
            { label: 'Skipped', value: counts.skipped, color: '#92400E' },
            { label: counts.problem === 0 ? 'Problems · solved' : 'Problems', value: counts.problem, color: counts.problem > 0 ? c.dangerText : '#166534' },
          ].map((t) => (
            <Card key={t.label} style={{ flex: 1, alignItems: 'center', paddingVertical: 12, gap: 2 }}>
              <AppText head weight={800} size={22} color={t.color}>{t.value.toLocaleString()}</AppText>
              <AppText size={12} color={c.muted} numberOfLines={1}>{t.label}</AppText>
            </Card>
          ))}
        </View>

        {/* Sync status card */}
        <Card style={{ gap: 8, backgroundColor: waiting > 0 ? '#FAF7FF' : '#E7F6EC', borderColor: waiting > 0 ? PURPLE : '#B7E4C7' }}>
          <AppText weight={800} size={15} color={waiting > 0 ? PURPLE_TEXT : '#166534'}>
            {waiting > 0
              ? `${waiting.toLocaleString()} ${waiting === 1 ? 'update' : 'updates'} waiting to sync`
              : 'All sent ✓'}
          </AppText>
          <AppText size={13} color={c.muted}>
            {waiting > 0 ? 'Saved on this handheld · sends when online' : 'The web register and tagging job are up to date.'}
          </AppText>
          {waiting > 0 ? (
            <Button label={syncing ? 'Syncing…' : 'Sync now'} tall={false} busy={syncing} onPress={() => void syncNow()} />
          ) : null}
        </Card>

        {/* Still to tag */}
        {stillToTag.length > 0 ? (
          <View style={{ gap: 8 }}>
            <SectionLabel>{`STILL TO TAG · ${stillToTag.length.toLocaleString()}`}</SectionLabel>
            {stillToTag.slice(0, 50).map((it) => (
              <Card key={it.assetId} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <View style={{ flex: 1 }}>
                  <AppText weight={700} size={14} numberOfLines={2}>{it.name}</AppText>
                  <AppText size={12} color={c.muted} numberOfLines={1}>
                    {it.code}{it.reason ? ` · ${it.state === 'skipped' ? 'Skipped' : 'Problem'} · ${it.reason}` : ''}
                  </AppText>
                </View>
                <Pressable
                  onPress={async () => {
                    if (it.state !== 'pending') await resetAsset(it.assetId);
                    nav.replace('SC-04', { runId: run.id, focusAssetId: it.assetId });
                  }}
                  style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: PURPLE_TINT }}
                >
                  <AppText size={13} weight={700} color={PURPLE_TEXT}>Tag now</AppText>
                </Pressable>
              </Card>
            ))}
          </View>
        ) : null}
      </ScrollView>

      <PinnedFooter>
        <Button label="Done · back to Tasks" onPress={() => nav.navigate('Main', { screen: 'T-01' })} />
      </PinnedFooter>
    </ScreenFrame>
  );
}
