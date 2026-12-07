import { useCallback, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { countActiveFilters, useCalendarFilters } from '../../calendar/filterStore';
import {
  applyCalendarFilters,
  buildWeekDays,
  formatDayHeading,
  formatWeekRange,
  shiftDays,
} from '../../calendar/model';
import { openCalendarTask } from '../../calendar/openTask';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { syncBranch } from '../../sync/engine';
import { KIND_COLOR } from '../../tasks/model';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { CalendarTaskCard, CalendarViewSwitch, useCalendarTasks } from './parts';

export function CA02Week() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { date: paramDate } = (useRoute().params ?? {}) as { date?: string };
  const { rows, today, branchId, reload } = useCalendarTasks();
  const filters = useCalendarFilters();

  const [anchor, setAnchor] = useState(paramDate ?? filters.selectedDate ?? today);
  const [refreshing, setRefreshing] = useState(false);

  const filtered = useMemo(
    () => applyCalendarFilters(rows, { kinds: filters.kinds, status: filters.status, locationId: filters.locationId }, today),
    [rows, filters.kinds, filters.status, filters.locationId, today],
  );
  const days = useMemo(() => buildWeekDays(anchor, filtered, today), [anchor, filtered, today]);
  const rangeLabel = days.length === 7 ? formatWeekRange(days[0]!.date, days[6]!.date) : '';

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (branchId) await syncBranch(branchId, { withAssets: false }).catch(() => {});
      await reload();
    } finally {
      setRefreshing(false);
    }
  }, [branchId, reload]);

  const filterCount = countActiveFilters(filters);
  const weekTotal = days.reduce((s, d) => s + d.count, 0);

  return (
    <ScreenFrame routeId="CA-02" frame="inner" title="Week" sub={rangeLabel}>
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.primary} />}
      >
        <CalendarViewSwitch
          active="CA-02"
          filterCount={filterCount}
          onSwitch={(to) => nav.navigate(to, { date: anchor })}
          onToday={() => { setAnchor(today); filters.setSelectedDate(today); }}
          onFilter={() => nav.navigate('CA-04')}
        />

        {/* Week navigation + 7-day strip */}
        <Card style={{ gap: 10, padding: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Previous week"
              onPress={() => setAnchor((a) => shiftDays(a, -7))}
              style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 10, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
            >
              <AppText size={20} weight={800}>‹</AppText>
            </Pressable>
            <View style={{ alignItems: 'center' }}>
              <AppText size={16} weight={800} head>{rangeLabel}</AppText>
              <AppText size={12} color={c.muted}>{weekTotal} task{weekTotal === 1 ? '' : 's'} this week</AppText>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Next week"
              onPress={() => setAnchor((a) => shiftDays(a, 7))}
              style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 10, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
            >
              <AppText size={20} weight={800}>›</AppText>
            </Pressable>
          </View>

          <View style={{ flexDirection: 'row', gap: 4 }}>
            {days.map((d) => {
              const selected = d.date === anchor;
              return (
                <Pressable
                  key={d.date}
                  accessibilityRole="button"
                  onPress={() => { setAnchor(d.date); filters.setSelectedDate(d.date); }}
                  style={({ pressed }) => ({
                    flex: 1,
                    minHeight: 62,
                    borderRadius: 12,
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 3,
                    backgroundColor: selected ? c.primary : d.isToday ? c.primaryTint : c.bg,
                    borderWidth: d.isToday && !selected ? 1.5 : 0,
                    borderColor: c.primary,
                    opacity: pressed ? 0.7 : 1,
                  })}
                >
                  <AppText size={11} weight={700} color={selected ? '#DCE7FF' : c.muted}>{d.shortLabel}</AppText>
                  <AppText size={15} weight={800} color={selected ? '#FFFFFF' : d.overdueCount > 0 ? c.danger : c.text}>{d.dayNum}</AppText>
                  <View style={{ flexDirection: 'row', gap: 2, height: 5 }}>
                    {d.dots.slice(0, 3).map((k) => (
                      <View key={k} style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: selected ? '#FFFFFF' : KIND_COLOR[k].fg }} />
                    ))}
                  </View>
                </Pressable>
              );
            })}
          </View>
        </Card>

        {weekTotal === 0 ? (
          <Card>
            <EmptyState
              title="No tasks scheduled this week"
              hint={filterCount > 0 ? 'Try clearing filters or moving to another week.' : 'Use the arrows above to browse other weeks.'}
            />
          </Card>
        ) : (
          days
            .filter((d) => d.tasks.length > 0)
            .map((d) => (
              <View key={d.date} style={{ gap: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 4 }}>
                  <AppText size={15} weight={800} head>{formatDayHeading(d.date, today)}</AppText>
                  <Pressable accessibilityRole="button" onPress={() => nav.navigate('CA-03', { date: d.date })}>
                    <AppText size={13} weight={700} color={c.primary}>{d.count} · Open ›</AppText>
                  </Pressable>
                </View>
                {d.tasks.map((t) => (
                  <CalendarTaskCard key={t.key} row={t} today={today} onPress={() => openCalendarTask(nav, t)} />
                ))}
              </View>
            ))
        )}
      </ScrollView>
    </ScreenFrame>
  );
}
