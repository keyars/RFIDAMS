import { useState } from 'react';
import { Alert, Image, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icon';
import { PinnedFooter } from '../../ui/PinnedFooter';
import { useTheme } from '../../theme/ThemeProvider';
import { openDb } from '../../data/db/open';
import { enqueue, syncItemNow } from '../../outbox/outbox';
import { readAsset } from '../../inventory/asset';
import { useLocal } from '../../inventory/hooks';
import { useSync } from '../../sync/syncStore';
import { InfoStrip } from './parts';

type Photo = { uri: string; base64: string };

/** I-09: say what is wrong with an asset. Saved on this handheld first and sent when there is a connection. */
export function I09ReportIssue() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { id } = (useRoute().params ?? {}) as { id?: string };
  const s = useSync((x) => x.settings);
  const types = s?.issueTypes ?? [];
  const maxPhotos = s?.maxIssuePhotos ?? 3;
  const maxNote = s?.maxIssueNote ?? 1000;
  const asset = useLocal((db) => (id ? readAsset(db, id) : Promise.resolve(null)), [id]);
  const [type, setType] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const a = asset.data;
  const needNote = type === 'other';
  const ready = !!type && (!needNote || note.trim().length > 0) && !saving && !!a;

  const addPhoto = async (from: 'camera' | 'library') => {
    if (photos.length >= maxPhotos || busy) return;
    setBusy(true);
    try {
      const perm = from === 'camera' ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) { Alert.alert(from === 'camera' ? 'Camera is off' : 'Photos are off', 'Allow it in the phone’s Settings to attach a photo. You can still send the report without one.'); return; }
      const res = from === 'camera' ? await ImagePicker.launchCameraAsync({ quality: 1, mediaTypes: ['images'] }) : await ImagePicker.launchImageLibraryAsync({ quality: 1, mediaTypes: ['images'] });
      const picked = res.canceled ? null : res.assets[0];
      if (!picked) return;
      // A phone photo can be 12 MB: shrink it before it is saved, so the queue and the upload stay small.
      const small = await ImageManipulator.manipulateAsync(picked.uri, [{ resize: picked.width >= picked.height ? { width: 1600 } : { height: 1600 } }], { compress: 0.7, format: ImageManipulator.SaveFormat.JPEG, base64: true });
      if (!small.base64) throw new Error('The photo could not be read.');
      setPhotos((p) => (p.length >= maxPhotos ? p : [...p, { uri: small.uri, base64: small.base64! }]));
    } catch (e) { Alert.alert('Could not add the photo', e instanceof Error ? e.message : 'Try again.'); } finally { setBusy(false); }
  };
  const choose = () => {
    Alert.alert('Add a photo', undefined, [{ text: 'Take a photo', onPress: () => void addPhoto('camera') }, { text: 'Choose from library', onPress: () => void addPhoto('library') }, { text: 'Cancel', style: 'cancel' }]);
  };

  const submit = async () => {
    if (!ready || !a || !type) return;
    setSaving(true); setError(null);
    try {
      const db = await openDb();
      const outboxId = await enqueue(db, { kind: 'issue_report', entityId: a.id, payload: { assetId: a.id, assetCode: a.asset_code, type, note: note.trim() || null, photos: photos.map((p, i) => ({ name: `issue-${i + 1}.jpg`, base64: p.base64 })) } });
      const res = await syncItemNow(db, outboxId);
      if (res.failed) {
        setError(res.error ?? 'Could not submit the report to the server.');
        setSaving(false);
        return;
      }
      Alert.alert(
        res.synced ? 'Report submitted' : 'Saved offline',
        res.synced ? 'Your issue report has been saved and synced to the cloud.' : 'No internet connection right now. Saved locally and will sync automatically when reconnected.',
      );
      nav.goBack();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the report. Try again.'); setSaving(false); }
  };
  const leave = () => {
    if (!note.trim() && photos.length === 0 && !type) { nav.goBack(); return; }
    Alert.alert('Discard this report?', 'What you wrote will be lost.', [{ text: 'Keep writing', style: 'cancel' }, { text: 'Discard', style: 'destructive', onPress: () => nav.goBack() }]);
  };
  void leave;

  if (!id || (asset.data === null && !asset.loading)) return <ScreenFrame routeId="I-09" frame="inner" title="Report an issue"><EmptyState title="This asset is not on this handheld" hint="Open the asset from a downloaded location to report it." /></ScreenFrame>;

  return (
    <ScreenFrame routeId="I-09" frame="inner" title="Report an issue" sub={a ? `${a.asset_code} · ${a.name}` : undefined}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }} keyboardShouldPersistTaps="handled">
        <AppText size={13} weight={800} color={c.muted}>WHAT IS WRONG?</AppText>
        {types.length === 0 ? <EmptyState title="Issue types are loading" hint="They arrive with the next sync. Pull down on the Dashboard to sync now." /> : (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {types.map((t) => {
              const on = type === t.code;
              return (
                <Pressable key={t.code} accessibilityRole="radio" accessibilityState={{ selected: on }} onPress={() => setType(t.code)} style={{ width: '48%', minHeight: 64, borderRadius: 16, borderWidth: 2, borderColor: on ? '#DC2626' : c.inputBorder, backgroundColor: on ? '#FDEEEE' : c.card, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 }}>
                  <AppText size={17} weight={800} color={on ? '#A61B1B' : c.text} style={{ textAlign: 'center' }}>{t.label}</AppText>
                </Pressable>
              );
            })}
          </View>
        )}

        <AppText size={13} weight={800} color={c.muted}>PHOTOS · {photos.length} of {maxPhotos}</AppText>
        <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
          {photos.map((p, i) => (
            <View key={p.uri} style={{ width: 84, height: 84 }}>
              <Image source={{ uri: p.uri }} style={{ width: 84, height: 84, borderRadius: 14 }} accessibilityLabel={`Photo ${i + 1}`} />
              <Pressable accessibilityRole="button" accessibilityLabel={`Remove photo ${i + 1}`} onPress={() => setPhotos((x) => x.filter((_, j) => j !== i))} style={{ position: 'absolute', top: -8, right: -8, width: 30, height: 30, borderRadius: 15, backgroundColor: '#0B1B3F', alignItems: 'center', justifyContent: 'center' }}><Icon name="close" size={14} color="#FFFFFF" /></Pressable>
            </View>
          ))}
          {photos.length < maxPhotos ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Add a photo" disabled={busy} onPress={choose} style={{ width: 84, height: 84, borderRadius: 14, borderWidth: 2, borderStyle: 'dashed', borderColor: c.inputBorder, alignItems: 'center', justifyContent: 'center', gap: 2 }}>
              <Icon name={busy ? 'sync' : 'plus'} size={20} color={c.muted} /><AppText size={13} weight={700} color={c.muted}>{busy ? 'Working…' : 'Photo'}</AppText>
            </Pressable>
          ) : null}
        </View>

        <AppText size={13} weight={800} color={c.muted}>NOTE{needNote ? ' (REQUIRED)' : ''}</AppText>
        <TextInput
          value={note} onChangeText={(t) => setNote(t.slice(0, maxNote))} multiline textAlignVertical="top" accessibilityLabel="Note" placeholder="Describe what you see" placeholderTextColor={c.faint}
          style={{ minHeight: 120, padding: 14, borderRadius: 14, borderWidth: 2, borderColor: needNote && !note.trim() ? '#DC2626' : c.inputBorder, backgroundColor: c.card, fontSize: 16, color: c.text }}
        />
        <AppText size={12} color={c.muted} style={{ textAlign: 'right' }}>{note.length} / {maxNote}</AppText>
        <InfoStrip><AppText size={13} color={c.primary}>Saves immediately to the cloud when online. If offline, saves locally and syncs automatically once reconnected.</AppText></InfoStrip>
        {error ? <AppText size={14} weight={700} color={c.dangerText}>{error}</AppText> : null}
      </ScrollView>
      <PinnedFooter><Button label="Submit report" kind="danger" disabled={!ready} busy={saving} onPress={() => void submit()} /></PinnedFooter>
    </ScreenFrame>
  );
}
