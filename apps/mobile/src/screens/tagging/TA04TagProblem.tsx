import { useMemo, useState } from 'react';
import { ScrollView, TextInput, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { SKIP_REASONS, type ProblemKind } from '../../tagging/run';
import { useTagRun, type ActiveProblem } from '../../tagging/useTagRun';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { PinnedFooter } from '../../ui/PinnedFooter';
import { RadioOption } from '../../ui/RadioOption';
import { SectionLabel } from '../../ui/SectionLabel';

const KINDS: Array<{ key: ProblemKind; label: string; title: string; summary: string }> = [
  { key: 'already_used', label: 'Already used', title: 'This tag is already on another asset', summary: 'One RFID tag can only belong to one asset at a time.' },
  { key: 'wrong_type', label: 'Wrong tag type', title: 'Tag type does not match category', summary: 'This EPC is outside the prefixes configured for this asset category.' },
  { key: 'weak_read', label: 'Weak read', title: 'Signal was too weak', summary: 'Hold the reader closer to the tag or try another tag.' },
  { key: 'other_label', label: 'Label for another asset', title: 'This label was printed for a different asset', summary: 'Switch to that asset or read the right label for this one.' },
];

type Choice = 'read_again' | 'move' | 'use_anyway' | 'tag_other' | 'skip';

/** TA-04: resolve a tag problem live or from the Problems tab. */
export function TA04TagProblem() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const params = (useRoute().params ?? {}) as {
    runId: string;
    assetId: string;
    assetCode?: string;
    assetName?: string;
    problem?: ActiveProblem;
  };
  const { run, processReads, skipAsset, recordProblem, moveTagToAsset, selectCurrent } = useTagRun(params.runId ?? null);
  const p = params.problem;

  const [kind, setKind] = useState<ProblemKind>(p?.problem ?? 'already_used');
  const [choice, setChoice] = useState<Choice>('read_again');
  const [skipReason, setSkipReason] = useState<string>(SKIP_REASONS[0]);
  const [skipNote, setSkipNote] = useState('');
  const [busy, setBusy] = useState(false);

  const info = useMemo(() => KINDS.find((k) => k.key === kind) ?? KINDS[0]!, [kind]);
  const assetLabel = `${params.assetCode ?? 'Asset'} · ${params.assetName ?? ''}`.trim();

  const choices: Array<{ key: Choice; label: string; sub: string; cta: string }> = useMemo(() => {
    if (kind === 'already_used') {
      const list: Array<{ key: Choice; label: string; sub: string; cta: string }> = [
        { key: 'read_again', label: 'Use a new tag', sub: 'Go back and read a different tag', cta: 'Read another tag' },
      ];
      if (p?.holder) {
        list.push({
          key: 'move',
          label: `Move this tag to ${params.assetCode ?? 'this asset'}`,
          sub: `Takes it off ${p.holder.code}; that asset becomes "needs a tag"`,
          cta: 'Move tag',
        });
      }
      list.push({ key: 'skip', label: 'Skip this asset', sub: 'Record why and come back later', cta: 'Skip asset' });
      return list;
    }
    if (kind === 'wrong_type') {
      return [
        { key: 'read_again', label: `Read a ${p?.neededTagType ?? 'matching'} tag`, sub: 'Recommended', cta: 'Read another tag' },
        { key: 'use_anyway', label: 'Use it anyway', sub: 'Binds this tag and notes the mismatch', cta: 'Use tag anyway' },
        { key: 'skip', label: 'Skip this asset', sub: 'Record why and come back later', cta: 'Skip asset' },
      ];
    }
    if (kind === 'weak_read') {
      return [
        { key: 'read_again', label: 'Read again', sub: 'Hold the tag closer (recommended)', cta: 'Read again' },
        { key: 'use_anyway', label: 'Use it anyway', sub: 'Accept this read as-is', cta: 'Use it anyway' },
        { key: 'skip', label: 'Skip this asset', sub: 'Record why and come back later', cta: 'Skip asset' },
      ];
    }
    const list: Array<{ key: Choice; label: string; sub: string; cta: string }> = [];
    if (p?.otherAsset) {
      list.push({
        key: 'tag_other',
        label: `Tag ${p.otherAsset.code} instead`,
        sub: p.otherAsset.name,
        cta: `Tag ${p.otherAsset.code}`,
      });
    }
    list.push(
      { key: 'read_again', label: 'Read another tag', sub: 'Keep this asset and read its own label', cta: 'Read another tag' },
      { key: 'skip', label: 'Skip this asset', sub: 'Record why and come back later', cta: 'Skip asset' },
    );
    return list;
  }, [kind, p, params.assetCode]);

  const activeChoice = choices.find((x) => x.key === choice) ?? choices[0]!;

  const submit = async () => {
    if (!run || busy) return;
    setBusy(true);
    try {
      if (activeChoice.key === 'read_again') {
        nav.goBack();
        return;
      }
      if (activeChoice.key === 'tag_other' && p?.otherAsset) {
        selectCurrent(p.otherAsset.assetId);
        nav.goBack();
        return;
      }
      if (activeChoice.key === 'move' && p?.holder) {
        await moveTagToAsset(p.epc, p.holder.assetId, params.assetId);
        nav.goBack();
        return;
      }
      if (activeChoice.key === 'use_anyway' && p) {
        await processReads([{ epc: p.epc, rssi: p.rssi }], { allowWeak: true, allowWrongType: true, fromPreview: true });
        nav.goBack();
        return;
      }
      if (activeChoice.key === 'skip') {
        await skipAsset(params.assetId, skipReason, skipNote.trim() || null);
        nav.goBack();
        return;
      }
      await recordProblem(params.assetId, kind, info.title, skipNote.trim() || null, p?.epc ?? null);
      nav.goBack();
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScreenFrame routeId="TA-04" frame="inner" title="Tag problem" sub={assetLabel}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {KINDS.map((k) => (
            <Chip
              key={k.key}
              label={k.label}
              tone={k.key === kind ? 'danger' : 'neutral'}
              selected={k.key === kind}
              onPress={() => { setKind(k.key); setChoice('read_again'); }}
            />
          ))}
        </View>

        <View style={{ padding: 14, borderRadius: 14, backgroundColor: c.dangerTint, borderWidth: 1.5, borderColor: '#FCA5A5', gap: 4 }}>
          <AppText head weight={800} size={16} color={c.dangerText}>{info.title}</AppText>
          <AppText size={13} color={c.dangerText}>{info.summary}</AppText>
        </View>

        <Card style={{ gap: 8 }}>
          {p?.epc ? (
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
              <AppText size={13} color={c.muted}>Tag read</AppText>
              <AppText size={13} weight={700} numberOfLines={1}>{p.epc}</AppText>
            </View>
          ) : null}
          {kind === 'already_used' && p?.holder ? (
            <>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                <AppText size={13} color={c.muted}>Belongs to</AppText>
                <AppText size={13} weight={700} color={c.dangerText} numberOfLines={2}>
                  {p.holder.code} · {p.holder.name}
                </AppText>
              </View>
              {p.holder.place ? (
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                  <AppText size={13} color={c.muted}>Location</AppText>
                  <AppText size={13} weight={600}>{p.holder.place}</AppText>
                </View>
              ) : null}
            </>
          ) : null}
          {kind === 'weak_read' && p ? (
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
              <AppText size={13} color={c.muted}>Signal / Limit</AppText>
              <AppText size={13} weight={700}>{p.rssi} dBm / {p.weakLimitDbm ?? -70} dBm</AppText>
            </View>
          ) : null}
          {kind === 'wrong_type' && p?.neededTagType ? (
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
              <AppText size={13} color={c.muted}>Needed tag type</AppText>
              <AppText size={13} weight={700}>{p.neededTagType}</AppText>
            </View>
          ) : null}
          {kind === 'other_label' && p?.otherAsset ? (
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
              <AppText size={13} color={c.muted}>Printed for</AppText>
              <AppText size={13} weight={700}>{p.otherAsset.code} · {p.otherAsset.name}</AppText>
            </View>
          ) : null}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
            <AppText size={13} color={c.muted}>This asset</AppText>
            <AppText size={13} weight={700} numberOfLines={2}>{assetLabel}</AppText>
          </View>
        </Card>

        <View style={{ gap: 8 }}>
          <SectionLabel>WHAT DO YOU WANT TO DO?</SectionLabel>
          {choices.map((ch) => (
            <RadioOption
              key={ch.key}
              label={ch.label}
              sub={ch.sub}
              selected={activeChoice.key === ch.key}
              onPress={() => setChoice(ch.key)}
            />
          ))}
        </View>

        {activeChoice.key === 'skip' ? (
          <View style={{ gap: 8 }}>
            <SectionLabel>REASON FOR SKIPPING</SectionLabel>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {SKIP_REASONS.map((r) => (
                <Chip key={r} label={r} tone="primary" selected={skipReason === r} onPress={() => setSkipReason(r)} />
              ))}
            </View>
            {skipReason === 'Other' ? (
              <TextInput
                value={skipNote}
                onChangeText={setSkipNote}
                maxLength={200}
                placeholder="Short note (up to 200 characters)"
                placeholderTextColor={c.muted}
                style={{
                  minHeight: 48,
                  borderRadius: 12,
                  borderWidth: 1.5,
                  borderColor: c.inputBorder,
                  backgroundColor: c.card,
                  paddingHorizontal: 12,
                  color: c.text,
                  fontSize: 14,
                }}
              />
            ) : null}
          </View>
        ) : null}
      </ScrollView>

      <PinnedFooter>
        <Button label={busy ? 'Saving…' : activeChoice.cta} busy={busy} onPress={() => void submit()} />
      </PinnedFooter>
    </ScreenFrame>
  );
}
