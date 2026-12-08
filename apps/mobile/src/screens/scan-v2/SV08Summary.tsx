import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { useDevice } from '../../device/deviceStore';
import { formatEpcShort, ProgressStrip, ScanListRow, SV } from '../../components/scan-v2';

type AssignedRow = { assetId: string; assetName: string; assetCode: string; epc: string; clientId: string };

/** SV-08: Tagging summary (SV08-Summary.png). */
export function SV08Summary() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const userName = useDevice((s) => s.user?.name ?? 'Counter');
  const deviceName = useDevice((s) => s.deviceName ?? 'Handheld');

  const locationName: string = route.params?.locationName ?? 'Location';
  const total: number = route.params?.total ?? 0;
  const taggedCount: number = route.params?.taggedCount ?? 0;
  const startTaggedCount: number = route.params?.startTaggedCount ?? taggedCount;
  const assigned: AssignedRow[] = route.params?.assigned ?? [];
  const assignedCount: number = route.params?.assignedCountOverride ?? assigned.length;
  const changedCount: number = route.params?.changedCount ?? 0;
  const blockedCount: number = route.params?.blockedCount ?? 0;
  const stillNotTagged = Math.max(0, total - taggedCount);

  return (
    <ScreenFrame
      routeId="SV-08"
      frame="inner"
      title="Tagging summary"
      sub={locationName}
    >
      <View style={styles.root}>
        <ScrollView contentContainerStyle={styles.body}>
          <ProgressStrip
            tone="purple"
            progress={total > 0 ? taggedCount / total : 0}
            state="done"
            title={`${taggedCount.toLocaleString()} of ${total.toLocaleString()} tagged`}
            subtitle={`${startTaggedCount.toLocaleString()} when you started · ${userName} · ${deviceName}`}
          />

          {/* 4 summary tiles */}
          <View style={styles.tiles}>
            <View style={[styles.tile, { backgroundColor: SV.assignPurpleSoft }]}>
              <AppText size={20} weight={800} color={SV.assignPurple}>{assignedCount}</AppText>
              <AppText size={11} weight={700} color={SV.inkSoft}>Assigned</AppText>
            </View>
            <View style={[styles.tile, { backgroundColor: SV.amberSoft }]}>
              <AppText size={20} weight={800} color={SV.amberDark}>{changedCount}</AppText>
              <AppText size={11} weight={700} color={SV.inkSoft}>Tags changed</AppText>
            </View>
            <View style={[styles.tile, { backgroundColor: SV.greyRow }]}>
              <AppText size={20} weight={800} color={SV.inkSoft}>{stillNotTagged}</AppText>
              <AppText size={11} weight={700} color={SV.inkSoft}>Still not tagged</AppText>
            </View>
            <View style={[styles.tile, { backgroundColor: SV.redSoft }]}>
              <AppText size={20} weight={800} color={SV.redDark}>{blockedCount}</AppText>
              <AppText size={11} weight={700} color={SV.inkSoft}>Blocked</AppText>
            </View>
          </View>

          {assigned.length > 0 ? (
            <View style={{ gap: 6 }}>
              <AppText size={12} weight={800} color={SV.muted}>ASSIGNED · {assigned.length}</AppText>
              {assigned.slice(0, 8).map((a) => (
                <ScanListRow
                  key={a.clientId}
                  variant="assigned_now"
                  title={a.assetName}
                  subtitle={`${a.assetCode} · tag ${formatEpcShort(a.epc)}`}
                />
              ))}
              {assigned.length > 8 ? (
                <AppText size={12} color={SV.muted} style={{ paddingLeft: 4 }}>
                  + {assigned.length - 8} more
                </AppText>
              ) : null}
            </View>
          ) : null}
        </ScrollView>

        <View style={[styles.footer, { paddingBottom: Math.max(14, insets.bottom + 6) }]}>
          <Pressable onPress={() => nav.goBack()} style={styles.keepBtn}>
            <AppText size={15} weight={800} color={SV.ink}>Keep tagging</AppText>
          </Pressable>
          <Pressable onPress={() => nav.navigate('SV-01')} style={styles.doneBtn}>
            <AppText size={15} weight={800} color="#FFFFFF">Done · save</AppText>
          </Pressable>
        </View>
      </View>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: SV.bg },
  body: { padding: 14, gap: 12, paddingBottom: 24 },
  tiles: { flexDirection: 'row', gap: 8 },
  tile: { flex: 1, borderRadius: 12, padding: 10, gap: 2 },
  footer: {
    flexDirection: 'row',
    gap: 10,
    backgroundColor: SV.card,
    borderTopWidth: 1,
    borderColor: SV.border,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  keepBtn: {
    flex: 1,
    height: 48,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: SV.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: SV.card,
  },
  doneBtn: {
    flex: 1.25,
    height: 48,
    borderRadius: 14,
    backgroundColor: SV.assignPurple,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
