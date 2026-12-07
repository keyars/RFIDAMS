import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import {
  bindUnknownTagToAsset,
  formatEpc,
  reportUnknownTag,
  resolveScannedTags,
} from '../../lookup/resolve';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useShell } from '../../state/shellStore';
import { useSync } from '../../sync/syncStore';
import { body } from '../../theme/fonts';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { BottomSheet } from '../../ui/BottomSheet';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icon';
import { SectionLabel } from '../../ui/SectionLabel';

type UntaggedAsset = { id: string; code: string; name: string; locationPath: string | null };

export function SC07UnknownTag() {
  const { c, scale } = useTheme();
  const nav = useNavigation<any>();
  const { epc = '', rssi = null } = (useRoute().params ?? {}) as { epc?: string; rssi?: number | null };
  const online = useShell((s) => s.online);
  const perms = useSync((s) => s.settings?.permissions ?? []);
  const canBind = perms.includes('tag.bind_handheld');

  const [note, setNote] = useState('');
  const [reporting, setReporting] = useState(false);
  const [reported, setReported] = useState<'sent' | 'queued' | null>(null);
  const [checking, setChecking] = useState(false);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [untagged, setUntagged] = useState<UntaggedAsset[]>([]);
  const [binding, setBinding] = useState(false);

  useEffect(() => {
    if (!pickerOpen) return;
    void openDb()
      .then((db) =>
        db.all<{ id: string; asset_code: string | null; name: string | null; location_path: string | null }>(
          "SELECT id, asset_code, name, location_path FROM assets WHERE (current_epc IS NULL OR current_epc = '') AND coalesce(tag_state, 'not_tagged') != 'tagged' ORDER BY asset_code ASC LIMIT 200",
        ),
      )
      .then((rows) =>
        setUntagged(rows.map((r) => ({ id: r.id, code: r.asset_code ?? 'Asset', name: r.name ?? 'Unnamed', locationPath: r.location_path }))),
      )
      .catch(() => {});
  }, [pickerOpen]);

  const filteredAssets = useMemo(() => {
    const q = query.trim().toLowerCase();
    return untagged
      .filter((a) => !q || a.code.toLowerCase().includes(q) || a.name.toLowerCase().includes(q) || (a.locationPath ?? '').toLowerCase().includes(q))
      .slice(0, 40);
  }, [untagged, query]);

  const onRecheckServer = useCallback(async () => {
    if (!online) { Alert.alert('You are offline', 'Connect to check this tag on the server.'); return; }
    setChecking(true);
    try {
      const db = await openDb();
      const res = await resolveScannedTags(db, [{ epc, rssi, count: 1, at: Date.now() }], { allowServerFallback: true });
      const first = res[0];
      if (first && first.kind === 'asset') {
        nav.replace('I-08', { id: first.assetId });
      } else if (first && first.kind === 'remote_asset') {
        nav.replace('I-08', { id: first.assetId, remote: true });
      } else if (first && first.kind === 'location') {
        nav.replace('I-03', { id: first.locationId });
      } else {
        Alert.alert('Still not found', 'This EPC is not linked to any asset on the server.');
      }
    } finally {
      setChecking(false);
    }
  }, [online, epc, rssi, nav]);

  const onReport = useCallback(async () => {
    if (reporting || !epc) return;
    setReporting(true);
    try {
      const db = await openDb();
      const res = await reportUnknownTag(db, { epc, note });
      setReported(res.queued ? 'queued' : 'sent');
    } catch (e) {
      Alert.alert('Could not report tag', e instanceof Error ? e.message : 'Try again.');
    } finally {
      setReporting(false);
    }
  }, [reporting, epc, note]);

  const onAssignToAsset = useCallback((asset: UntaggedAsset) => {
    Alert.alert(
      'Assign tag to asset?',
      `Link tag ${formatEpc(epc)} to ${asset.code} (${asset.name})?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Assign',
          onPress: () => {
            setPickerOpen(false);
            setBinding(true);
            void (async () => {
              try {
                const db = await openDb();
                await bindUnknownTagToAsset(db, { epc, assetId: asset.id });
                Alert.alert('Tag assigned', `Linked to ${asset.code}.`, [
                  { text: 'Open asset', onPress: () => nav.replace('I-08', { id: asset.id }) },
                ]);
              } catch (e) {
                Alert.alert('Could not assign tag', e instanceof Error ? e.message : 'Try again.');
              } finally {
                setBinding(false);
              }
            })();
          },
        },
      ],
    );
  }, [epc, nav]);

  return (
    <ScreenFrame routeId="SC-07" frame="inner" title="Unknown tag" sub="Not linked to any asset">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
        {/* EPC Hero Card */}
        <Card style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: c.warningTint, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="warn" size={20} color={c.warningText} />
              </View>
              <AppText size={16} weight={800} head>Unrecognized EPC</AppText>
            </View>
            {rssi !== null ? <Chip label={`${Math.round(rssi)} dBm`} tone="neutral" /> : null}
          </View>

          <View style={{ backgroundColor: c.bg, borderRadius: 10, padding: 12 }}>
            <AppText size={15} weight={700} selectable>{formatEpc(epc)}</AppText>
          </View>

          <Button
            label={checking ? 'Checking server…' : 'Re-check on server'}
            kind="secondary"
            onPress={() => { void onRecheckServer(); }}
            busy={checking}
            disabled={!online || checking}
            tall={false}
          />
        </Card>

        {/* Action 1: Report to office */}
        <View style={{ gap: 8 }}>
          <SectionLabel>Report to office</SectionLabel>
          <Card style={{ gap: 10 }}>
            {reported ? (
              <View style={{ backgroundColor: c.successTint, borderRadius: 10, padding: 12, gap: 4 }}>
                <AppText size={15} weight={800} color={c.successText}>
                  {reported === 'sent' ? 'Reported to office' : 'Saved offline — will upload on sync'}
                </AppText>
                <AppText size={13} color={c.successText}>
                  This tag is now on the unknown-tags list for review.
                </AppText>
              </View>
            ) : (
              <>
                <TextInput
                  value={note}
                  onChangeText={setNote}
                  placeholder="Optional note (e.g., where you found it, what item it's on)…"
                  placeholderTextColor={c.faint}
                  multiline
                  style={{
                    minHeight: 72,
                    borderRadius: 12,
                    borderWidth: 1.5,
                    borderColor: c.inputBorder,
                    backgroundColor: c.bg,
                    padding: 12,
                    color: c.text,
                    fontFamily: body[500],
                    fontSize: 14 * scale,
                    textAlignVertical: 'top',
                  }}
                />
                <Button
                  label={reporting ? 'Reporting…' : 'Report unknown tag'}
                  onPress={() => { void onReport(); }}
                  busy={reporting}
                  disabled={reporting}
                />
              </>
            )}
          </Card>
        </View>

        {/* Action 2: Assign to untagged asset */}
        {canBind ? (
          <View style={{ gap: 8 }}>
            <SectionLabel>Or assign now</SectionLabel>
            <Card style={{ gap: 8 }}>
              <AppText size={13} color={c.muted}>
                Link this tag directly to an untagged asset in your working branch.
              </AppText>
              <Button
                label={binding ? 'Assigning…' : 'Assign to an asset'}
                kind="tealSoft"
                onPress={() => { setQuery(''); setPickerOpen(true); }}
                busy={binding}
                disabled={!online || binding}
                tall={false}
              />
            </Card>
          </View>
        ) : null}

        <Button label="Scan another tag" kind="secondary" onPress={() => nav.navigate('SC-05')} tall={false} />
      </ScrollView>

      {/* Untagged asset picker */}
      <BottomSheet visible={pickerOpen} onClose={() => setPickerOpen(false)} label="Choose an untagged asset">
        <AppText size={18} weight={800} head>Assign to an asset</AppText>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 2, borderColor: c.primary, borderRadius: 12, paddingHorizontal: 12, minHeight: 48, backgroundColor: c.bg }}>
          <Icon name="search" size={18} color={c.muted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search asset code or name…"
            placeholderTextColor={c.faint}
            autoCorrect={false}
            style={{ flex: 1, color: c.text, fontFamily: body[600], fontSize: 15 * scale }}
          />
        </View>
        <ScrollView style={{ maxHeight: 320 }} contentContainerStyle={{ gap: 6, paddingBottom: 12 }}>
          {filteredAssets.length === 0 ? (
            <EmptyState title="No untagged assets found" hint="Try another search or sync your branch first." />
          ) : (
            filteredAssets.map((a) => (
              <Pressable
                key={a.id}
                onPress={() => onAssignToAsset(a)}
                style={({ pressed }) => ({
                  padding: 12,
                  borderRadius: 12,
                  backgroundColor: c.bg,
                  gap: 2,
                  opacity: pressed ? 0.65 : 1,
                })}
              >
                <AppText size={15} weight={700}>{a.code} · {a.name}</AppText>
                {a.locationPath ? <AppText size={12} color={c.muted}>{a.locationPath}</AppText> : null}
              </Pressable>
            ))
          )}
        </ScrollView>
      </BottomSheet>
    </ScreenFrame>
  );
}
