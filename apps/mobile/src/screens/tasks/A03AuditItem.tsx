import { useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { Icon } from '../../ui/Icon';
import { PinnedFooter } from '../../ui/PinnedFooter';
import { useTheme } from '../../theme/ThemeProvider';
import { openDb } from '../../data/db/open';
import { useSync } from '../../sync/syncStore';
import { reader, requireScanner } from '../../reader';
import { useAudit } from '../../scan/useAudit';
import { sqlLookup } from '../../scan/lookup';
import { codeMatches, markAuditChanged } from '../../scan/codes';
import { shortEpc } from '../../scan/items';
import type { ItemRow, ResultKind } from '../../scan/types';
import { dateInZone, formatDate, timeInZone } from '../../dashboard/dates';
import { useLocal } from '../../inventory/hooks';
import { trailFn } from '../../tasks/load';
import { Caps, FactTable, Pill } from './parts';

const KINDS: ResultKind[] = ['missing', 'found', 'found_from_lost', 'misplaced', 'unknown'];
const CHIP: Record<ResultKind, [string, 'danger' | 'success' | 'warning' | 'primary']> = {
  missing: ['Missing in this audit', 'danger'], found: ['Found', 'success'], found_from_lost: ['Found · was lost', 'success'], misplaced: ['Misplaced', 'warning'], unknown: ['Unknown tag', 'primary'],
};
const DECIDED: Record<string, string> = { confirmed_missing: 'Confirmed missing', reported: 'Reported', ignored: 'Ignored', linked_existing_asset: 'Linked to an asset', created_new_asset: 'New asset', marked_found: 'Recovered', marked_misplaced: 'Misplaced', department_changed: 'Moved here', flagged_to_return: 'To be sent back' };

/** A-03: one asset of an audit. Mark it found by its label when the tag does not answer, look for it, or add a note. */
export function A03AuditItem() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const { sessionId, key } = (useRoute().params ?? {}) as { sessionId?: string; key?: string };
  const s = useSync((x) => x.settings);
  const tz = s?.company.timeZone ?? 'UTC';
  const fmt = s?.company.dateFormat ?? 'DD MMM YYYY';
  const { session, version, bump, error, loading } = useAudit(sessionId);
  const [note, setNote] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const saving = useRef(false);

  const item: ItemRow | null = useMemo(() => {
    if (!session || !key) return null;
    for (const k of KINDS) { const hit = session.list(k).find((r) => r.key === key); if (hit) return hit; }
    return null;
  }, [session, key, version]);
  const decision = session && key ? session.decisionOf(key) : null;
  const viaCode = session && item?.epc ? session.reads().find((r) => r.epc === item.epc)?.barcode ?? null : null;

  const info = useLocal(async (db) => {
    const id = item?.assetId;
    if (!id) return null;
    const a = (await db.all<{ asset_code: string | null; name: string | null; location_id: string | null; location_path: string | null; last_seen_at: string | null; last_seen_location_id: string | null; custodian_employee_id: string | null; current_epc: string | null; barcode_value: string | null }>(
      'SELECT asset_code, name, location_id, location_path, last_seen_at, last_seen_location_id, custodian_employee_id, current_epc, barcode_value FROM assets WHERE id = ?', [id]))[0];
    if (!a) return null;
    const trail = await trailFn(db);
    const seenAt = a.last_seen_location_id ? (await db.all<{ name: string | null }>('SELECT name FROM locations WHERE id = ?', [a.last_seen_location_id]))[0]?.name ?? null : null;
    const person = a.custodian_employee_id ? (await db.all<{ full_name: string | null }>('SELECT full_name FROM employees WHERE id = ?', [a.custodian_employee_id]))[0]?.full_name ?? null : null;
    return { ...a, home: trail(a.location_path).slice(-3).join(' · '), seenAt, person };
  }, [item?.assetId]);

  const closed = !session || !['scanning', 'paused', 'on_hold'].includes(session.status);
  const a = info.data;
  const shownNote = note ?? decision?.note ?? '';

  if (!session || !item) {
    return (
      <ScreenFrame routeId="A-03" frame="inner" title="Audit item">
        <View style={{ padding: 16, gap: 12 }}>
          {loading ? <ActivityIndicator /> : <EmptyState title="This item is no longer in the audit" hint={error ?? 'It may have been found or the audit was sent.'} />}
          {!loading ? <Button label="Back to audit" kind="secondary" onPress={() => nav.goBack()} /> : null}
        </View>
      </ScreenFrame>
    );
  }

  const day = (iso: string | null) => (iso ? formatDate(dateInZone(iso, tz), fmt, false) : null);
  const inAudit = item.kind === 'missing'
    ? (decision ? DECIDED[decision.action] ?? 'Decided' : 'Not read yet')
    : viaCode ? `Marked found by code · ${timeInZone(item.at, tz)}` : `Read ${item.reads} ${item.reads === 1 ? 'time' : 'times'}, first ${timeInZone(item.at, tz)}`;
  const epc = a?.current_epc ?? item.epc;
  const tagText = [epc ? 'RFID' : null, a?.barcode_value ? 'QR' : null].filter(Boolean).join(' + ') || 'No tag';

  const markByCode = async () => {
    if (closed || scanning) return;
    if (!requireScanner()) return;
    if (!epc) { Alert.alert('This asset has no RFID tag', 'An untagged asset cannot be counted in an audit yet. Tag it first (Tag assign), or confirm it as missing with a note.'); return; }
    if (!reader.scanBarcode) { Alert.alert('Barcode reading is not available', 'This scanner cannot read barcodes or QR codes.'); return; }
    setScanning(true); setMsg(null);
    try {
      const code = await reader.scanBarcode(8000);
      if (!code) { setMsg({ text: 'No code was read. Aim at the label and pull the trigger again.', ok: false }); return; }
      if (!a || !codeMatches(code, a)) {
        const db = await openDb();
        const other = (await db.all<{ asset_code: string | null; name: string | null }>('SELECT asset_code, name FROM assets WHERE upper(barcode_value) = upper(?) OR upper(asset_code) = upper(?) LIMIT 1', [code.trim(), code.trim()]))[0];
        setMsg({ text: other ? `That is another asset: ${[other.asset_code, other.name].filter(Boolean).join(' · ')}.` : `That code (${code}) is not this asset's label.`, ok: false });
        return;
      }
      const r = await session.markFoundByCode(item.assetId!, code, await sqlLookup(await openDb()));
      if (r === 'ok' || r === 'already') { markAuditChanged(session.id); bump(); setMsg({ text: 'Marked found by its label.', ok: true }); }
      else setMsg({ text: r === 'closed' ? 'This audit is already sent.' : r === 'not-expected' ? 'This asset is not expected in this place.' : 'This asset has no RFID tag.', ok: false });
    } catch (e) { setMsg({ text: e instanceof Error ? e.message : 'Could not read the code.', ok: false }); } finally { setScanning(false); }
  };

  const save = async () => {
    if (saving.current) return;
    const text = shownNote.trim();
    const changedNote = text !== (decision?.note ?? '');
    if (closed || !changedNote) { nav.goBack(); return; }
    saving.current = true;
    try {
      if (decision) {
        // Keep the decision, change only its note
        await session.decide(item.key, decision.action, { linkedAssetId: decision.linkedAssetId, locationId: decision.locationId, newAsset: decision.newAsset, note: text || null });
      } else if (item.kind === 'missing') {
        await session.decide(item.key, 'confirmed_missing', { note: text });
      }
      markAuditChanged(session.id);
      nav.goBack();
    } catch (e) { Alert.alert('Could not save', e instanceof Error ? e.message : 'Try again.'); } finally { saving.current = false; }
  };

  // A note travels with a decision: missing items get one on save; found items have none to carry it.
  const canNote = !closed && (item.kind !== 'found' || !!decision);
  const saveLabel = closed ? 'Back to audit' : item.kind === 'missing' && !decision && shownNote.trim() ? 'Confirm missing and go back' : 'Save and back to audit';

  return (
    <ScreenFrame routeId="A-03" frame="inner" title="Audit item" sub={`Audit · ${session.locationName}`}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: 'row', gap: 14, padding: 14, borderRadius: 16, backgroundColor: c.card, borderWidth: c.cardBorderWidth, borderColor: c.cardBorder }}>
          <View style={{ width: 72, height: 72, borderRadius: 14, backgroundColor: '#E3F1FA', alignItems: 'center', justifyContent: 'center' }}><Icon name="box" size={32} color="#0284C7" /></View>
          <View style={{ flex: 1, gap: 4, justifyContent: 'center' }}>
            {a?.asset_code ? <AppText size={13} weight={800} color={c.primary}>{a.asset_code}</AppText> : null}
            <AppText head weight={800} size={18} numberOfLines={2}>{a?.name ?? 'Asset no longer on this handheld'}</AppText>
            <Pill label={item.kind === 'missing' && decision ? DECIDED[decision.action] ?? CHIP.missing[0] : CHIP[item.kind][0]} tone={CHIP[item.kind][1]} />
          </View>
        </View>

        <FactTable rows={[
          ['In this audit', inAudit],
          ['Belongs to', a?.home || '—'],
          ['Last seen', a?.last_seen_at ? [day(a.last_seen_at), a.seenAt].filter(Boolean).join(' · ') : 'Never'],
          ['Custodian', a?.person ?? 'Pool (no custodian)'],
          ['Tag', `${tagText}${epc ? ` · EPC …${(shortEpc(epc) ?? '').slice(-4)}` : ''}`],
        ]} />

        {item.kind === 'missing' && !decision && !closed ? (
          <>
            <Caps>The RFID tag did not answer</Caps>
            <Pressable accessibilityRole="button" accessibilityLabel="Mark found by barcode or QR" disabled={scanning} onPress={() => void markByCode()}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 16, borderWidth: 2, borderStyle: 'dashed', borderColor: '#16A34A', backgroundColor: '#F1FAF4' }}>
              <View style={{ width: 44, height: 44, borderRadius: 12, backgroundColor: '#FACC15', alignItems: 'center', justifyContent: 'center' }}>{scanning ? <ActivityIndicator color="#0B1B3F" /> : <Icon name="barcode" size={22} color="#0B1B3F" />}</View>
              <View style={{ flex: 1 }}>
                <AppText head weight={800} size={16}>Mark found by barcode or QR</AppText>
                <AppText size={13} color={c.textSecondary}>{scanning ? 'Reading… aim at the label' : 'Aim at the label and pull the trigger'}</AppText>
              </View>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => { if (!epc) { Alert.alert('No tag to look for', 'This asset has no RFID tag.'); return; } if (requireScanner()) nav.navigate('SC-08', { assetId: item.assetId, sessionId: session.id }); }}
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 52, borderRadius: 16, borderWidth: 2, borderColor: c.inputBorder, backgroundColor: c.card }}>
              <Icon name="pin" size={18} color={c.dangerText} />
              <AppText size={15} weight={800} color={c.dangerText}>Look for it with the signal finder</AppText>
            </Pressable>
          </>
        ) : null}
        {msg ? <View style={{ padding: 12, borderRadius: 12, backgroundColor: msg.ok ? c.successTint : c.warningTint }}><AppText size={14} weight={700} color={msg.ok ? c.successText : c.warningText}>{msg.text}</AppText></View> : null}

        {canNote ? (
          <>
            <Caps>Note</Caps>
            <TextInput
              value={shownNote} onChangeText={(t) => setNote(t.slice(0, 500))} placeholder="Add a note (optional)…" placeholderTextColor={c.faint} multiline maxLength={500}
              accessibilityLabel="Note"
              style={{ minHeight: 96, padding: 12, borderRadius: 14, borderWidth: 2, borderColor: c.inputBorder, backgroundColor: c.card, color: c.text, fontSize: 15, textAlignVertical: 'top' }}
            />
            <AppText size={12} color={c.muted}>{shownNote.length}/500 · {item.kind === 'missing' && !decision ? 'Saving a note confirms the asset as missing, for the reviewer.' : 'Saved with the decision and sent with the report.'}</AppText>
          </>
        ) : null}
        {closed ? <AppText size={13} color={c.muted} style={{ textAlign: 'center' }}>This audit is finished. Nothing can be changed here.</AppText> : null}
      </ScrollView>
      <PinnedFooter><Button label={saveLabel} color="#0B1B3F" onPress={() => void save()} /></PinnedFooter>
    </ScreenFrame>
  );
}
