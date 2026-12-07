import { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { submitFindNotFound, submitFindRecover, type RecoveryMethod } from '../../find/store';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { PinnedFooter } from '../../ui/PinnedFooter';
import { RadioOption } from '../../ui/RadioOption';
import { SectionLabel } from '../../ui/SectionLabel';

interface LocChoice {
  id: string;
  name: string;
  path: string;
}

const NOT_FOUND_CHIPS = ['Checked entire room', 'Room locked / no access', 'Custodian not available', 'Other'] as const;

/** F-03: Found result — confirm where & how a missing asset was found (with optional move/condition), or record a "Not found here" search note. */
export function F03FoundResult() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const params = (useRoute().params ?? {}) as {
    assetId: string;
    assetCode?: string;
    assetName?: string;
    homeLocationId?: string | null;
    homeLocationName?: string | null;
    locationId?: string | null;
    rssi?: number | null;
    mode?: 'found' | 'not_found';
    recoveryMethod?: RecoveryMethod;
  };

  const [mode, setMode] = useState<'found' | 'not_found'>(params.mode ?? 'found');
  const [atHome, setAtHome] = useState(true);
  const [otherLoc, setOtherLoc] = useState<LocChoice | null>(null);
  const [moveHere, setMoveHere] = useState(true);
  const [method, setMethod] = useState<RecoveryMethod>(params.recoveryMethod ?? 'signal_finder');
  const [condition, setCondition] = useState<'good' | 'damaged'>('good');
  const [note, setNote] = useState('');
  const [notFoundChip, setNotFoundChip] = useState<string>(NOT_FOUND_CHIPS[0]);
  const [locations, setLocations] = useState<LocChoice[]>([]);
  const [locModal, setLocModal] = useState(false);
  const [locSearch, setLocSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let off = false;
    void openDb()
      .then((db) => db.all<LocChoice>('SELECT id, name, path FROM locations WHERE path IS NOT NULL ORDER BY path LIMIT 500'))
      .then((rows) => { if (!off) setLocations(rows); })
      .catch(() => {});
    return () => { off = true; };
  }, []);

  const filteredLocs = useMemo(() => {
    const q = locSearch.trim().toLowerCase();
    if (!q) return locations;
    return locations.filter((l) => l.name.toLowerCase().includes(q) || l.path.toLowerCase().includes(q));
  }, [locations, locSearch]);

  const homeLabel = params.homeLocationName || 'Home location';
  const chosenLocId = atHome ? (params.homeLocationId ?? params.locationId ?? null) : (otherLoc?.id ?? null);

  const submit = async () => {
    if (!params.assetId || busy) return;
    if (mode === 'found' && !atHome && !otherLoc) {
      setError('Choose the location where you found this asset.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const db = await openDb();
      if (mode === 'found') {
        await submitFindRecover(db, {
          assetId: params.assetId,
          assetCode: params.assetCode ?? 'Asset',
          recoveryMethod: method,
          locationId: chosenLocId,
          moveToLocation: !atHome && moveHere && Boolean(otherLoc),
          condition,
          note: note.trim() || null,
          rssi: params.rssi ?? null,
        });
      } else {
        const finalNote = notFoundChip === 'Other' ? note.trim() || 'Not found here' : [notFoundChip, note.trim()].filter(Boolean).join(' — ');
        await submitFindNotFound(db, {
          assetId: params.assetId,
          assetCode: params.assetCode ?? 'Asset',
          locationId: chosenLocId,
          note: finalNote,
        });
      }
      nav.goBack();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScreenFrame
      routeId="F-03"
      frame="inner"
      title="Found result"
      sub={`${params.assetCode ?? 'Asset'}${params.assetName ? ` · ${params.assetName}` : ''}`}
    >
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }} keyboardShouldPersistTaps="handled">
        {/* Mode switcher */}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <RadioOption label="Found this asset" selected={mode === 'found'} onPress={() => setMode('found')} />
          </View>
          <View style={{ flex: 1 }}>
            <RadioOption label="Not found here" selected={mode === 'not_found'} onPress={() => setMode('not_found')} />
          </View>
        </View>

        {mode === 'found' ? (
          <>
            <Card style={{ gap: 4, backgroundColor: '#E7F6EC', borderColor: '#B7E4C7' }}>
              <AppText head weight={800} size={16} color="#166534">{params.assetName ?? params.assetCode}</AppText>
              <AppText size={13} color="#166534">
                {params.assetCode} · Home: {homeLabel}{typeof params.rssi === 'number' ? ` · ${params.rssi} dBm` : ''}
              </AppText>
            </Card>

            <View style={{ gap: 8 }}>
              <SectionLabel>WHERE WAS IT FOUND?</SectionLabel>
              <RadioOption label={`Home location (${homeLabel})`} selected={atHome} onPress={() => setAtHome(true)} />
              <RadioOption
                label={otherLoc ? `Different place · ${otherLoc.name}` : 'Different location…'}
                sub={otherLoc ? otherLoc.path : 'Pick another location in this branch'}
                selected={!atHome}
                onPress={() => { setAtHome(false); setLocSearch(''); setLocModal(true); }}
              />
              {!atHome && otherLoc ? (
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Chip label="Move asset to this place" tone="primary" selected={moveHere} onPress={() => setMoveHere(true)} />
                  <Chip label="Keep home place" tone="neutral" selected={!moveHere} onPress={() => setMoveHere(false)} />
                </View>
              ) : null}
            </View>

            <View style={{ gap: 8 }}>
              <SectionLabel>HOW WAS IT CONFIRMED?</SectionLabel>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <Chip label="Signal finder" tone="primary" selected={method === 'signal_finder'} onPress={() => setMethod('signal_finder')} />
                <Chip label="Barcode / QR" tone="primary" selected={method === 'barcode'} onPress={() => setMethod('barcode')} />
                <Chip label="Visual check" tone="primary" selected={method === 'visual'} onPress={() => setMethod('visual')} />
              </View>
            </View>

            <View style={{ gap: 8 }}>
              <SectionLabel>CONDITION</SectionLabel>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Chip label="Good" tone="primary" selected={condition === 'good'} onPress={() => setCondition('good')} />
                <Chip label="Damaged" tone="danger" selected={condition === 'damaged'} onPress={() => setCondition('damaged')} />
              </View>
            </View>

            <View style={{ gap: 6 }}>
              <SectionLabel>NOTE (OPTIONAL)</SectionLabel>
              <TextInput
                value={note}
                onChangeText={setNote}
                maxLength={300}
                placeholder="Where exactly was it found?"
                placeholderTextColor={c.muted}
                style={{
                  minHeight: 54,
                  borderRadius: 12,
                  borderWidth: 1.5,
                  borderColor: c.inputBorder,
                  backgroundColor: c.card,
                  paddingHorizontal: 12,
                  color: c.text,
                  fontSize: 14,
                }}
              />
            </View>
          </>
        ) : (
          <>
            <View style={{ gap: 8 }}>
              <SectionLabel>WHAT DID YOU CHECK?</SectionLabel>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {NOT_FOUND_CHIPS.map((ch) => (
                  <Chip key={ch} label={ch} tone="warning" selected={notFoundChip === ch} onPress={() => setNotFoundChip(ch)} />
                ))}
              </View>
            </View>
            <View style={{ gap: 6 }}>
              <SectionLabel>SEARCH NOTE</SectionLabel>
              <TextInput
                value={note}
                onChangeText={setNote}
                maxLength={300}
                placeholder="Add details for the team…"
                placeholderTextColor={c.muted}
                style={{
                  minHeight: 64,
                  borderRadius: 12,
                  borderWidth: 1.5,
                  borderColor: c.inputBorder,
                  backgroundColor: c.card,
                  paddingHorizontal: 12,
                  color: c.text,
                  fontSize: 14,
                }}
              />
            </View>
          </>
        )}

        {error ? <AppText accessibilityRole="alert" weight={700} color={c.dangerText}>{error}</AppText> : null}
      </ScrollView>

      <PinnedFooter>
        <Button
          label={busy ? 'Saving…' : mode === 'found' ? 'Confirm found' : 'Save search note'}
          color={mode === 'found' ? '#16A34A' : '#D97706'}
          busy={busy}
          onPress={() => void submit()}
        />
      </PinnedFooter>

      <Modal visible={locModal} animationType="slide" onRequestClose={() => setLocModal(false)}>
        <View style={{ flex: 1, backgroundColor: c.bg, padding: 16, gap: 12 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <AppText head weight={800} size={18}>Choose found location</AppText>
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
                selected={otherLoc?.id === l.id}
                onPress={() => { setOtherLoc(l); setLocModal(false); }}
              />
            ))}
          </ScrollView>
        </View>
      </Modal>
    </ScreenFrame>
  );
}
