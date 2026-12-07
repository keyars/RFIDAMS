import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { readAssetLite } from '../../ops/store';
import type { AssetLite } from '../../ops/rules';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { Icon } from '../../ui/Icon';
import { SectionLabel } from '../../ui/SectionLabel';

type Params = {
  assetId?: string;
  assetCode?: string;
  assetName?: string;
  homePath?: string | null;
  seenLocationId?: string | null;
  seenLocationName?: string | null;
};

export function A04Misplaced() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const p = (useRoute().params ?? {}) as Params;
  const [asset, setAsset] = useState<AssetLite | null>(null);

  useEffect(() => {
    if (!p.assetId) return;
    void openDb().then((db) => readAssetLite(db, p.assetId!)).then(setAsset).catch(() => {});
  }, [p.assetId]);

  const code = asset?.asset_code ?? p.assetCode ?? 'Asset';
  const name = asset?.name ?? p.assetName ?? 'Misplaced asset';
  const home = p.homePath ?? 'Home location';
  const seen = p.seenLocationName ?? 'Current audit location';

  return (
    <ScreenFrame routeId="A-04" frame="inner" title="Misplaced asset" sub={code}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 }}>
        <Card style={{ gap: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ width: 44, height: 44, borderRadius: 12, backgroundColor: c.warningTint, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="swap" size={22} color={c.warningText} />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <AppText size={18} weight={800} head>{name}</AppText>
              <AppText size={13} color={c.muted}>{code}</AppText>
            </View>
            <Chip label="Misplaced" tone="warning" />
          </View>

          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1, backgroundColor: c.bg, borderRadius: 10, padding: 10, gap: 3 }}>
              <AppText size={11} weight={800} color={c.muted}>EXPECTED AT</AppText>
              <AppText size={14} weight={700}>{home}</AppText>
            </View>
            <View style={{ flex: 1, backgroundColor: c.warningTint, borderRadius: 10, padding: 10, gap: 3 }}>
              <AppText size={11} weight={800} color={c.warningText}>FOUND HERE</AppText>
              <AppText size={14} weight={700} color={c.warningText}>{seen}</AppText>
            </View>
          </View>
        </Card>

        <View style={{ gap: 8 }}>
          <SectionLabel>What would you like to do?</SectionLabel>
          <Card style={{ gap: 10 }}>
            <Button
              label="Move asset to this location"
              onPress={() => nav.navigate('MV-01', p.assetId ? { assetId: p.assetId, toLocationId: p.seenLocationId ?? undefined } : undefined)}
            />
            <Button
              label="Open full asset details"
              kind="secondary"
              onPress={() => (p.assetId ? nav.navigate('I-08', { id: p.assetId }) : nav.navigate('I-06'))}
              tall={false}
            />
            <Button
              label="Report an issue"
              kind="dangerSoft"
              onPress={() => (p.assetId ? nav.navigate('I-09', { id: p.assetId }) : nav.navigate('I-06'))}
              tall={false}
            />
          </Card>
        </View>
      </ScrollView>
    </ScreenFrame>
  );
}
