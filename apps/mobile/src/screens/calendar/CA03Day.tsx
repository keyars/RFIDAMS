import { useCallback, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { countActiveFilters, useCalendarFilters } from '../../calendar/filterStore';
import {
  applyCalendarFilters,
  formatDayHeading,
  groupDayTasks,
  shiftDays,
} from '../../calendar/model';
import { openCalendarTask } from '../../calendar/openTask';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { syncBranch } from '../../sync/engine';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { SectionLabel } from '../../ui/SectionLabel';
import { CalendarTaskCard, CalendarViewSwitch, useCalendarTasks } from './parts';

export function CA03Day() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { date: paramDate } = (useRoute().params ?? {}) as { date?: string };
  const { rows, today, branchId, reload } = useCalendarTasks();
  const filters = useCalendarFilters();

  const [date, setDate] = useState(paramDate ?? filters.selectedDate ?? today);
  const [refreshing, setRefreshing] = useState(false);

  const filtered = useMemo(
    () => applyCalendarFilters(rows, { kinds: filters.kinds, status: filters.status, locationId: filters.locationId }, today),
    [rows, filters.kinds, filters.status, filters.locationId, today],
  );
  const groups = useMemo(() => groupDayTasks(date, filtered, today), [date, filtered, today]);
  const total = groups.attention.length + groups.scheduled.length + groups.completed.length + groups.ongoing.length;

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (branchId) await syncBranch(branchId, { withAssets: false }).catch(() => {});
      await reload();
    } finally {
      setRefreshing(false);
    }
  }, [branchId, reload]);

  const move = (delta: number) => {
    const next = shiftDays(date, delta);
    setDate(next);
    filters.setSelectedDate(next);
  };

  const filterCount = countActiveFilters(filters);

  return (
    <ScreenFrame routeId="CA-03" frame="inner" title="Day" sub={formatDayHeading(date, today)}>
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.primary} />}
      >
        <CalendarViewSwitch
          active="CA-03"
          filterCount={filterCount}
          onSwitch={(to) => nav.navigate(to, { date })}
          onToday={() => { setDate(today); filters.setSelectedDate(today); }}
          onFilter={() => nav.navigate('CA-04')}
        />

        {/* Day navigation + summary strip */}
        <Card style={{ gap: 10, padding: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Previous day"
              onPress={() => move(-1)}
              style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 10, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
            >
              <AppText size={20} weight={800}>‹</AppText>
            </Pressable>
            <AppText size={16} weight={800} head>{formatDayHeading(date, today)}</AppText>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Next day"
              onPress={() => move(1)}
              style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 10, backgroundColor: c.bg, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
            >
              <AppText size={20} weight={800}>›</AppText>
            </Pressable>
          </View>

          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1, backgroundColor: c.bg, borderRadius: 10, padding: 8, alignItems: 'center' }}>
              <AppText size={18} weight={800}>{total}</AppText>
              <AppText size={11} color={c.muted}>Total</AppText>
            </View>
            <View style={{ flex: 1, backgroundColor: groups.attention.length > 0 ? c.dangerTint : c.bg, borderRadius: 10, padding: 8, alignItems: 'center' }}>
              <AppText size={18} weight={800} color={groups.attention.length > 0 ? c.dangerText : c.text}>{groups.attention.length}</AppText>
              <AppText size={11} color={groups.attention.length > 0 ? c.dangerText : c.muted}>Needs action</AppText>
            </View>
            <View style={{ flex: 1, backgroundColor: c.bg, borderRadius: 10, padding: 8, alignItems: 'center' }}>
              <AppText size={18} weight={800} color={c.successText}>{groups.completed.length}</AppText>
              <AppText size={11} color={c.muted}>Done</AppText>
            </View>
          </View>
        </Card>

        {total === 0 ? (
          <Card>
            <EmptyState
              title="Nothing scheduled for this day"
              hint={filterCount > 0 ? 'Clear filters to see all tasks.' : 'Use the arrows above to check nearby days.'}
            />
          </Card>
        ) : null}

        {groups.attention.length > 0 ? (
          <View style={{ gap: 8 }}>
            <SectionLabel>{`Needs action (${groups.attention.length})`}</SectionLabel>
            {groups.attention.map((t) => (
              <CalendarTaskCard key={t.key} row={t} today={today} onPress={() => openCalendarTask(nav, t)} />
            ))}
          </View>
        ) : null}

        {groups.scheduled.length > 0 ? (
          <View style={{ gap: 8 }}>
            <SectionLabel>{`Scheduled (${groups.scheduled.length})`}</SectionLabel>
            {groups.scheduled.map((t) => (
              <CalendarTaskCard key={t.key} row={t} today={today} onPress={() => openCalendarTask(nav, t)} />
            ))}
          </View>
        ) : null}

        {groups.ongoing.length > 0 ? (
          <View style={{ gap: 8 }}>
            <SectionLabel>{`Ongoing (${groups.ongoing.length})`}</SectionLabel>
            {groups.ongoing.map((t) => (
              <CalendarTaskCard key={t.key} row={t} today={today} onPress={() => openCalendarTask(nav, t)} />
            ))}
          </View>
        ) : null}

        {groups.completed.length > 0 ? (
          <View style={{ gap: 8 }}>
            <SectionLabel>{`Completed (${groups.completed.length})`}</SectionLabel>
            {groups.completed.map((t) => (
              <CalendarTaskCard key={t.key} row={t} today={today} onPress={() => openCalendarTask(nav, t)} />
            ))}
          </View>
        ) : null}
      </ScrollView>
    </ScreenFrame>
  );
}
