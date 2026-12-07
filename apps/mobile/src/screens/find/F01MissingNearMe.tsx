import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';
import { loadMissingNearMe, type FindFilter, type FindSummary } from '../../find/store';
import { requireScanner } from '../../reader';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { EmptyState } from '../../ui/EmptyState';
import { RadioOption } from '../../ui/RadioOption';
import { SectionLabel } from '../../ui/SectionLabel';

interface LocChoice {
  id: string;
  name: string;
  path: string;
}

/** F-01: Missing near me — live missing cases & watchlists from local SQLite, grouped by location. */
export function F01MissingNearMe() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const branchName = useDevice((s) => s.workingBranch?.name ?? 'This branch');

  const [filter, setFilter] = useState<FindFilter>('all');
  const [loc, setLoc] = useState<LocChoice | null>(null);
  const [q, setQ] = useState('');
  const [summary, setSummary] = useState<FindSummary | null>(null);
  const [locations, setLocations] = useState<LocChoice[]>([]);
  const [locModal, setLocModal] = useState(false);
  const [locSearch, setLocSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const db = await openDb();
      const [s, locs] = await Promise.all([
        loadMissingNearMe(db, { filter, locationPath: loc?.path ?? null, q }),
        db.all<LocChoice>('SELECT id, name, path FROM locations WHERE path IS NOT NULL ORDER BY path LIMIT 500'),
      ]);
      setSummary(s);
      setLocations(locs);
    } finally {
      setLoading(false);
    }
  }, [filter, loc?.path, q]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  useEffect(() => {
    void load();
  }, [load]);

  const taggedCount = useMemo(
    () => (summary ? summary.groups.reduce((sum, g) => sum + g.items.filter((i) => i.epc).length, 0) : 0),
    [summary],
  );

  const filteredLocs = useMemo(() => {
    const s = locSearch.trim().toLowerCase();
    if (!s) return locations;
    return locations.filter((l) => l.name.toLowerCase().includes(s) || l.path.toLowerCase().includes(s));
  }, [locations, locSearch]);

  return (
    <ScreenFrame
      routeId="F-01"
      frame="inner"
      title="Find missing"
      sub={summary ? `${summary.missing.toLocaleString()} missing · ${branchName}` : branchName}
    >
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled">
        {/* 3 summary tiles */}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          {[
            { label: 'Missing', value: summary?.missing ?? 0, color: c.dangerText },
            { label: 'Watchlist', value: summary?.watchlist ?? 0, color: '#B45309' },
            { label: 'Recovered today', value: summary?.recoveredToday ?? 0, color: '#166534' },
          ].map((t) => (
            <Card key={t.label} style={{ flex: 1, alignItems: 'center', paddingVertical: 12, gap: 2 }}>
              <AppText head weight={800} size={22} color={t.color}>{t.value.toLocaleString()}</AppText>
              <AppText size={11} color={c.muted} numberOfLines={1}>{t.label}</AppText>
            </Card>
          ))}
        </View>

        {/* Search + filters */}
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder="Search asset code, name or place…"
          placeholderTextColor={c.muted}
          style={{
            minHeight: 46,
            borderRadius: 12,
            borderWidth: 1.5,
            borderColor: c.inputBorder,
            backgroundColor: c.card,
            paddingHorizontal: 14,
            color: c.text,
            fontSize: 15,
          }}
        />

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Chip label="All" tone="primary" selected={filter === 'all'} onPress={() => setFilter('all')} />
          <Chip label={`Watchlist (${summary?.watchlist ?? 0})`} tone="warning" selected={filter === 'watchlist'} onPress={() => setFilter('watchlist')} />
          <Chip label="Over 30d" tone="danger" selected={filter === 'over30'} onPress={() => setFilter('over30')} />
          <Chip
            label={loc ? `Place: ${loc.name} ×` : 'Near a place…'}
            tone={loc ? 'primary' : 'neutral'}
            selected={Boolean(loc)}
            onPress={() => (loc ? setLoc(null) : (setLocSearch(''), setLocModal(true)))}
          />
        </View>

        {/* Hunt all tagged banner */}
        {taggedCount > 0 ? (
          <Button
            label={`Hunt all ${taggedCount.toLocaleString()} tagged assets together`}
            color="#DC2626"
            onPress={() => {
              if (!__DEV__ && !requireScanner()) return;
              nav.navigate('SC-08', { locationId: loc?.id });
            }}
          />
        ) : null}

        {/* Grouped list */}
        {loading && !summary ? (
          <ActivityIndicator color={c.primary} style={{ padding: 24 }} />
        ) : !summary || summary.groups.length === 0 ? (
          <EmptyState
            title="No missing assets match"
            hint={filter !== 'all' || loc || q ? 'Clear a filter to see all missing assets in this branch.' : 'Every asset in this branch is accounted for.'}
          />
        ) : (
          summary.groups.map((g) => (
            <View key={g.locationId ?? '__none__'} style={{ gap: 8 }}>
              <SectionLabel>{`${g.locationName.toUpperCase()} · ${g.items.length}`}</SectionLabel>
              {g.items.map((it) => (
                <Card key={it.assetId} style={{ gap: 8 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <View style={{ flex: 1 }}>
                      <AppText weight={800} size={15} numberOfLines={2}>{it.name}</AppText>
                      <AppText size={13} color={c.muted} numberOfLines={1}>
                        {it.code} · {it.daysMissing > 0 ? `Missing ${it.daysMissing}d` : 'Missing today'}
                        {!it.epc ? ' · No tag' : ''}
                      </AppText>
                    </View>
                    {it.onWatchlist ? (
                      <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: '#FEF3C7' }}>
                        <AppText size={11} weight={800} color="#92400E">Watchlist</AppText>
                      </View>
                    ) : null}
                  </View>

                  {it.lastNote ? (
                    <AppText size={12} color={c.muted} numberOfLines={2}>
                      Last check: {it.lastNote.note}
                    </AppText>
                  ) : null}

                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    {it.epc ? (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          if (!__DEV__ && !requireScanner()) return;
                          nav.navigate('SC-08', { assetId: it.assetId, locationId: it.locationId ?? undefined });
                        }}
                        style={{ flex: 1, minHeight: 40, borderRadius: 10, backgroundColor: '#FDEEEE', alignItems: 'center', justifyContent: 'center' }}
                      >
                        <AppText size={13} weight={800} color="#A61B1B">Signal finder ›</AppText>
                      </Pressable>
                    ) : null}
                    <Pressable
                      accessibilityRole="button"
                      onPress={() =>
                        nav.navigate('F-03', {
                          assetId: it.assetId,
                          assetCode: it.code,
                          assetName: it.name,
                          homeLocationId: it.locationId,
                          homeLocationName: it.locationName,
                          mode: 'found',
                          recoveryMethod: it.epc ? 'signal_finder' : 'visual',
                        })
                      }
                      style={{ flex: 1, minHeight: 40, borderRadius: 10, backgroundColor: '#E7F6EC', alignItems: 'center', justifyContent: 'center' }}
                    >
                      <AppText size={13} weight={800} color="#166534">Mark found / note</AppText>
                    </Pressable>
                  </View>
                </Card>
              ))}
            </View>
          ))
        )}
      </ScrollView>

      <Modal visible={locModal} animationType="slide" onRequestClose={() => setLocModal(false)}>
        <View style={{ flex: 1, backgroundColor: c.bg, padding: 16, gap: 12 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <AppText head weight={800} size={18}>Filter by place</AppText>
            <Pressable onPress={() => setLocModal(false)} style={{ padding: 8 }}>
              <AppText weight={700} color={c.primary}>Close</AppText>
            </Pressable>
          </View>
          <TextInput
            value={locSearch}
            onChangeText={setLocSearch}
            placeholder="Search locations…"
            placeholderTextColor={c.muted}
            style={{
              minHeight: 46,
              borderRadius: 12,
              borderWidth: 1.5,
              borderColor: c.inputBorder,
              backgroundColor: c.card,
              paddingHorizontal: 14,
              color: c.text,
            }}
          />
          <ScrollView contentContainerStyle={{ gap: 8 }}>
            {filteredLocs.map((l) => (
              <RadioOption
                key={l.id}
                label={l.name}
                sub={l.path}
                selected={loc?.id === l.id}
                onPress={() => { setLoc(l); setLocModal(false); }}
              />
            ))}
          </ScrollView>
        </View>
      </Modal>
    </ScreenFrame>
  );
}
