import { useMemo, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import {
  formatEpc,
  recordLookupSighting,
  type LookupCandidate,
} from '../../lookup/resolve';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { EmptyState } from '../../ui/EmptyState';
import { StatusTabs } from '../../ui/StatusTabs';

function rssiPct(rssi: number | null): number {
  if (rssi === null) return 0;
  return Math.max(8, Math.min(100, Math.round(((rssi + 90) / 55) * 100)));
}

export function SC06SeveralTags() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { candidates = [] } = (useRoute().params ?? {}) as { candidates?: LookupCandidate[] };
  const [tab, setTab] = useState<'all' | 'known' | 'unknown'>('all');

  const knownCount = useMemo(() => candidates.filter((x) => x.kind !== 'unknown').length, [candidates]);
  const unknownCount = useMemo(() => candidates.filter((x) => x.kind === 'unknown').length, [candidates]);

  const visible = useMemo(() => {
    if (tab === 'known') return candidates.filter((x) => x.kind !== 'unknown');
    if (tab === 'unknown') return candidates.filter((x) => x.kind === 'unknown');
    return candidates;
  }, [candidates, tab]);

  const pick = (cand: LookupCandidate) => {
    if (cand.kind === 'asset') {
      void recordLookupSighting(cand.epc, cand.rssi);
      nav.navigate('I-08', { id: cand.assetId });
    } else if (cand.kind === 'remote_asset') {
      void recordLookupSighting(cand.epc, cand.rssi);
      nav.navigate('I-08', { id: cand.assetId, remote: true });
    } else if (cand.kind === 'location') {
      nav.navigate('I-03', { id: cand.locationId });
    } else {
      nav.navigate('SC-07', { epc: cand.epc, rssi: cand.rssi });
    }
  };

  return (
    <ScreenFrame
      routeId="SC-06"
      frame="inner"
      title="Several tags read"
      sub={`${candidates.length} tags · strongest signal first`}
    >
      {knownCount > 0 && unknownCount > 0 ? (
        <View style={{ paddingTop: 12, paddingBottom: 6 }}>
          <StatusTabs
            active={tab}
            onChange={(k) => setTab(k as 'all' | 'known' | 'unknown')}
            tabs={[
              { key: 'all', label: 'All', count: candidates.length },
              { key: 'known', label: 'Known', count: knownCount },
              { key: 'unknown', label: 'Unknown', count: unknownCount },
            ]}
          />
        </View>
      ) : null}

      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 }}>
        <Button
          label="Lower power (10 dBm) & scan again"
          kind="secondary"
          onPress={() => nav.navigate('SC-05', { lowPower: true })}
          tall={false}
        />

        {visible.length === 0 ? (
          <Card>
            <EmptyState title="No tags in this filter" hint="Switch tabs or scan again." />
          </Card>
        ) : (
          visible.map((cand) => {
            const pct = rssiPct(cand.rssi);
            const title =
              cand.kind === 'asset' || cand.kind === 'remote_asset'
                ? `${cand.code} · ${cand.name}`
                : cand.kind === 'location'
                  ? cand.name
                  : formatEpc(cand.epc);
            const sub =
              cand.kind === 'asset'
                ? cand.locationPath ?? 'Known asset'
                : cand.kind === 'remote_asset'
                  ? cand.place ?? 'On server (other location)'
                  : cand.kind === 'location'
                    ? cand.path
                    : 'Not linked to any asset';
            const chip =
              cand.kind === 'asset'
                ? cand.lost
                  ? { label: 'Missing', tone: 'danger' as const }
                  : { label: 'Asset', tone: 'success' as const }
                : cand.kind === 'remote_asset'
                  ? { label: 'On server', tone: 'primary' as const }
                  : cand.kind === 'location'
                    ? { label: 'Location', tone: 'primary' as const }
                    : { label: 'Unknown', tone: 'warning' as const };

            return (
              <Pressable
                key={cand.epc}
                accessibilityRole="button"
                onPress={() => pick(cand)}
                style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1 })}
              >
                <Card style={{ gap: 8 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <AppText size={16} weight={800} numberOfLines={2}>{title}</AppText>
                      <AppText size={13} color={c.muted} numberOfLines={1}>{sub}</AppText>
                    </View>
                    <Chip label={chip.label} tone={chip.tone} />
                  </View>

                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <View style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: c.line, overflow: 'hidden' }}>
                      <View style={{ width: `${pct}%`, height: '100%', backgroundColor: pct >= 65 ? c.success : pct >= 35 ? c.warning : c.primary }} />
                    </View>
                    <AppText size={12} weight={700} color={c.muted}>
                      {cand.rssi !== null ? `${Math.round(cand.rssi)} dBm` : '—'}
                    </AppText>
                  </View>
                </Card>
              </Pressable>
            );
          })
        )}
      </ScrollView>
    </ScreenFrame>
  );
}
