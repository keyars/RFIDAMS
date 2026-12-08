import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Icon } from '../../ui/Icon';
import { openDb } from '../../data/db/open';
import { SV } from '../../components/scan-v2';
import {
  findOpenPrintBatchForLocation,
  loadAssignListSnapshot,
  type OpenPrintBatch,
} from '../../scan-v2/assignEngine';

type MethodKey = 'sweep' | 'code_then_tag' | 'queue' | 'list';

/** SV-04 Method: Choose how to assign tags in a location (SV04-Assign-Method.png). */
export function SV04Method() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const locationId: string = route.params?.locationId ?? '';
  const locationName: string = route.params?.locationName ?? 'Location';
  const locationPath: string = route.params?.locationPath ?? locationId;

  const [batch, setBatch] = useState<OpenPrintBatch | null>(null);
  const [counts, setCounts] = useState({ total: 0, notTagged: 0 });
  const [selected, setSelected] = useState<MethodKey>('code_then_tag');

  const load = useCallback(async () => {
    const db = await openDb();
    const [b, snap] = await Promise.all([
      findOpenPrintBatchForLocation(db, locationPath),
      loadAssignListSnapshot(db, locationPath),
    ]);
    setBatch(b);
    setCounts({ total: snap.total, notTagged: snap.notTaggedCount });
    if (b) setSelected('sweep');
  }, [locationPath]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const handleStart = () => {
    const params = { locationId, locationName, locationPath, printBatchId: batch?.id };
    if (selected === 'sweep' && batch) nav.navigate('SV-04-SWEEP', params);
    else if (selected === 'code_then_tag') nav.navigate('SV-04-CODE-THEN-TAG', params);
    else if (selected === 'queue') nav.navigate('SV-04-QUEUE', params);
    else nav.navigate('SV-04-ASSIGN', params);
  };

  const ctaLabel =
    selected === 'sweep'
      ? 'Start confirming labels'
      : selected === 'code_then_tag'
        ? 'Start scanning codes'
        : selected === 'queue'
          ? 'Start one at a time'
          : 'Open asset list';

  const renderOption = (
    key: MethodKey,
    title: string,
    body: string,
    foot: string,
    recommended?: boolean,
  ) => {
    const active = selected === key;
    return (
      <Pressable
        key={key}
        onPress={() => setSelected(key)}
        style={[styles.card, active && styles.cardActive]}
      >
        <View style={styles.cardRow}>
          <View style={[styles.radio, active && styles.radioActive]}>
            {active ? <View style={styles.radioDot} /> : null}
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <AppText size={16} weight={800} color={SV.ink}>{title}</AppText>
            {recommended ? (
              <View style={styles.recPill}>
                <AppText size={11} weight={800} color={SV.auditGreenDark}>Recommended</AppText>
              </View>
            ) : null}
            <AppText size={13} color={SV.muted} style={{ marginTop: 6, lineHeight: 19 }}>{body}</AppText>
            <AppText size={12} weight={800} color={SV.assignPurple} style={{ marginTop: 6 }}>{foot}</AppText>
          </View>
        </View>
      </Pressable>
    );
  };

  return (
    <ScreenFrame
      routeId="SV-04-METHOD"
      frame="inner"
      title={`Assign tags · ${locationName}`}
      sub={`${counts.total.toLocaleString()} assets`}
    >
      <View style={styles.root}>
        <ScrollView contentContainerStyle={styles.body}>
          <View style={styles.summaryCard}>
            <View style={styles.iconBox}>
              <Icon name="tag" size={22} color={SV.assignPurple} />
            </View>
            <View style={{ flex: 1 }}>
              <AppText size={17} weight={800} color={SV.ink}>
                {counts.total.toLocaleString()} assets · {counts.notTagged === counts.total ? 'none tagged yet' : `${counts.notTagged.toLocaleString()} not tagged`}
              </AppText>
              <AppText size={12} color={SV.muted} style={{ marginTop: 2 }}>{locationName}</AppText>
            </View>
          </View>

          <AppText size={12} weight={800} color={SV.muted} style={{ letterSpacing: 0.6 }}>
            HOW ARE THE TAGS LABELLED?
          </AppText>

          {batch
            ? renderOption(
                'sweep',
                'Printed labels with asset names',
                'Labels printed from the web admin are already linked to their assets. Stick each on the asset named on it, then walk once to confirm.',
                `Batch ${batch.batchCode} · ${batch.totalItems.toLocaleString()} labels`,
                true,
              )
            : null}

          {renderOption(
            'code_then_tag',
            "Scan the asset's code, then the tag's code",
            "The asset has a barcode or QR label, and the new tag has its own barcode or QR printed on it. Two trigger pulls, an exact match: a neighbour's tag can't be picked up.",
            'About 5 s per asset',
          )}

          {renderOption(
            'queue',
            'One asset at a time',
            'Blank tags and no barcode. The app shows the next asset in walk order; stick a tag on it and pull the trigger.',
            'Walk order · skip any asset to do later',
          )}

          {renderOption(
            'list',
            'Pick from the list',
            'See all untagged and tagged assets in this location, or read nearby tags and assign them one by one.',
            'Best for small rooms or changing tags',
          )}
        </ScrollView>

        <View style={[styles.footer, { paddingBottom: Math.max(14, insets.bottom + 6) }]}>
          <Pressable onPress={handleStart} style={({ pressed }) => [styles.ctaBtn, pressed && { opacity: 0.85 }]}>
            <AppText size={16} weight={800} color={SV.ink}>{ctaLabel}</AppText>
          </Pressable>
        </View>
      </View>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: SV.bg },
  body: { padding: 14, gap: 10, paddingBottom: 24 },
  summaryCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SV.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: SV.border,
    padding: 14,
    gap: 12,
  },
  iconBox: {
    width: 46,
    height: 46,
    borderRadius: 14,
    backgroundColor: SV.assignPurpleSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    backgroundColor: SV.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: SV.border,
    padding: 14,
  },
  cardActive: {
    backgroundColor: SV.assignPurpleSoft,
    borderColor: SV.assignPurpleBorder,
    borderWidth: 1.5,
  },
  cardRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  radio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: SV.mutedLight,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  radioActive: { borderColor: SV.assignPurple },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: SV.assignPurple },
  recPill: {
    alignSelf: 'flex-start',
    backgroundColor: SV.auditGreenSoft,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 2,
    marginTop: 4,
  },
  footer: {
    backgroundColor: SV.card,
    borderTopWidth: 1,
    borderColor: SV.border,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  ctaBtn: {
    height: 50,
    borderRadius: 14,
    backgroundColor: SV.triggerYellow,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
