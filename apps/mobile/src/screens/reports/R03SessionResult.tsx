import { useMemo, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { int, pct } from '../../dashboard/format';
import { useCached } from '../../dashboard/useCached';
import {
  groupSessionItems,
  type AuditHistoryItem,
  type SessionResultItem,
  type SessionResultTab,
} from '../../reports/data';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { EmptyState } from '../../ui/EmptyState';
import { StatusTabs } from '../../ui/StatusTabs';

type RawRow = {
  id: string;
  result: string;
  asset_id: string | null;
  epc: string | null;
  action: string | null;
  asset_code: string | null;
  asset_name: string | null;
};

function resultTone(r: string): 'success' | 'danger' | 'warning' | 'primary' | 'neutral' {
  if (r === 'missing') return 'danger';
  if (r === 'misplaced') return 'warning';
  if (r === 'unknown') return 'primary';
  return 'success';
}

export function R03SessionResult() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { sessionId = '', session } = (useRoute().params ?? {}) as { sessionId?: string; session?: AuditHistoryItem };
  const [tab, setTab] = useState<SessionResultTab>('all');

  const { data, loading, error } = useCached<{ rows: RawRow[] }>(
    `session-results:${sessionId}`,
    `audit-sessions/${sessionId}/results`,
  );

  const items: SessionResultItem[] = useMemo(
    () =>
      (data?.rows ?? []).map((r) => ({
        id: r.id,
        result: r.result,
        assetId: r.asset_id,
        epc: r.epc,
        action: r.action,
        assetCode: r.asset_code,
        assetName: r.asset_name,
      })),
    [data],
  );

  const grouped = useMemo(() => groupSessionItems(items, tab), [items, tab]);

  const found = session?.found ?? grouped.counts.found;
  const missing = session?.missing ?? grouped.counts.missing;
  const expected = session?.expected ?? (found + missing);
  const accuracy = session?.foundPct ?? (expected > 0 ? (found / expected) * 100 : null);

  return (
    <ScreenFrame
      routeId="R-03"
      frame="inner"
      title={session?.locationName ?? 'Session result'}
      sub={session?.code ?? 'Audit report'}
    >
      <View style={{ paddingTop: 12, paddingBottom: 8 }}>
        <StatusTabs
          active={tab}
          onChange={(k) => setTab(k as SessionResultTab)}
          tabs={[
            { key: 'all', label: 'All', count: grouped.counts.all },
            { key: 'missing', label: 'Missing', count: grouped.counts.missing },
            { key: 'misplaced', label: 'Misplaced', count: grouped.counts.misplaced },
            { key: 'found', label: 'Found', count: grouped.counts.found },
            { key: 'unknown', label: 'Unknown', count: grouped.counts.unknown },
          ]}
        />
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 }}>
        {/* Summary Hero */}
        <Card style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 8, justifyContent: 'space-between' }}>
            <View style={{ width: '48%', backgroundColor: c.bg, borderRadius: 10, padding: 10 }}>
              <AppText size={12} color={c.muted}>Found</AppText>
              <AppText size={20} weight={800} color={c.successText}>{int(found)} / {int(expected)}</AppText>
            </View>
            <View style={{ width: '48%', backgroundColor: missing > 0 ? c.dangerTint : c.bg, borderRadius: 10, padding: 10 }}>
              <AppText size={12} color={missing > 0 ? c.dangerText : c.muted}>Missing</AppText>
              <AppText size={20} weight={800} color={missing > 0 ? c.dangerText : c.text}>{int(missing)}</AppText>
            </View>
            <View style={{ width: '48%', backgroundColor: c.bg, borderRadius: 10, padding: 10 }}>
              <AppText size={12} color={c.muted}>Misplaced</AppText>
              <AppText size={20} weight={800} color={c.warningText}>{int(grouped.counts.misplaced)}</AppText>
            </View>
            <View style={{ width: '48%', backgroundColor: c.bg, borderRadius: 10, padding: 10 }}>
              <AppText size={12} color={c.muted}>Accuracy</AppText>
              <AppText size={20} weight={800} color={c.primary}>{accuracy != null ? pct(accuracy) : '—'}</AppText>
            </View>
          </View>
          {session?.reviewer || session?.comment ? (
            <View style={{ borderTopWidth: 1, borderTopColor: c.line, paddingTop: 8, gap: 2 }}>
              {session.reviewer ? <AppText size={12} weight={700} color={c.muted}>Reviewed by {session.reviewer}</AppText> : null}
              {session.comment ? <AppText size={13} color={c.text}>“{session.comment}”</AppText> : null}
            </View>
          ) : null}
        </Card>

        {grouped.visible.length === 0 ? (
          <Card>
            <EmptyState
              title={loading ? 'Loading session items…' : error ? 'Could not load items' : 'No items in this category'}
              hint={error ?? 'Switch tabs above to inspect other audit results.'}
            />
          </Card>
        ) : (
          grouped.visible.slice(0, 150).map((it) => (
            <Pressable
              key={it.id}
              disabled={!it.assetId}
              onPress={() => { if (it.assetId) nav.navigate('I-08', { id: it.assetId }); }}
              style={({ pressed }) => ({ opacity: pressed && it.assetId ? 0.7 : 1 })}
            >
              <Card style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: 12 }}>
                <View style={{ flex: 1, gap: 2 }}>
                  <AppText size={15} weight={700} numberOfLines={1}>
                    {it.assetCode ? `${it.assetCode} · ${it.assetName ?? ''}` : (it.epc ?? 'Tag')}
                  </AppText>
                  <AppText size={12} color={c.muted} numberOfLines={1}>
                    {[it.epc, it.action ? `Action: ${it.action.replace(/_/g, ' ')}` : null].filter(Boolean).join(' · ')}
                  </AppText>
                </View>
                <Chip label={it.result.replace(/_/g, ' ')} tone={resultTone(it.result)} />
              </Card>
            </Pressable>
          ))
        )}
      </ScrollView>
    </ScreenFrame>
  );
}
