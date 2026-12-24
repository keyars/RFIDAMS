import { useState } from 'react';
import { FlatList, Pressable, RefreshControl, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Icon } from '../../ui/Icon';
import { EmptyState } from '../../ui/EmptyState';
import { Button } from '../../ui/Button';
import { useTheme } from '../../theme/ThemeProvider';
import { int } from '../../dashboard/format';
import { useCached } from '../../dashboard/useCached';
import { useLocal } from '../../inventory/hooks';
import { InfoStrip } from './parts';

type Cat = { id: string; name: string; colour: string | null; total: number; tagged: number; subs: Array<{ id: string; name: string; total: number }> };

/** I-04: categories with how many assets each holds here and how many of those are tagged. */
export function I04Categories() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const [open, setOpen] = useState<string | null>(null);
  const [pulling, setPulling] = useState(false);
  const server = useCached<{ categories: Array<{ assets: number }> }>('inventory:categories', 'inventory/categories');
  const { data, error, loading, reload } = useLocal(async (db): Promise<Cat[]> => {
    const cats = await db.all<{ id: string; name: string | null; data: string }>('SELECT id, name, data FROM categories ORDER BY sort_order, name COLLATE NOCASE');
    const counts = await db.all<{ category_id: string | null; n: number; tagged: number }>(`SELECT category_id, count(*) AS n, sum(CASE WHEN tag_state IN ('tagged','verified') THEN 1 ELSE 0 END) AS tagged FROM assets GROUP BY category_id`);
    const subs = await db.all<{ id: string; category_id: string | null; name: string | null }>('SELECT id, category_id, name FROM sub_categories ORDER BY name COLLATE NOCASE');
    const subCounts = await db.all<{ sub_category_id: string | null; n: number }>('SELECT sub_category_id, count(*) AS n FROM assets WHERE sub_category_id IS NOT NULL GROUP BY sub_category_id');
    const cm = new Map(counts.map((r) => [r.category_id, r]));
    const sm = new Map(subCounts.map((r) => [r.sub_category_id, r.n]));
    return cats.map((k) => {
      let colour: string | null = null;
      try { colour = (JSON.parse(k.data) as { colour?: string }).colour ?? null; } catch { colour = null; }
      return { id: k.id, name: k.name?.trim() || 'Unnamed category', colour, total: Number(cm.get(k.id)?.n ?? 0), tagged: Number(cm.get(k.id)?.tagged ?? 0), subs: subs.filter((x) => x.category_id === k.id).map((x) => ({ id: x.id, name: x.name?.trim() || 'Unnamed', total: Number(sm.get(x.id) ?? 0) })) };
    });
  }, []);

  const localTotal = (data ?? []).reduce((a, k) => a + k.total, 0);
  const branchTotal = (server.data?.categories ?? []).reduce((a, k) => a + k.assets, 0);
  const go = (scope: object, title: string, subtitle?: string) => nav.navigate('I-05', { scope, title, subtitle });

  return (
    <ScreenFrame routeId="I-04" frame="inner" title="Categories" sub="On this handheld · tagged % shown">
      <FlatList
        data={data ?? []} keyExtractor={(k) => k.id} contentContainerStyle={{ padding: 16, gap: 10, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={pulling} tintColor={c.primary} onRefresh={async () => { setPulling(true); try { await Promise.all([server.refresh(), reload()]); } finally { setPulling(false); } }} />}
        ListHeaderComponent={branchTotal > localTotal ? <View style={{ marginBottom: 4 }}><InfoStrip><AppText size={13} color={c.primary}>Showing the {int(localTotal)} assets on this handheld. The branch has {int(branchTotal)} in total. Download more places in Locations.</AppText></InfoStrip></View> : null}
        ListEmptyComponent={error ? <View style={{ gap: 12 }}><EmptyState title="Could not read the categories" hint={error} /><Button label="Try again" onPress={() => void reload()} /></View> : <EmptyState title={loading ? 'Loading…' : 'No categories yet'} hint={loading ? undefined : 'Categories appear after the first download.'} />}
        renderItem={({ item: k }) => {
          const pct = k.total > 0 ? Math.round((k.tagged / k.total) * 100) : 0;
          const expanded = open === k.id;
          return (
            <View style={{ borderRadius: 16, backgroundColor: c.card, borderColor: expanded ? '#CA8A04' : c.cardBorder, borderWidth: expanded ? 2 : c.cardBorderWidth, overflow: 'hidden' }}>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded }} accessibilityLabel={`${k.name}, ${k.total} assets, ${pct}% tagged`} onPress={() => setOpen(expanded ? null : k.id)} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 }}>
                <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: c.primaryTint, alignItems: 'center', justifyContent: 'center' }}><Icon name="box" size={20} color={k.colour ?? c.primary} /></View>
                <View style={{ flex: 1, gap: 5 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><AppText head weight={800} size={17} numberOfLines={1} style={{ flex: 1 }}>{k.name}</AppText><AppText head weight={800} size={17}>{int(k.total)}</AppText></View>
                  <View style={{ height: 7, borderRadius: 4, backgroundColor: c.line }}><View style={{ width: `${Math.max(pct, k.total ? 2 : 0)}%`, height: 7, borderRadius: 4, backgroundColor: '#7C3AED' }} /></View>
                  <AppText size={13} color={c.muted}>{pct}% tagged · {k.subs.length} {k.subs.length === 1 ? 'sub-category' : 'sub-categories'}</AppText>
                </View>
                <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={16} color={c.faint} />
              </Pressable>
              {expanded ? (
                <View style={{ borderTopWidth: 1, borderTopColor: c.line }}>
                  <Pressable accessibilityRole="button" onPress={() => go({ kind: 'category', id: k.id }, k.name, `${int(k.total)} assets`)} style={{ paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: c.line }}><AppText size={15} weight={700} color={c.primary}>See all {int(k.total)} in {k.name}</AppText></Pressable>
                  {k.subs.length === 0 ? <View style={{ padding: 14 }}><AppText size={14} color={c.muted}>No sub-categories.</AppText></View> : null}
                  {k.subs.map((sub, i) => (
                    <Pressable key={sub.id} accessibilityRole="button" onPress={() => go({ kind: 'subCategory', id: sub.id }, sub.name, `${k.name} › ${sub.name} · ${int(sub.total)} assets`)} style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 14, paddingVertical: 14, borderBottomWidth: i === k.subs.length - 1 ? 0 : 1, borderBottomColor: c.line }}>
                      <AppText size={16} weight={700}>{sub.name}</AppText><AppText size={16} weight={700} color={c.muted}>{int(sub.total)} ›</AppText>
                    </Pressable>
                  ))}
                </View>
              ) : null}
            </View>
          );
        }}
      />
    </ScreenFrame>
  );
}
