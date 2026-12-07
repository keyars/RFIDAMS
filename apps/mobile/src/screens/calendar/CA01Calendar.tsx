import { useCallback, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { countActiveFilters, useCalendarFilters } from '../../calendar/filterStore';
import {
  applyCalendarFilters,
  buildMonthGrid,
  formatDayHeading,
  formatMonthTitle,
  parseIsoDate,
  shiftMonth,
  WEEKDAY_HEADERS,
} from '../../calendar/model';
import { openCalendarTask } from '../../calendar/openTask';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { syncBranch } from '../../sync/engine';
import { KIND_COLOR } from '../../tasks/model';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { EmptyState } from '../../ui/EmptyState';
import { CalendarTaskCard, CalendarViewSwitch, useCalendarTasks } from './parts';

export function CA01Calendar() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { rows, today, branchId, reload } = useCalendarTasks();
  const filters = useCalendarFilters();

  const selectedDate = filters.selectedDate ?? today;
  const initP = parseIsoDate(selectedDate);
  const [cursor, setCursor] = useState({ year: initP.year, month: initP.month });
  const [refreshing, setRefreshing] = useState(false);

  const filtered = useMemo(
    () => applyCalendarFilters(rows, { kinds: filters.kinds, status: filters.status, locationId: filters.locationId }, today),
    [rows, filters.kinds, filters.status, filters.locationId, today],
  );
  const grid = useMemo(() => buildMonthGrid(cursor.year, cursor.month, filtered, today), [cursor, filtered, today]);

  const dayTasks = useMemo(() => {
    const dated = grid.byDate.get(selectedDate) ?? [];
    return selectedDate === today ? [...dated, ...grid.unscheduled] : dated;
  }, [grid, selectedDate, today]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (branchId) await syncBranch(branchId, { withAssets: false }).catch(() => {});
      await reload();
    } finally {
      setRefreshing(false);
    }
  }, [branchId, reload]);

  const jumpToday = () => {
    const p = parseIsoDate(today);
    setCursor({ year: p.year, month: p.month });
    filters.setSelectedDate(today);
  };

  const filterCount = countActiveFilters(filters);

  return (
    <ScreenFrame routeId="CA-01" frame="inner" title="Calendar" sub={formatMonthTitle(cursor.year, cursor.month)}>
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.primary} />}
      >
        <CalendarViewSwitch
          active="CA-01"
          filterCount={filterCount}
          onSwitch={(to) => nav.navigate(to, { date: selectedDate })}
          onToday={jumpToday}
          onFilter={() => nav.navigate('CA-04')}
        />

        {/* Month grid card */}
        <Card style={{ gap: 10, padding: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Previous month"
              onPress={() => setCursor((cur) => shiftMonth(cur.year, cur.month, -1))}
              style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 10, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
            >
              <AppText size={20} weight={800}>‹</AppText>
            </Pressable>
            <View style={{ alignItems: 'center', gap: 2 }}>
              <AppText size={17} weight={800} head>{formatMonthTitle(cursor.year, cursor.month)}</AppText>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                <Chip label={`${grid.monthTotal} scheduled`} tone="neutral" />
                {grid.monthOverdue > 0 ? <Chip label={`${grid.monthOverdue} overdue`} tone="danger" /> : null}
              </View>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Next month"
              onPress={() => setCursor((cur) => shiftMonth(cur.year, cur.month, 1))}
              style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 10, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
            >
              <AppText size={20} weight={800}>›</AppText>
            </Pressable>
          </View>

          {/* Weekday labels */}
          <View style={{ flexDirection: 'row' }}>
            {WEEKDAY_HEADERS.map((w) => (
              <View key={w} style={{ flex: 1, alignItems: 'center', paddingVertical: 4 }}>
                <AppText size={11} weight={700} color={c.muted}>{w}</AppText>
              </View>
            ))}
          </View>

          {/* 6 rows x 7 cols */}
          {Array.from({ length: 6 }, (_, rowIdx) => (
            <View key={rowIdx} style={{ flexDirection: 'row' }}>
              {grid.cells.slice(rowIdx * 7, rowIdx * 7 + 7).map((cell) => {
                const selected = cell.date === selectedDate;
                return (
                  <Pressable
                    key={cell.date}
                    accessibilityRole="button"
                    accessibilityLabel={`${cell.date}, ${cell.count} tasks`}
                    onPress={() => {
                      filters.setSelectedDate(cell.date);
                      if (!cell.inMonth) {
                        const p = parseIsoDate(cell.date);
                        setCursor({ year: p.year, month: p.month });
                      }
                    }}
                    style={({ pressed }) => ({
                      flex: 1,
                      minHeight: 46,
                      borderRadius: 10,
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 3,
                      backgroundColor: selected ? c.primary : cell.isToday ? c.primaryTint : 'transparent',
                      borderWidth: cell.isToday && !selected ? 1.5 : 0,
                      borderColor: c.primary,
                      opacity: pressed ? 0.65 : cell.inMonth ? 1 : 0.38,
                    })}
                  >
                    <AppText
                      size={14}
                      weight={selected || cell.isToday ? 800 : 600}
                      color={selected ? '#FFFFFF' : cell.overdueCount > 0 ? c.danger : c.text}
                    >
                      {cell.day}
                    </AppText>
                    <View style={{ flexDirection: 'row', gap: 2, height: 6, alignItems: 'center' }}>
                      {cell.dots.map((kind) => (
                        <View
                          key={kind}
                          style={{
                            width: 5,
                            height: 5,
                            borderRadius: 3,
                            backgroundColor: selected ? '#FFFFFF' : KIND_COLOR[kind].fg,
                          }}
                        />
                      ))}
                    </View>
                  </Pressable>
                );
              })}
            </View>
          ))}
        </Card>

        {/* Selected day agenda */}
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 4 }}>
          <AppText size={16} weight={800} head>{formatDayHeading(selectedDate, today)}</AppText>
          <Pressable accessibilityRole="button" onPress={() => nav.navigate('CA-03', { date: selectedDate })}>
            <AppText size={13} weight={800} color={c.primary}>Day view ›</AppText>
          </Pressable>
        </View>

        {dayTasks.length === 0 ? (
          <Card>
            <EmptyState
              title="No tasks on this day"
              hint={filterCount > 0 ? 'Try clearing filters to see all scheduled work.' : 'Tap another highlighted day on the calendar.'}
            />
          </Card>
        ) : (
          dayTasks.map((t) => (
            <CalendarTaskCard key={t.key} row={t} today={today} onPress={() => openCalendarTask(nav, t)} />
          ))
        )}
      </ScrollView>
    </ScreenFrame>
  );
}
