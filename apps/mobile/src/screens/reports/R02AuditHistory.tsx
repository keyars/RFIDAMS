import { useMemo, useState } from 'react';
import { Pressable, ScrollView, TextInput, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { int, pct } from '../../dashboard/format';
import { useCached } from '../../dashboard/useCached';
import {
  filterAuditHistory,
  type AuditHistoryItem,
  type AuditHistoryTab,
} from '../../reports/data';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { body } from '../../theme/fonts';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icon';
import { StatusTabs } from '../../ui/StatusTabs';

function statusBadge(st: string): { label: string; tone: 'success' | 'primary' | 'danger' | 'warning' | 'neutral' } {
  const s = st.toLowerCase();
  if (s === 'approved') return { label: 'Approved', tone: 'success' };
  if (s === 'to_review' || s === 'submitted') return { label: 'Waiting review', tone: 'primary' };
  if (s === 'rejected' || s === 're_audit') return { label: 'Re-audit', tone: 'danger' };
  if (s === 'in_progress') return { label: 'In progress', tone: 'warning' };
  return { label: st.replace(/_/g, ' '), tone: 'neutral' };
}

function fmtDate(iso: string | null): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return iso.slice(0, 10);
  }
}

export function R02AuditHistory() {
  const { c, scale } = useTheme();
  const nav = useNavigation<any>();
  const { data, loading, error } = useCached<{ sessions: AuditHistoryItem[] }>('audit-history:90', 'audit-sessions?mine=1&days=90');
  const [tab, setTab] = useState<AuditHistoryTab>('all');
  const [query, setQuery] = useState('');

  const sessions = useMemo(() => data?.sessions ?? [], [data]);
  const counts = useMemo(() => ({
    all: sessions.length,
    approved: filterAuditHistory(sessions, 'approved', '').length,
    waiting: filterAuditHistory(sessions, 'waiting', '').length,
    rejected: filterAuditHistory(sessions, 'rejected', '').length,
  }), [sessions]);

  const visible = useMemo(() => filterAuditHistory(sessions, tab, query), [sessions, tab, query]);

  return (
    <ScreenFrame routeId="R-02" frame="inner" title="Audit history" sub="Last 90 days · my audits">
      <View style={{ paddingTop: 12, paddingBottom: 8 }}>
        <StatusTabs
          active={tab}
          onChange={(k) => setTab(k as AuditHistoryTab)}
          tabs={[
            { key: 'all', label: 'All', count: counts.all },
            { key: 'approved', label: 'Approved', count: counts.approved },
            { key: 'waiting', label: 'Waiting', count: counts.waiting },
            { key: 'rejected', label: 'Re-audit', count: counts.rejected },
          ]}
        />
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1.5, borderColor: c.inputBorder, borderRadius: 12, paddingHorizontal: 12, minHeight: 46, backgroundColor: c.card }}>
          <Icon name="search" size={16} color={c.muted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search by location or audit code…"
            placeholderTextColor={c.faint}
            autoCorrect={false}
            style={{ flex: 1, color: c.text, fontFamily: body[600], fontSize: 14 * scale }}
          />
        </View>

        {visible.length === 0 ? (
          <Card>
            <EmptyState
              title={loading ? 'Loading audit history…' : error ? 'Could not load history' : 'No audits found'}
              hint={error ?? 'Completed and submitted audits from the last 90 days appear here.'}
            />
          </Card>
        ) : (
          visible.map((s) => {
            const badge = statusBadge(s.status);
            return (
              <Pressable
                key={s.id}
                accessibilityRole="button"
                onPress={() => nav.navigate('R-03', { sessionId: s.id, session: s })}
                style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1 })}
              >
                <Card style={{ gap: 8 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <AppText size={16} weight={800}>{s.locationName}</AppText>
                      <AppText size={12} color={c.muted}>
                        {[s.code, fmtDate(s.submittedAt ?? s.startedAt)].filter(Boolean).join(' · ')}
                      </AppText>
                    </View>
                    <Chip label={badge.label} tone={badge.tone} />
                  </View>

                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <View style={{ flex: 1, backgroundColor: c.bg, borderRadius: 10, padding: 8 }}>
                      <AppText size={16} weight={800}>{int(s.found)} / {int(s.expected)}</AppText>
                      <AppText size={11} color={c.muted}>Found</AppText>
                    </View>
                    <View style={{ flex: 1, backgroundColor: s.missing > 0 ? c.dangerTint : c.bg, borderRadius: 10, padding: 8 }}>
                      <AppText size={16} weight={800} color={s.missing > 0 ? c.dangerText : c.text}>{int(s.missing)}</AppText>
                      <AppText size={11} color={s.missing > 0 ? c.dangerText : c.muted}>Missing</AppText>
                    </View>
                    <View style={{ flex: 1, backgroundColor: c.bg, borderRadius: 10, padding: 8 }}>
                      <AppText size={16} weight={800} color={c.successText}>{s.foundPct != null ? pct(s.foundPct) : '—'}</AppText>
                      <AppText size={11} color={c.muted}>Accuracy</AppText>
                    </View>
                  </View>

                  {s.comment ? (
                    <AppText size={12} color={c.muted} numberOfLines={2}>Reviewer: “{s.comment}”</AppText>
                  ) : null}
                </Card>
              </Pressable>
            );
          })
        )}
      </ScrollView>
    </ScreenFrame>
  );
}
