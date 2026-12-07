import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, TextInput, View } from 'react-native';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { SKIP_REASONS, type RunItem, type TagItemState } from '../../tagging/run';
import { useTagRun } from '../../tagging/useTagRun';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { BottomSheet } from '../../ui/BottomSheet';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { ProgressRing } from '../../ui/ProgressRing';
import { StatusTabs } from '../../ui/StatusTabs';

const PURPLE = '#7C3AED';
const PURPLE_TINT = '#F3EEFE';
const PURPLE_TEXT = '#5B21B6';
const YELLOW = '#FACC15';

const tail = (epc: string | null) => (epc ? `EPC …${epc.slice(-6)}` : '');

/** SC-04 (also TA-03): live bulk tagging loop with Start/Pause ring, 4 status tabs, skip sheet, and simulator-only dev preview. */
export function SC04AssignScan() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const params = (useRoute().params ?? {}) as { runId?: string; focusAssetId?: string };

  const {
    run,
    status,
    counts,
    current,
    strip,
    activeProblem,
    clearProblem,
    loading,
    error,
    reload,
    start,
    pause,
    finish,
    processReads,
    skipAsset,
    undoAsset,
    selectCurrent,
    selectByBarcode,
    listByState,
  } = useTagRun(params.runId ?? null);

  const [tab, setTab] = useState<TagItemState>('done');
  const [skipTarget, setSkipTarget] = useState<RunItem | null>(null);
  const [skipReason, setSkipReason] = useState<string>(SKIP_REASONS[0]);
  const [skipNote, setSkipNote] = useState('');
  const [undoMsg, setUndoMsg] = useState<string | null>(null);

  // Refresh when returning from TA-04 or TA-05
  useFocusEffect(
    useCallback(() => {
      if (params.runId) {
        void reload().then(() => {
          if (params.focusAssetId) selectCurrent(params.focusAssetId);
        });
      }
    }, [params.runId, params.focusAssetId, reload, selectCurrent]),
  );

  // Open TA-04 automatically when a read triggers a problem
  useEffect(() => {
    if (!activeProblem || !run) return;
    const target = listByState('pending').find((x) => x.assetId === activeProblem.assetId) ?? current;
    const problemPayload = activeProblem;
    clearProblem();
    nav.navigate('TA-04', {
      runId: run.id,
      assetId: problemPayload.assetId,
      assetCode: target?.code,
      assetName: target?.name,
      problem: problemPayload,
    });
  }, [activeProblem, clearProblem, current, listByState, nav, run]);

  // Guard back navigation while actively tagging
  useEffect(() => {
    const unsub = nav.addListener('beforeRemove', (e: any) => {
      if (status !== 'tagging') return;
      e.preventDefault();
      Alert.alert('Leave tagging?', 'Your progress is kept on this handheld.', [
        { text: 'Stay', style: 'cancel' },
        {
          text: 'Leave',
          style: 'destructive',
          onPress: async () => {
            await pause();
            nav.dispatch(e.data.action);
          },
        },
      ]);
    });
    return unsub;
  }, [nav, pause, status]);

  if (loading) {
    return (
      <ScreenFrame routeId="SC-04" frame="inner" title="Assign tags">
        <View style={{ padding: 32, alignItems: 'center' }}>
          <ActivityIndicator color={PURPLE} />
        </View>
      </ScreenFrame>
    );
  }

  if (error || !run) {
    return (
      <ScreenFrame routeId="SC-04" frame="inner" title="Assign tags">
        <View style={{ padding: 16, gap: 12 }}>
          <AppText size={15} weight={700} color={c.dangerText}>{error ?? 'No tagging run selected.'}</AppText>
          <Button label="Choose what to tag" onPress={() => nav.replace('TA-01')} />
        </View>
      </ScreenFrame>
    );
  }

  const isLive = status === 'tagging';
  const rows = listByState(tab);

  const methodHint =
    run.method === 'batch_confirm'
      ? 'Pull the trigger on each printed label'
      : run.method === 'scan_to_bind'
        ? 'Scan the asset QR first, then read one new tag'
        : 'Hold one new tag on the reader and pull the trigger';

  const onFinish = async () => {
    await finish();
    nav.replace('TA-05', { runId: run.id });
  };

  // Simulator-only preview reads so the whole loop (qr, good, weak, 2 tags, already used, wrong label) can be walked without a scanner
  const sendPreview = (kind: 'qr' | 'good' | 'weak' | 'multi' | 'used' | 'other') => {
    const target = current ?? listByState('pending')[0];
    if (!target) return;
    if (kind === 'qr') {
      selectByBarcode(target.barcode ?? target.code);
      return;
    }
    const goodEpc = target.plannedEpc ?? `E280DEV${String(target.sequence).padStart(17, '0').slice(-17)}`;
    if (kind === 'good') void processReads([{ epc: goodEpc, rssi: -52 }], { fromPreview: true });
    if (kind === 'weak') void processReads([{ epc: goodEpc, rssi: -78 }], { fromPreview: true });
    if (kind === 'multi') void processReads([{ epc: goodEpc, rssi: -55 }, { epc: 'E28099999999999999999999', rssi: -58 }], { fromPreview: true });
    if (kind === 'used') {
      const done = listByState('done')[0];
      const usedEpc = done?.epc ?? 'E280USED0000000000000001';
      void processReads([{ epc: usedEpc, rssi: -50 }], { fromPreview: true });
    }
    if (kind === 'other') {
      const other = listByState('pending').find((x) => x.assetId !== target.assetId && x.plannedEpc);
      void processReads([{ epc: other?.plannedEpc ?? 'E280OTHER000000000000001', rssi: -50 }], { fromPreview: true });
    }
  };

  return (
    <ScreenFrame
      routeId="SC-04"
      frame="inner"
      title={`Assign tags · ${run.scopeLabel}`}
      sub={`${counts.total.toLocaleString()} assets · ${counts.done.toLocaleString()} assigned`}
    >
      <View style={{ paddingHorizontal: 16, paddingTop: 10, gap: 10 }}>
        {/* Current asset card */}
        <Card style={{ gap: 6, borderColor: PURPLE, borderWidth: 1.5, backgroundColor: '#FAF7FF' }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <AppText size={11} weight={800} color={PURPLE_TEXT}>
              {run.method === 'scan_to_bind'
                ? current
                  ? 'NOW · HOLD ONE NEW TAG ON THE READER'
                  : 'NOW · SCAN THE ASSET QR'
                : isLive
                  ? 'NOW · HOLD ONE NEW TAG ON THE READER'
                  : 'FIRST ASSET TO TAG'}
            </AppText>
            {current ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => { setSkipTarget(current); setSkipReason(SKIP_REASONS[0]); setSkipNote(''); }}
                style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: c.cardBorder }}
              >
                <AppText size={12} weight={700} color={c.text}>Skip</AppText>
              </Pressable>
            ) : null}
          </View>
          {current ? (
            <>
              <AppText head weight={800} size={16} numberOfLines={2}>{current.name}</AppText>
              <AppText size={13} color={c.muted} numberOfLines={1}>
                {current.code}{current.place ? ` · ${current.place}` : ''}
              </AppText>
            </>
          ) : (
            <AppText size={14} weight={600} color={c.muted}>
              {counts.pending === 0 ? 'All assets in this list have been handled.' : 'Pick an asset from Still to tag or scan its QR.'}
            </AppText>
          )}
        </Card>

        {/* Start / Live Progress Ring */}
        <View style={{ alignItems: 'center', gap: 6 }}>
          <ProgressRing
            fraction={counts.total > 0 ? counts.done / counts.total : 0}
            size={148}
            stroke={10}
            color={isLive ? PURPLE : YELLOW}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isLive ? 'Pause tagging' : 'Start tagging'}
              onPress={() => void (isLive ? pause() : start())}
              style={{
                width: 112,
                height: 112,
                borderRadius: 56,
                backgroundColor: isLive ? PURPLE_TINT : YELLOW,
                alignItems: 'center',
                justifyContent: 'center',
                padding: 8,
              }}
            >
              <AppText head weight={800} size={isLive ? 22 : 17} color={isLive ? PURPLE_TEXT : '#1E293B'}>
                {isLive ? `${counts.percent}%` : status === 'paused' ? 'Resume' : 'Start'}
              </AppText>
              <AppText size={11} weight={700} color={isLive ? PURPLE_TEXT : '#334155'} numberOfLines={1}>
                {isLive ? `${counts.done} / ${counts.total}` : 'Tap or trigger'}
              </AppText>
            </Pressable>
          </ProgressRing>
          <AppText size={12} color={c.muted}>{methodHint}</AppText>
        </View>

        {strip ? (
          <View style={{ padding: 10, borderRadius: 10, backgroundColor: c.warningTint, borderWidth: 1, borderColor: '#F5DDA0' }}>
            <AppText size={13} weight={700} color={c.warningText}>{strip}</AppText>
          </View>
        ) : null}

        {undoMsg ? (
          <View style={{ padding: 10, borderRadius: 10, backgroundColor: c.card, borderWidth: 1, borderColor: c.cardBorder }}>
            <AppText size={13} weight={600} color={c.text}>{undoMsg}</AppText>
          </View>
        ) : null}

        {/* Simulator-only dev preview ribbon (hidden in release builds) */}
        {__DEV__ ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <AppText size={11} weight={700} color={c.muted}>PREVIEW:</AppText>
            {(['qr', 'good', 'weak', 'multi', 'used', 'other'] as const).map((k) => (
              <Pressable
                key={k}
                onPress={() => sendPreview(k)}
                style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, backgroundColor: '#EEF2FF', borderWidth: 1, borderColor: '#C7D2FE' }}
              >
                <AppText size={11} weight={700} color="#3730A3">{k}</AppText>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>

      {/* Four status tabs */}
      <View style={{ marginTop: 10 }}>
        <StatusTabs
          active={tab}
          onChange={(k) => setTab(k as TagItemState)}
          tabs={[
            { key: 'done', label: 'Assigned', count: counts.done },
            { key: 'pending', label: 'Still to tag', count: counts.pending },
            { key: 'skipped', label: 'Skipped', count: counts.skipped },
            { key: 'problem', label: 'Problems', count: counts.problem, badge: counts.problem > 0 ? counts.problem : undefined },
          ]}
        />
      </View>

      <FlatList
        data={rows}
        keyExtractor={(it) => it.assetId}
        contentContainerStyle={{ padding: 16, gap: 8 }}
        ListEmptyComponent={
          <Card>
            <AppText size={14} color={c.muted}>No assets in this tab yet.</AppText>
          </Card>
        }
        renderItem={({ item }) => (
          <Card style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <AppText weight={700} size={14} numberOfLines={2}>{item.name}</AppText>
                <AppText size={12} color={c.muted} numberOfLines={1}>
                  {item.code}{item.epc ? ` · ${tail(item.epc)}` : ''}{item.reason ? ` · ${item.reason}` : ''}
                </AppText>
              </View>
              {item.state === 'done' ? (
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  {!item.sent ? (
                    <Pressable
                      onPress={async () => {
                        const r = await undoAsset(item.assetId);
                        setUndoMsg(r.ok ? `Undid ${item.code}` : (r.message ?? 'Use Replace tag to change it.'));
                      }}
                      style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: '#FEF3C7' }}
                    >
                      <AppText size={12} weight={700} color="#92400E">Undo</AppText>
                    </Pressable>
                  ) : null}
                  <Pressable
                    onPress={() => nav.navigate('I-08', { id: item.assetId })}
                    style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: PURPLE_TINT }}
                  >
                    <AppText size={12} weight={700} color={PURPLE_TEXT}>View ›</AppText>
                  </Pressable>
                </View>
              ) : item.state === 'pending' ? (
                <Pressable
                  onPress={() => selectCurrent(item.assetId)}
                  style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: PURPLE_TINT }}
                >
                  <AppText size={12} weight={700} color={PURPLE_TEXT}>Tag this one</AppText>
                </Pressable>
              ) : item.state === 'problem' ? (
                <Pressable
                  onPress={() =>
                    nav.navigate('TA-04', {
                      runId: run.id,
                      assetId: item.assetId,
                      assetCode: item.code,
                      assetName: item.name,
                      problem: { problem: item.problemKind ?? 'other', epc: item.epc ?? '', rssi: -60, assetId: item.assetId },
                    })
                  }
                  style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: c.dangerTint }}
                >
                  <AppText size={12} weight={700} color={c.dangerText}>Fix ›</AppText>
                </Pressable>
              ) : null}
            </View>
            {item.state === 'done' && item.sent ? (
              <AppText size={11} color={c.muted}>Sent to server · Use Replace tag to change it</AppText>
            ) : null}
          </Card>
        )}
      />

      {/* Footer: Pause / Resume + Finish */}
      <View style={{ flexDirection: 'row', gap: 10, padding: 14, borderTopWidth: 1, borderTopColor: c.cardBorder, backgroundColor: c.bg }}>
        <View style={{ flex: 1 }}>
          <Button label={isLive ? 'Pause' : 'Resume'} kind="secondary" onPress={() => void (isLive ? pause() : start())} />
        </View>
        <View style={{ flex: 1 }}>
          <Button label="Finish" onPress={() => void onFinish()} />
        </View>
      </View>

      {/* Skip reason sheet */}
      <BottomSheet visible={Boolean(skipTarget)} onClose={() => setSkipTarget(null)} label="Skip asset">
        <AppText head weight={800} size={17}>Skip {skipTarget?.code}</AppText>
        <AppText size={13} color={c.muted}>Why can’t this asset be tagged right now?</AppText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {SKIP_REASONS.map((r) => (
            <Chip key={r} label={r} tone="primary" selected={skipReason === r} onPress={() => setSkipReason(r)} />
          ))}
        </View>
        {skipReason === 'Other' ? (
          <TextInput
            value={skipNote}
            onChangeText={setSkipNote}
            maxLength={200}
            placeholder="Short note (up to 200 characters)"
            placeholderTextColor={c.muted}
            style={{
              minHeight: 46,
              borderRadius: 10,
              borderWidth: 1.5,
              borderColor: c.inputBorder,
              backgroundColor: c.bg,
              paddingHorizontal: 12,
              color: c.text,
            }}
          />
        ) : null}
        <Button
          label="Skip asset"
          onPress={async () => {
            if (!skipTarget) return;
            await skipAsset(skipTarget.assetId, skipReason, skipNote.trim() || null);
            setSkipTarget(null);
          }}
        />
      </BottomSheet>
    </ScreenFrame>
  );
}
