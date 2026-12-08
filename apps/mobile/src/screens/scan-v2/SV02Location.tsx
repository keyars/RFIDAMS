import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ScreenFrame } from '../../shell/ScreenFrame';
import { AppText } from '../../ui/AppText';
import { Icon } from '../../ui/Icon';
import { openDb } from '../../data/db/open';
import { reader } from '../../reader';
import { matchImagerCode } from '../../reader/imagerMatch';
import { useDevice } from '../../device/deviceStore';
import { useShell } from '../../state/shellStore';
import { setLocationOffline, useOfflineBusy } from '../../inventory/offline';
import {
  loadLocationsForPicker,
  type LocationFilter,
  type LocationGroup,
  type PickerLocation,
  type ScanV2Mode,
} from '../../scan-v2/locationCounts';
import { ActionSheet, SV } from '../../components/scan-v2';

const OWNER = 'SV-02';

type QrErrorState = {
  title: string;
  body: string;
} | null;

/** SV-02: Choose location for Audit or Assign tags (all 8 approved states). */
export function SV02Location() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();
  const mode: ScanV2Mode = route.params?.mode === 'assign' ? 'assign' : 'audit';
  const preselectId: string | undefined = route.params?.preselectLocationId;

  const workingBranch = useDevice((s) => s.workingBranch);
  const online = useShell((s) => s.online);
  const offlineBusy = useOfflineBusy((s) => s.busy);

  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<LocationFilter>('all');
  const [drillParentId, setDrillParentId] = useState<string | null>(null);
  const [taskLocs, setTaskLocs] = useState<PickerLocation[]>([]);
  const [groups, setGroups] = useState<LocationGroup[]>([]);
  const [allById, setAllById] = useState<Map<string, PickerLocation>>(new Map());
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [selectedId, setSelectedId] = useState<string | null>(preselectId ?? null);
  const [selectedIsParent, setSelectedIsParent] = useState(false);
  const [chosenByQr, setChosenByQr] = useState<string | null>(null);
  const [qrScanning, setQrScanning] = useState(false);
  const [qrError, setQrError] = useState<QrErrorState>(null);

  const isAudit = mode === 'audit';
  const accent = isAudit ? SV.auditGreen : SV.assignPurple;
  const accentSoft = isAudit ? SV.auditGreenSoft : SV.assignPurpleSoft;
  const accentBorder = isAudit ? SV.auditGreenBorder : SV.assignPurpleBorder;
  const accentText = isAudit ? SV.auditGreenDark : SV.assignPurple;

  const reload = useCallback(async () => {
    const db = await openDb();
    const data = await loadLocationsForPicker(db, {
      mode,
      filter,
      search,
      drillParentId,
    });
    setTaskLocs(data.taskLocations);
    setGroups(data.groups);
    setAllById(data.allById);
  }, [mode, filter, search, drillParentId]);

  useFocusEffect(useCallback(() => { void reload(); }, [reload]));

  // §6: Trigger on SV-02 drives the 2D imager for location QR.
  const scanLocationQr = useCallback(async () => {
    if (qrScanning) return;
    setQrScanning(true);
    setQrError(null);
    try {
      const ok = await reader.claim(OWNER);
      if (!ok) {
        setQrError({ title: 'Scanner not available', body: 'No 2D imager is ready on this device. Choose a location from the list.' });
        return;
      }
      await reader.setTriggerMode('imager');
      const res = await reader.scanImager(8000);
      if (!res) {
        setQrError({ title: 'No QR code read', body: 'Point the scanner at the location QR label and try again.' });
        return;
      }
      const db = await openDb();
      const match = await matchImagerCode(db, res.value, workingBranch?.id ?? null);
      if (match.kind === 'location_qr') {
        if (match.wrongBranch) {
          setQrError({
            title: "This location isn't in your branch",
            body: `${match.name} belongs to another branch. You can only ${isAudit ? 'audit' : 'assign tags in'} locations in ${workingBranch?.name ?? 'your branch'}.`,
          });
          return;
        }
        setSelectedId(match.locationId);
        setSelectedIsParent(false);
        setChosenByQr(match.name);
        return;
      }
      if (match.kind === 'asset_label' || match.kind === 'tag_label' || match.kind === 'tag_epc' || match.kind === 'print_label') {
        setQrError({
          title: "That's an asset label, not a location QR",
          body: 'Scan the QR code posted on the room or bay sign instead, or choose a location from the list.',
        });
        return;
      }
      setQrError({
        title: 'Location QR not recognised',
        body: `The code "${res.value}" doesn't match any location on this handheld.`,
      });
    } finally {
      setQrScanning(false);
      await reader.release(OWNER);
    }
  }, [qrScanning, workingBranch, isAudit]);

  useFocusEffect(
    useCallback(() => {
      const unsub = reader.onTrigger((e) => {
        if (e.pressed && !qrScanning) void scanLocationQr();
      });
      return unsub;
    }, [qrScanning, scanLocationQr]),
  );

  const selected = selectedId ? allById.get(selectedId) ?? null : null;

  const chooseRow = (loc: PickerLocation, asParent = false) => {
    setSelectedId(loc.id);
    setSelectedIsParent(asParent);
    setChosenByQr(null);
  };

  const handleDownload = async () => {
    if (!selected || !online || offlineBusy) return;
    await setLocationOffline(selected.id, 'add');
    await reload();
  };

  const handleStart = () => {
    if (!selected) return;
    const chosenBy = chosenByQr ? 'qr_scan' : search.trim() ? 'search' : 'list';
    if (isAudit) {
      nav.navigate('SV-03', {
        locationId: selected.id,
        locationName: selected.name,
        locationPath: selected.path,
        taskId: selected.taskId,
        chosenBy,
      });
    } else {
      nav.navigate('SV-04-METHOD', {
        locationId: selected.id,
        locationName: selected.name,
        locationPath: selected.path,
      });
    }
  };

  const renderLocationRow = (loc: PickerLocation, showBreadcrumb: boolean) => {
    const isSel = selectedId === loc.id && !selectedIsParent;
    const sublineText = !loc.offlineReady
      ? `${loc.code ?? ''} · Not on this handheld · download to start`.replace(/^ · /, '')
      : isAudit
        ? `${loc.code ? `${loc.code} · ` : ''}${loc.daysSinceAudit === null ? 'Never audited' : `Audited ${loc.daysSinceAudit} days ago`}`
        : `${loc.code ? `${loc.code} · ` : ''}${loc.notTagged.toLocaleString()} not tagged of ${loc.total.toLocaleString()}`;
    const sublineColor = !loc.offlineReady
      ? SV.verifyBlue
      : isAudit && loc.overdue30
        ? SV.redDark
        : SV.muted;

    return (
      <View
        key={loc.id}
        style={[
          styles.locRow,
          isSel && { backgroundColor: accentSoft, borderColor: accentBorder, borderWidth: 1.5 },
        ]}
      >
        <Pressable onPress={() => chooseRow(loc, false)} style={styles.locMain}>
          <View style={[styles.radio, isSel && { borderColor: accent }]}>
            {isSel ? <View style={[styles.radioDot, { backgroundColor: accent }]} /> : null}
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            {showBreadcrumb && loc.parentBreadcrumb ? (
              <AppText size={11} color={SV.muted} numberOfLines={1}>{loc.parentBreadcrumb}</AppText>
            ) : null}
            <AppText size={16} weight={800} color={SV.ink} numberOfLines={1}>{loc.name}</AppText>
            <AppText size={12} color={sublineColor} numberOfLines={2} style={{ marginTop: 2 }}>
              {sublineText}
            </AppText>
            {loc.taskLabel ? (
              <View style={styles.taskPill}>
                <AppText size={11} weight={800} color={SV.verifyBlue}>{loc.taskLabel}</AppText>
              </View>
            ) : null}
          </View>
          <View style={styles.locRight}>
            <AppText size={14} weight={800} color={SV.ink}>
              {isAudit ? `${loc.total.toLocaleString()} assets` : `${loc.notTagged.toLocaleString()} to tag`}
            </AppText>
            {!loc.offlineReady ? (
              <AppText size={14} color={SV.verifyBlue} style={{ marginTop: 2 }}>☁</AppText>
            ) : null}
          </View>
        </Pressable>
        {loc.hasChildren ? (
          <Pressable
            onPress={() => setDrillParentId(loc.id)}
            accessibilityLabel={`Open sub-locations of ${loc.name}`}
            style={styles.drillBtn}
          >
            <AppText size={18} color={SV.muted}>›</AppText>
          </Pressable>
        ) : null}
      </View>
    );
  };

  const drillParent = drillParentId ? allById.get(drillParentId) ?? null : null;

  return (
    <ScreenFrame routeId="SV-02" frame="inner" title="Choose location" sub={isAudit ? 'For Audit' : 'For Assign tags'}>
      <View style={styles.root}>

      {/* Search + QR imager button */}
      <View style={styles.searchRow}>
        <View style={styles.searchBox}>
          <Icon name="search" size={18} color={SV.muted} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search name or code"
            placeholderTextColor={SV.mutedLight}
            style={styles.searchInput}
          />
          {search ? (
            <Pressable onPress={() => setSearch('')} style={{ padding: 4 }}>
              <AppText size={14} color={SV.muted}>✕</AppText>
            </Pressable>
          ) : null}
        </View>
        <Pressable
          onPress={() => void scanLocationQr()}
          disabled={qrScanning}
          accessibilityLabel="Scan location QR code"
          style={({ pressed }) => [styles.qrBtn, pressed && { opacity: 0.85 }]}
        >
          {qrScanning ? (
            <ActivityIndicator size="small" color="#FFFFFF" />
          ) : (
            <AppText size={14} weight={800} color="#FFFFFF">QR</AppText>
          )}
        </Pressable>
      </View>

      {/* Filter chips */}
      <View style={styles.chipRow}>
        {(
          isAudit
            ? ([
                ['all', 'All'],
                ['tasks', 'My tasks'],
                ['overdue', 'Not audited 30+ days'],
              ] as const)
            : ([
                ['all', 'All'],
                ['tasks', 'My tasks'],
                ['untagged', 'Has untagged assets'],
              ] as const)
        ).map(([k, label]) => {
          const active = filter === k;
          return (
            <Pressable
              key={k}
              onPress={() => setFilter(k)}
              style={[
                styles.chip,
                active && { backgroundColor: accentSoft, borderColor: accentBorder, borderWidth: 1.5 },
              ]}
            >
              <AppText size={13} weight={700} color={active ? accentText : SV.inkSoft}>{label}</AppText>
            </Pressable>
          );
        })}
      </View>

      {/* Green QR confirmation banner (SV02-Location-QR.png) */}
      {chosenByQr ? (
        <View style={styles.qrBanner}>
          <AppText size={13} weight={800} color={SV.auditGreenDark}>
            ✓ {chosenByQr} chosen from its QR code
          </AppText>
        </View>
      ) : null}

      {drillParent ? (
        <Pressable onPress={() => setDrillParentId(drillParent.parentId)} style={styles.crumbBar}>
          <AppText size={13} weight={700} color={SV.verifyBlue}>‹ Back · Inside {drillParent.name}</AppText>
        </Pressable>
      ) : null}

      <ScrollView contentContainerStyle={styles.listBody} keyboardShouldPersistTaps="handled">
        {/* MY TASK LOCATIONS */}
        {!drillParentId && taskLocs.length > 0 ? (
          <View style={styles.section}>
            <AppText size={12} weight={800} color={SV.muted} style={styles.sectionTitle}>
              MY TASK LOCATIONS
            </AppText>
            {taskLocs.map((loc) => renderLocationRow(loc, true))}
          </View>
        ) : null}

        {/* Grouped locations */}
        {groups.map((g) => {
          const key = g.parentId ?? '__root__';
          const isFolded = !!collapsed[key];
          const parentChosen = !!g.parentRow && selectedId === g.parentRow.id && selectedIsParent;
          return (
            <View key={key} style={styles.section}>
              <View style={styles.groupHeader}>
                <Pressable
                  onPress={() => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))}
                  style={styles.groupToggle}
                >
                  <AppText size={13} color={SV.muted}>{isFolded ? '▸' : '▾'}</AppText>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <AppText size={14} weight={800} color={SV.ink} numberOfLines={1}>{g.title}</AppText>
                    <AppText size={12} color={SV.muted}>
                      {g.locationCount} {g.locationCount === 1 ? 'location' : 'locations'} · {g.totalAssets.toLocaleString()} assets
                    </AppText>
                  </View>
                </Pressable>
                {g.parentRow ? (
                  <Pressable
                    onPress={() => chooseRow(g.parentRow!, true)}
                    style={[styles.chooseAllBtn, parentChosen && { backgroundColor: accentSoft }]}
                  >
                    <AppText size={13} weight={800} color={parentChosen ? accentText : SV.verifyBlue}>
                      {parentChosen ? 'Chosen ✓' : 'Choose all'}
                    </AppText>
                  </Pressable>
                ) : null}
              </View>
              {!isFolded ? g.items.map((loc) => renderLocationRow(loc, false)) : null}
            </View>
          );
        })}

        {groups.length === 0 ? (
          <View style={styles.emptyBox}>
            <AppText size={15} weight={700} color={SV.inkSoft}>No matching locations</AppText>
            <AppText size={13} color={SV.muted} style={{ marginTop: 4, textAlign: 'center' }}>
              Try another filter or search, or sync branch data first.
            </AppText>
          </View>
        ) : null}
      </ScrollView>

      {/* Sticky bottom bar */}
      <View style={[styles.footer, { paddingBottom: Math.max(14, insets.bottom + 6) }]}>
        {selected ? (
          <>
            <AppText size={16} weight={800} color={SV.ink} numberOfLines={1}>{selected.name}</AppText>
            <AppText size={13} color={SV.muted} numberOfLines={1} style={{ marginTop: 2 }}>
              {selectedIsParent
                ? `${selected.total.toLocaleString()} assets · everything inside it`
                : isAudit
                  ? `${selected.parentBreadcrumb ? `${selected.parentBreadcrumb} · ` : ''}${selected.tagged.toLocaleString()} tagged of ${selected.total.toLocaleString()}`
                  : `${selected.parentBreadcrumb ? `${selected.parentBreadcrumb} · ` : ''}${selected.notTagged.toLocaleString()} not tagged of ${selected.total.toLocaleString()}`}
            </AppText>
            {selectedIsParent && isAudit ? (
              <AppText size={12} weight={600} color={SV.amberDark} style={{ marginTop: 4, lineHeight: 16 }}>
                Swaps between rooms inside it can’t be caught. Audit room by room for that.
              </AppText>
            ) : null}

            {!selected.offlineReady ? (
              <Pressable
                onPress={() => void handleDownload()}
                disabled={!online || !!offlineBusy}
                style={({ pressed }) => [
                  styles.ctaBtn,
                  { backgroundColor: SV.verifyBlue },
                  (!online || !!offlineBusy) && { opacity: 0.45 },
                  pressed && online && !offlineBusy && { opacity: 0.85 },
                ]}
              >
                <AppText size={16} weight={800} color="#FFFFFF">
                  {offlineBusy
                    ? 'Downloading…'
                    : online
                      ? `Download · ${selected.estimatedMb} MB`
                      : 'Go online to download'}
                </AppText>
              </Pressable>
            ) : (
              <Pressable
                onPress={handleStart}
                style={({ pressed }) => [
                  styles.ctaBtn,
                  { backgroundColor: SV.triggerYellow },
                  pressed && { opacity: 0.85 },
                ]}
              >
                <AppText size={16} weight={800} color={SV.ink}>
                  {isAudit ? 'Start audit' : 'Start assigning'}
                </AppText>
              </Pressable>
            )}
          </>
        ) : (
          <View style={[styles.ctaBtn, { backgroundColor: '#E2E8F0' }]}>
            <AppText size={15} weight={700} color={SV.muted}>Select a location to continue</AppText>
          </View>
        )}
      </View>

      {/* QR error sheet (SV02-Location-QRError.png) */}
      <ActionSheet
        visible={!!qrError}
        onClose={() => setQrError(null)}
        title={qrError?.title}
        subtitle={qrError?.body}
        headerBadge={<AppText size={20} weight={800} color={SV.red}>⚠</AppText>}
        footer={
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Pressable onPress={() => setQrError(null)} style={[styles.sheetHalfBtn, styles.sheetOutlineBtn]}>
              <AppText size={15} weight={800} color={SV.ink}>Choose from list</AppText>
            </Pressable>
            <Pressable
              onPress={() => {
                setQrError(null);
                void scanLocationQr();
              }}
              style={[styles.sheetHalfBtn, styles.sheetNavyBtn]}
            >
              <AppText size={15} weight={800} color="#FFFFFF">Scan again</AppText>
            </Pressable>
          </View>
        }
      >
        <View style={{ height: 4 }} />
      </ActionSheet>
      </View>
    </ScreenFrame>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: SV.bg },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingTop: 10,
    gap: 10,
  },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: SV.card,
    borderWidth: 1,
    borderColor: SV.borderStrong,
    borderRadius: 12,
    paddingHorizontal: 12,
    height: 44,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    color: SV.ink,
    paddingVertical: 0,
  },
  qrBtn: {
    width: 46,
    height: 44,
    borderRadius: 12,
    backgroundColor: SV.navyPill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 6,
    gap: 8,
  },
  chip: {
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: SV.card,
    borderWidth: 1,
    borderColor: SV.borderStrong,
  },
  qrBanner: {
    marginHorizontal: 14,
    marginTop: 4,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
    backgroundColor: SV.auditGreenSoft,
  },
  crumbBar: {
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  listBody: {
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 24,
    gap: 14,
  },
  section: { gap: 8 },
  sectionTitle: { letterSpacing: 0.6 },
  groupHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
    gap: 8,
  },
  groupToggle: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  chooseAllBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  locRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    backgroundColor: SV.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: SV.border,
    overflow: 'hidden',
  },
  locMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 12,
    gap: 10,
  },
  radio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: SV.mutedLight,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  taskPill: {
    alignSelf: 'flex-start',
    backgroundColor: SV.verifyBlueSoft,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
    marginTop: 5,
  },
  locRight: {
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  drillBtn: {
    width: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderLeftWidth: 1,
    borderLeftColor: SV.border,
  },
  emptyBox: {
    alignItems: 'center',
    paddingVertical: 32,
  },
  footer: {
    backgroundColor: SV.card,
    borderTopWidth: 1,
    borderColor: SV.border,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  ctaBtn: {
    marginTop: 10,
    height: 50,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetHalfBtn: {
    flex: 1,
    height: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetOutlineBtn: {
    borderWidth: 1.5,
    borderColor: SV.borderStrong,
    backgroundColor: SV.card,
  },
  sheetNavyBtn: {
    backgroundColor: SV.navyPill,
  },
});
