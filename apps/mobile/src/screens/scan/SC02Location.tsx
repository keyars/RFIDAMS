import { useMemo, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Pressable, TextInput, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Icon } from '../../ui/Icon';
import { EmptyState } from '../../ui/EmptyState';
import { useTheme } from '../../theme/ThemeProvider';
import { reader, requireScanner } from '../../reader';
import { openDb } from '../../data/db/open';
import { sqlLookup } from '../../scan/lookup';
import { scanLocationTag } from '../../scan/locationTag';
import { filterPlaces, type Place } from '../../scan/places';
import { useScanChoice } from '../../scan/choice';
import { PlaceCard, SectionTitle } from './parts';
import { usePlaces } from './usePlaces';

/** SC-02: find a place by name, by its tag, from my tasks or recent places, or browse the whole tree. */
export function SC02Location() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const choice = useScanChoice();
  const places = usePlaces();
  const [q, setQ] = useState('');
  const [finding, setFinding] = useState(false);
  const found = useMemo(() => filterPlaces(places.tree, q).map((n) => places.place(n.id)).filter((p): p is Place => !!p), [q, places.tree, places.tasks, places.recent]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (p: Place, by: 'list' | 'search' | 'location_tag_scan') => { choice.set({ locationId: p.id, taskId: p.taskId, chosenBy: by }); nav.goBack(); };
  const byTag = async () => {
    if (!requireScanner() || finding) return;
    setFinding(true);
    try {
      const r = await scanLocationTag(reader, await sqlLookup(await openDb()));
      if ('locationId' in r) { const p = places.place(r.locationId); if (p) choose(p, 'location_tag_scan'); else Alert.alert('Place not on this handheld', 'That location tag belongs to a place this handheld has not downloaded.'); }
      else Alert.alert(r.error === 'timeout' ? 'No location tag read' : r.error === 'busy' ? 'Scanner is busy' : 'Could not read', r.error === 'timeout' ? 'Pull the trigger near the location tag and try again.' : 'Try again in a moment.');
    } finally { setFinding(false); }
  };

  type Row = { k: string; kind: 'head'; text: string } | { k: string; kind: 'place'; place: Place; by: 'list' | 'search' };
  const rows: Row[] = q.trim()
    ? found.map((p) => ({ k: p.id, kind: 'place' as const, place: p, by: 'search' as const }))
    : [
        ...(places.tasks.length ? [{ k: 'h1', kind: 'head' as const, text: 'MY TASK LOCATIONS' }, ...places.tasks.map((p) => ({ k: `t${p.id}`, kind: 'place' as const, place: p, by: 'list' as const }))] : []),
        ...(places.recent.length ? [{ k: 'h2', kind: 'head' as const, text: 'RECENT' }, ...places.recent.map((p) => ({ k: `r${p.id}`, kind: 'place' as const, place: p, by: 'list' as const }))] : []),
      ];

  return (
    <ScreenFrame routeId="SC-02" frame="inner" title="Choose location" sub="Where are you scanning?">
      <FlatList
        data={rows} keyExtractor={(r) => r.k} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, gap: 10, flexGrow: 1 }}
        ListHeaderComponent={(
          <View style={{ flexDirection: 'row', gap: 10, marginBottom: 6 }}>
            <View style={{ flex: 1, minHeight: 52, borderRadius: 14, backgroundColor: c.card, borderWidth: 2, borderColor: c.cardBorder, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8 }}>
              <Icon name="search" size={18} color={c.muted} />
              <TextInput value={q} onChangeText={setQ} placeholder="Room, floor, department…" placeholderTextColor={c.faint} autoCorrect={false} returnKeyType="search" accessibilityLabel="Search places" style={{ flex: 1, fontSize: 16, color: c.text, paddingVertical: 8 }} />
              {q ? <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => setQ('')} hitSlop={10}><Icon name="close" size={16} color={c.muted} /></Pressable> : null}
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Scan location tag" onPress={byTag} style={{ width: 84, borderRadius: 14, backgroundColor: c.scan, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 }}>
              {finding ? <ActivityIndicator color="#0B1B3F" /> : <AppText size={14} weight={800} color="#0B1B3F" style={{ textAlign: 'center' }}>Scan loc. tag</AppText>}
            </Pressable>
          </View>
        )}
        renderItem={({ item }) => item.kind === 'head'
          ? <AppText size={13} weight={800} color={c.textSecondary} style={{ letterSpacing: 0.6, marginTop: 6 }}>{item.text}</AppText>
          : <PlaceCard place={item.place} onPress={() => choose(item.place, item.by)} />}
        ListEmptyComponent={places.loading ? <ActivityIndicator color={c.primary} /> : q.trim() ? <EmptyState title="No place matches" hint={`Nothing is called “${q.trim()}”. Try part of the name.`} /> : <EmptyState title="No task or recent places" hint="Search above, or browse all buildings and floors." />}
        ListFooterComponent={(
          <Pressable accessibilityRole="button" onPress={() => nav.navigate('I-02')} style={{ marginTop: 6, minHeight: 56, borderRadius: 14, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder, alignItems: 'center', justifyContent: 'center' }}>
            <AppText head weight={800} size={16}>Browse all buildings and floors</AppText>
          </Pressable>
        )}
      />
    </ScreenFrame>
  );
}
