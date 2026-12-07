import { useCallback, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, TextInput, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { body } from '../../theme/fonts';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icon';
import { SectionLabel } from '../../ui/SectionLabel';

type MaintRow = { id: string; code: string; name: string; locationPath: string | null; status: string };

export function MT01Maintenance() {
  const { c, scale } = useTheme();
  const nav = useNavigation<any>();
  const [rows, setRows] = useState<MaintRow[]>([]);
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const db = await openDb();
      const found = await db.all<{ id: string; asset_code: string | null; name: string | null; location_path: string | null; status: string | null }>(
        "SELECT id, asset_code, name, location_path, status FROM assets WHERE status IN ('maintenance', 'under_maintenance', 'damaged', 'repair') ORDER BY asset_code ASC LIMIT 100",
      );
      setRows(found.map((r) => ({ id: r.id, code: r.asset_code ?? 'Asset', name: r.name ?? 'Unnamed', locationPath: r.location_path, status: r.status ?? 'maintenance' })));
    } catch { /* ignore */ }
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((r) => !q || r.code.toLowerCase().includes(q) || r.name.toLowerCase().includes(q) || (r.locationPath ?? '').toLowerCase().includes(q));
  }, [rows, query]);

  return (
    <ScreenFrame routeId="MT-01" frame="inner" title="Maintenance" sub={`${rows.length} assets in service / repair`}>
      <ScrollView
        contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 32 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={c.primary} />}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Button label="Scan asset to report" onPress={() => nav.navigate('SC-05')} tall={false} />
          </View>
          <View style={{ flex: 1 }}>
            <Button label="Search inventory" kind="secondary" onPress={() => nav.navigate('I-06')} tall={false} />
          </View>
        </View>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1.5, borderColor: c.inputBorder, borderRadius: 12, paddingHorizontal: 12, minHeight: 46, backgroundColor: c.card }}>
          <Icon name="search" size={16} color={c.muted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Filter maintenance assets…"
            placeholderTextColor={c.faint}
            autoCorrect={false}
            style={{ flex: 1, color: c.text, fontFamily: body[600], fontSize: 14 * scale }}
          />
        </View>

        <SectionLabel>{`Assets in maintenance / repair (${visible.length})`}</SectionLabel>
        {visible.length === 0 ? (
          <Card>
            <EmptyState
              title="No assets currently in maintenance"
              hint="Scan an asset with Look up or open any asset in Inventory to report a maintenance issue."
            />
          </Card>
        ) : (
          visible.map((r) => (
            <Pressable key={r.id} onPress={() => nav.navigate('I-08', { id: r.id })} style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
              <Card style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: 12 }}>
                <View style={{ flex: 1, gap: 2 }}>
                  <AppText size={15} weight={700}>{r.code} · {r.name}</AppText>
                  <AppText size={12} color={c.muted} numberOfLines={1}>{r.locationPath ?? 'No location'}</AppText>
                </View>
                <Chip label={r.status.replace(/_/g, ' ')} tone="warning" />
              </Card>
            </Pressable>
          ))
        )}
      </ScrollView>
    </ScreenFrame>
  );
}
