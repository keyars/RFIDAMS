import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, TextInput, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { countActiveFilters, useCalendarFilters } from '../../calendar/filterStore';
import type { CalendarStatusFilter } from '../../calendar/model';
import { openDb } from '../../data/db/open';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { KIND_COLOR, KIND_LABEL, KIND_ORDER } from '../../tasks/model';
import { body } from '../../theme/fonts';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Icon } from '../../ui/Icon';
import { RadioOption } from '../../ui/RadioOption';
import { SectionLabel } from '../../ui/SectionLabel';

type LocRow = { id: string; name: string; path: string };

const STATUS_OPTIONS: Array<{ key: CalendarStatusFilter; label: string; sub: string }> = [
  { key: 'all', label: 'All tasks', sub: 'Show open, overdue, and completed tasks' },
  { key: 'open', label: 'Open only', sub: 'Hide completed tasks' },
  { key: 'overdue', label: 'Overdue only', sub: 'Only tasks past their due date' },
  { key: 'done', label: 'Completed only', sub: 'Only finished or approved tasks' },
];

export function CA04CalendarFilters() {
  const { c, scale } = useTheme();
  const nav = useNavigation<any>();
  const filters = useCalendarFilters();

  const [locations, setLocations] = useState<LocRow[]>([]);
  const [query, setQuery] = useState('');

  useEffect(() => {
    void openDb()
      .then((db) => db.all<{ id: string; name: string | null; path: string | null }>('SELECT id, name, path FROM locations ORDER BY path ASC, name ASC'))
      .then((rows) => setLocations(rows.map((r) => ({ id: r.id, name: r.name ?? 'Location', path: r.path ?? r.name ?? '' }))))
      .catch(() => {});
  }, []);

  const filteredLocs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return locations
      .filter((l) => !q || l.name.toLowerCase().includes(q) || l.path.toLowerCase().includes(q))
      .slice(0, 30);
  }, [locations, query]);

  const activeCount = countActiveFilters(filters);

  return (
    <ScreenFrame
      routeId="CA-04"
      frame="inner"
      title="Calendar filters"
      sub={activeCount > 0 ? `${activeCount} filter${activeCount === 1 ? '' : 's'} active` : 'Showing all tasks'}
    >
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
        {/* Task Types */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Task types</SectionLabel>
          <Card style={{ gap: 10 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {KIND_ORDER.map((kind) => {
                const selected = filters.kinds.includes(kind);
                const col = KIND_COLOR[kind];
                return (
                  <Pressable
                    key={kind}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: selected }}
                    onPress={() => filters.toggleKind(kind)}
                    style={({ pressed }) => ({
                      minHeight: 44,
                      paddingHorizontal: 14,
                      borderRadius: 12,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 8,
                      borderWidth: 2,
                      borderColor: selected ? col.fg : c.inputBorder,
                      backgroundColor: selected ? col.bg : c.bg,
                      opacity: pressed ? 0.7 : 1,
                    })}
                  >
                    <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: col.fg }} />
                    <AppText size={14} weight={700} color={selected ? col.fg : c.text}>{KIND_LABEL[kind]}</AppText>
                  </Pressable>
                );
              })}
            </View>
            <AppText size={12} color={c.muted}>
              Leave all unselected to include every task type.
            </AppText>
          </Card>
        </View>

        {/* Status */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Status</SectionLabel>
          <Card style={{ gap: 8 }}>
            {STATUS_OPTIONS.map((opt) => (
              <RadioOption
                key={opt.key}
                label={opt.label}
                sub={opt.sub}
                selected={filters.status === opt.key}
                onPress={() => filters.setStatus(opt.key)}
              />
            ))}
          </Card>
        </View>

        {/* Location */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Location</SectionLabel>
          <Card style={{ gap: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1.5, borderColor: c.inputBorder, borderRadius: 12, paddingHorizontal: 12, minHeight: 46, backgroundColor: c.bg }}>
              <Icon name="search" size={16} color={c.muted} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder="Filter by room or floor…"
                placeholderTextColor={c.faint}
                autoCorrect={false}
                style={{ flex: 1, color: c.text, fontFamily: body[600], fontSize: 14 * scale }}
              />
            </View>
            <RadioOption
              label="All locations"
              selected={filters.locationId === null}
              onPress={() => filters.setLocationId(null)}
            />
            {filteredLocs.map((loc) => (
              <RadioOption
                key={loc.id}
                label={loc.name}
                sub={loc.path !== loc.name ? loc.path : undefined}
                selected={filters.locationId === loc.id}
                onPress={() => filters.setLocationId(loc.id)}
              />
            ))}
          </Card>
        </View>

        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}>
            <Button label="Reset all" kind="secondary" onPress={() => filters.reset()} disabled={activeCount === 0} tall={false} />
          </View>
          <View style={{ flex: 1 }}>
            <Button label="Apply filters" onPress={() => nav.goBack()} tall={false} />
          </View>
        </View>
      </ScrollView>
    </ScreenFrame>
  );
}
