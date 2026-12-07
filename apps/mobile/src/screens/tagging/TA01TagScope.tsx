import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { openDb } from '../../data/db/open';
import { useDevice } from '../../device/deviceStore';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { fetchScopes } from '../../tagging/api';
import { loadRunForJob, type ScopeKind, type ScopeOption } from '../../tagging/store';
import { useTheme } from '../../theme/ThemeProvider';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { PinnedFooter } from '../../ui/PinnedFooter';
import { RadioOption } from '../../ui/RadioOption';
import { SectionLabel } from '../../ui/SectionLabel';

const PURPLE = '#7C3AED';
const PURPLE_TINT = '#F3EEFE';
const PURPLE_TEXT = '#5B21B6';
const MAX_JOB = 5000;

const KINDS: Array<{ key: ScopeKind; label: string; hint: string }> = [
  { key: 'location', label: 'By location', hint: 'A floor, room or store in this branch' },
  { key: 'category', label: 'By category', hint: 'All untagged assets of one category' },
  { key: 'sub_category', label: 'By sub-category', hint: 'Narrow to one sub-category' },
  { key: 'print_batch', label: 'By print batch', hint: 'Labels already printed and ready to bind' },
];

export function StepBar({ step }: { step: 1 | 2 | 3 }) {
  const { c } = useTheme();
  const labels = ['1 What to tag', '2 How', '3 Tag'] as const;
  return (
    <View style={{ flexDirection: 'row', gap: 6, paddingHorizontal: 16, paddingTop: 10 }}>
      {labels.map((label, idx) => {
        const n = idx + 1;
        const active = n === step;
        const done = n < step;
        return (
          <View
            key={label}
            style={{
              flex: 1,
              paddingVertical: 6,
              paddingHorizontal: 8,
              borderRadius: 10,
              backgroundColor: active ? PURPLE_TINT : done ? '#E7F6EC' : c.card,
              borderWidth: 1,
              borderColor: active ? PURPLE : done ? '#B7E4C7' : c.cardBorder,
              alignItems: 'center',
            }}
          >
            <AppText size={12} weight={700} color={active ? PURPLE_TEXT : done ? '#166534' : c.muted} numberOfLines={1}>
              {label}
            </AppText>
          </View>
        );
      })}
    </View>
  );
}

/** TA-01: choose what to tag (location, category, sub-category or print batch). Skipped when opened from a task. */
export function TA01TagScope() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const params = (useRoute().params ?? {}) as { jobId?: string; locationId?: string; locationLabel?: string };
  const branchId = useDevice((s) => s.workingBranch?.id ?? '');

  const [kind, setKind] = useState<ScopeKind>('location');
  const [options, setOptions] = useState<ScopeOption[]>([]);
  const [hasBatches, setHasBatches] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(params.locationId ?? null);
  const [offlineAt, setOfflineAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [moreOpen, setMoreOpen] = useState(false);
  const [search, setSearch] = useState('');

  // If opened from a task, skip TA-01 straight to SC-04 (if local run exists) or TA-02
  useEffect(() => {
    if (!params.jobId) return;
    let off = false;
    void openDb()
      .then((db) => loadRunForJob(db, params.jobId!))
      .then((existing) => {
        if (off) return;
        if (existing) nav.replace('SC-04', { runId: existing.id });
        else nav.replace('TA-02', { jobId: params.jobId });
      });
    return () => { off = true; };
  }, [nav, params.jobId]);

  const load = useCallback(async (k: ScopeKind) => {
    if (!branchId) { setLoading(false); return; }
    setLoading(true);
    try {
      const db = await openDb();
      const res = await fetchScopes(db, branchId, k);
      setOptions(res.options);
      setOfflineAt(res.offline && res.savedAt ? res.savedAt : null);
      if (k === 'print_batch') setHasBatches(res.options.length > 0);
      setSelectedId((prev) => (prev && res.options.some((o) => o.id === prev) ? prev : res.options[0]?.id ?? null));
    } finally {
      setLoading(false);
    }
  }, [branchId]);

  // Check whether any open print batches exist so we can hide the print_batch radio when none exist
  useEffect(() => {
    if (!branchId) return;
    let off = false;
    void openDb().then((db) => fetchScopes(db, branchId, 'print_batch')).then((r) => {
      if (!off) setHasBatches(r.options.length > 0);
    }).catch(() => {});
    return () => { off = true; };
  }, [branchId]);

  useEffect(() => {
    if (!params.jobId) void load(kind);
  }, [kind, load, params.jobId]);

  const selected = useMemo(() => options.find((o) => o.id === selectedId) ?? null, [options, selectedId]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.label.toLowerCase().includes(q) || (o.sub ?? '').toLowerCase().includes(q));
  }, [options, search]);

  const tooMany = (selected?.need ?? 0) > MAX_JOB;
  const canNext = Boolean(selected && selected.need > 0 && !tooMany);

  const visibleKinds = hasBatches ? KINDS : KINDS.filter((k) => k.key !== 'print_batch');

  return (
    <ScreenFrame routeId="TA-01" frame="inner" title="Assign tags" sub="Choose what to tag">
      <StepBar step={1} />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14 }} keyboardShouldPersistTaps="handled">
        <View style={{ gap: 8 }}>
          <SectionLabel>CHOOSE THE ASSETS</SectionLabel>
          {visibleKinds.map((k) => (
            <RadioOption
              key={k.key}
              label={k.label}
              sub={k.hint}
              selected={kind === k.key}
              onPress={() => { setKind(k.key); setSelectedId(null); }}
            />
          ))}
        </View>

        <View style={{ gap: 8 }}>
          <SectionLabel>{kind === 'location' ? 'LOCATION' : kind === 'category' ? 'CATEGORY' : kind === 'sub_category' ? 'SUB-CATEGORY' : 'PRINT BATCH'}</SectionLabel>
          {loading ? (
            <ActivityIndicator color={PURPLE} style={{ padding: 16 }} />
          ) : options.length === 0 ? (
            <Card>
              <AppText size={14} color={c.muted}>Nothing to tag here in this branch.</AppText>
            </Card>
          ) : (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {options.slice(0, 8).map((o) => (
                <Chip
                  key={o.id}
                  label={`${o.label} (${o.need.toLocaleString()})`}
                  tone="primary"
                  selected={o.id === selectedId}
                  onPress={() => setSelectedId(o.id)}
                />
              ))}
              {options.length > 8 ? (
                <Chip label="More…" tone="neutral" selected={false} onPress={() => { setSearch(''); setMoreOpen(true); }} />
              ) : null}
            </View>
          )}
          {offlineAt ? (
            <AppText size={12} color={c.muted}>
              Offline list as of {new Date(offlineAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </AppText>
          ) : null}
        </View>

        <View
          style={{
            padding: 16,
            borderRadius: 16,
            backgroundColor: selected && selected.need > 0 ? PURPLE_TINT : c.card,
            borderWidth: 1.5,
            borderColor: selected && selected.need > 0 ? PURPLE : c.cardBorder,
            gap: 4,
          }}
        >
          {selected && selected.need > 0 ? (
            <>
              <AppText head weight={800} size={28} color={PURPLE_TEXT}>
                {selected.need.toLocaleString()}
              </AppText>
              <AppText size={14} weight={600} color={PURPLE_TEXT}>
                assets need a tag · {selected.total.toLocaleString()} assets in total
              </AppText>
              <AppText size={13} color={c.muted} numberOfLines={2}>
                {selected.label}
              </AppText>
              {tooMany ? (
                <AppText size={13} weight={700} color={c.dangerText}>
                  Choose a smaller place or a category (at most {MAX_JOB.toLocaleString()} assets per job).
                </AppText>
              ) : null}
            </>
          ) : (
            <AppText size={14} weight={600} color={c.muted}>Nothing to tag here</AppText>
          )}
        </View>
      </ScrollView>

      <PinnedFooter>
        <Button
          label="Next: choose how"
          disabled={!canNext}
          onPress={() => {
            if (!selected) return;
            nav.navigate('TA-02', {
              scope: {
                kind,
                id: selected.id,
                label: selected.label,
                need: selected.need,
                total: selected.total,
                batchCode: kind === 'print_batch' ? selected.label : null,
              },
            });
          }}
        />
      </PinnedFooter>

      <Modal visible={moreOpen} animationType="slide" onRequestClose={() => setMoreOpen(false)}>
        <View style={{ flex: 1, backgroundColor: c.bg, padding: 16, gap: 12 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <AppText head weight={800} size={18}>Choose from list</AppText>
            <Pressable onPress={() => setMoreOpen(false)} style={{ padding: 8 }}>
              <AppText weight={700} color={PURPLE}>Close</AppText>
            </Pressable>
          </View>
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search…"
            placeholderTextColor={c.muted}
            style={{
              minHeight: 48,
              borderRadius: 12,
              borderWidth: 1.5,
              borderColor: c.inputBorder,
              backgroundColor: c.card,
              paddingHorizontal: 14,
              color: c.text,
              fontSize: 15,
            }}
          />
          <ScrollView contentContainerStyle={{ gap: 8 }}>
            {filtered.map((o) => (
              <RadioOption
                key={o.id}
                label={`${o.label} · ${o.need.toLocaleString()} to tag`}
                sub={o.sub ?? `${o.total.toLocaleString()} total`}
                selected={o.id === selectedId}
                onPress={() => { setSelectedId(o.id); setMoreOpen(false); }}
              />
            ))}
          </ScrollView>
        </View>
      </Modal>
    </ScreenFrame>
  );
}
