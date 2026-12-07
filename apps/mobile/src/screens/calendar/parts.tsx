import { useCallback, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';
import { dateInZone } from '../../dashboard/dates';
import { serverNow, useSync } from '../../sync/syncStore';
import { readTasks } from '../../tasks/load';
import { KIND_COLOR, KIND_LABEL, type TaskRow } from '../../tasks/model';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { Icon } from '../../ui/Icon';
import { isOverdue } from '../../calendar/model';

/** Loads live tasks from SQLite whenever a calendar screen focuses. */
export function useCalendarTasks() {
  const branchId = useDevice((s) => s.workingBranch?.id ?? null);
  const settings = useSync((s) => s.settings);
  const lastSyncedAt = useSync((s) => s.lastSyncedAt);
  const timeZone = settings?.company.timeZone ?? 'UTC';
  const today = settings?.today ?? dateInZone(serverNow(), timeZone);

  const [rows, setRows] = useState<TaskRow[]>([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    try {
      const db = await openDb();
      const loaded = await readTasks(db, { today, timeZone, branchId });
      setRows(loaded);
    } catch { /* ignore */ } finally {
      setLoading(false);
    }
  }, [today, timeZone, branchId]);

  useFocusEffect(useCallback(() => { void reload(); }, [reload, lastSyncedAt]));

  return { rows, loading, today, branchId, reload };
}

export function CalendarViewSwitch({
  active,
  filterCount,
  onSwitch,
  onToday,
  onFilter,
}: {
  active: 'CA-01' | 'CA-02' | 'CA-03';
  filterCount: number;
  onSwitch: (to: 'CA-01' | 'CA-02' | 'CA-03') => void;
  onToday: () => void;
  onFilter: () => void;
}) {
  const { c } = useTheme();
  const views: Array<{ id: 'CA-01' | 'CA-02' | 'CA-03'; label: string }> = [
    { id: 'CA-01', label: 'Month' },
    { id: 'CA-02', label: 'Week' },
    { id: 'CA-03', label: 'Day' },
  ];
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <View style={{ flex: 1, flexDirection: 'row', backgroundColor: c.card, borderRadius: 12, borderWidth: 1, borderColor: c.cardBorder, padding: 3, gap: 3 }}>
        {views.map((v) => {
          const on = v.id === active;
          return (
            <Pressable
              key={v.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              onPress={() => { if (!on) onSwitch(v.id); }}
              style={({ pressed }) => ({
                flex: 1,
                minHeight: 38,
                borderRadius: 9,
                backgroundColor: on ? c.primary : 'transparent',
                alignItems: 'center',
                justifyContent: 'center',
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <AppText size={13} weight={800} color={on ? '#FFFFFF' : c.text}>{v.label}</AppText>
            </Pressable>
          );
        })}
      </View>
      <Pressable
        accessibilityRole="button"
        onPress={onToday}
        style={({ pressed }) => ({
          minHeight: 44,
          paddingHorizontal: 10,
          borderRadius: 12,
          backgroundColor: c.card,
          borderWidth: 1,
          borderColor: c.cardBorder,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: pressed ? 0.7 : 1,
        })}
      >
        <AppText size={13} weight={700} color={c.primary}>Today</AppText>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={filterCount > 0 ? `Filters, ${filterCount} active` : 'Filters'}
        onPress={onFilter}
        style={({ pressed }) => ({
          minHeight: 44,
          paddingHorizontal: 12,
          borderRadius: 12,
          backgroundColor: filterCount > 0 ? c.primaryTint : c.card,
          borderWidth: filterCount > 0 ? 2 : 1,
          borderColor: filterCount > 0 ? c.primary : c.cardBorder,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 5,
          opacity: pressed ? 0.7 : 1,
        })}
      >
        <Icon name="layers" size={16} color={filterCount > 0 ? c.primary : c.text} />
        {filterCount > 0 ? <AppText size={13} weight={800} color={c.primary}>{filterCount}</AppText> : null}
      </Pressable>
    </View>
  );
}

export function CalendarTaskCard({ row, today, onPress }: { row: TaskRow; today: string; onPress: () => void }) {
  const { c } = useTheme();
  const col = KIND_COLOR[row.kind];
  const overdue = isOverdue(row, today);
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1 })}>
      <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12 }}>
        <View style={{ width: 6, alignSelf: 'stretch', borderRadius: 3, backgroundColor: overdue ? c.danger : col.fg }} />
        <View style={{ flex: 1, gap: 3 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6, backgroundColor: col.bg }}>
              <AppText size={11} weight={800} color={col.fg}>{KIND_LABEL[row.kind]}</AppText>
            </View>
            {overdue ? <Chip label="Overdue" tone="danger" /> : null}
            {!overdue && row.chip ? <Chip label={row.chip.label} tone={row.chip.tone} /> : null}
          </View>
          <AppText size={15} weight={800} numberOfLines={2}>{row.title}</AppText>
          {row.sub ? <AppText size={12} color={c.muted} numberOfLines={2}>{row.sub}</AppText> : null}
          {row.progress !== null && !row.done ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 }}>
              <View style={{ flex: 1, height: 5, borderRadius: 3, backgroundColor: c.line, overflow: 'hidden' }}>
                <View style={{ width: `${Math.max(4, Math.round(row.progress))}%`, height: '100%', backgroundColor: col.fg }} />
              </View>
              <AppText size={11} weight={700} color={c.muted}>{Math.round(row.progress)}%</AppText>
            </View>
          ) : null}
        </View>
        <AppText size={20} color={c.faint}>›</AppText>
      </Card>
    </Pressable>
  );
}
