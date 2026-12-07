import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { ApiError } from '../../api/client';
import { branches as loadBranches, type BranchChoice } from '../../api/handheld';
import { useDevice } from '../../device/deviceStore';
import { initialsOf } from '../../device/names';
import { useShell } from '../../state/shellStore';
import { syncBranch } from '../../sync/engine';
import { useSync } from '../../sync/syncStore';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Chip } from '../../ui/Chip';
import { Icon } from '../../ui/Icon';
import { useTheme } from '../../theme/ThemeProvider';
import { StartFrame } from './StartFrame';

/** S-06: pick the one branch to work in. Only branches both the person and this handheld are allowed. */
export function S06Branch() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const d = useDevice();
  const [list, setList] = useState<BranchChoice[] | null>(null);
  const [homeId, setHomeId] = useState<string | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sync = useSync();
  const [entering, setEntering] = useState<BranchChoice | null>(null);

  /** Choosing a branch downloads it first (settings, lists, locations, tasks, missing, numbers); assets continue behind the dashboard. */
  const enter = async (b: BranchChoice) => {
    setEntering(b); setError(null);
    try {
      await syncBranch(b.id);
    } catch (e) {
      setError(e instanceof ApiError && e.network ? 'Cannot reach the server. Check the Wi-Fi, then try again. The first download needs a connection.' : e instanceof Error ? e.message : 'The download did not finish.');
      return;
    } finally { setEntering(null); }
    await useDevice.getState().update({ workingBranch: { id: b.id, name: b.name } });
    useShell.getState().patch({ branchName: b.name });
    nav.reset({ index: 0, routes: [{ name: 'Main' }] });
  };

  const load = async () => {
    if (!d.server || !d.deviceId || !d.token) { nav.reset({ index: 0, routes: [{ name: 'S-04' }] }); return; }
    setError(null);
    try {
      const r = await loadBranches({ server: d.server, deviceId: d.deviceId }, d.token);
      setHomeId(r.deviceBranchId);
      if (r.branches.length === 1) { await enter(r.branches[0]!); return; } // nothing to choose
      setList(r.branches);
      setPick(r.branches.find((b) => b.id === r.deviceBranchId)?.id ?? r.branches[0]?.id ?? null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) { await useDevice.getState().signedOut(); nav.reset({ index: 0, routes: [{ name: 'S-04' }] }); return; }
      setError(e instanceof Error ? e.message : 'Could not load your branches.');
    }
  };
  useEffect(() => { void load(); }, []);

  const chosen = list?.find((b) => b.id === pick) ?? null;
  const name = d.user?.name ?? '';
  return (
    <StartFrame>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: '#0284C7', alignItems: 'center', justifyContent: 'center' }}><AppText weight={700} color="#FFFFFF">{initialsOf(name)}</AppText></View>
        <View style={{ flex: 1 }}>
          <AppText head weight={800} size={20}>Welcome, {name.split(' ')[0]}</AppText>
          <AppText size={14} color={c.muted}>{d.user?.role}{list ? ` · ${list.length} branches` : ''}</AppText>
        </View>
      </View>
      <AppText head weight={800} size={20}>Where are you working today?</AppText>
      {!list && !error ? <ActivityIndicator style={{ marginTop: 24 }} /> : null}
      {error ? <Card><AppText size={14} weight={600} color={c.dangerText}>{error}</AppText><View style={{ height: 8 }} /><Button label="Try again" kind="secondary" tall={false} onPress={() => (list && chosen ? enter(chosen) : load())} /></Card> : null}
      {list?.map((b) => {
        const on = b.id === pick;
        return (
          <Pressable key={b.id} accessibilityRole="radio" accessibilityState={{ selected: on }} onPress={() => setPick(b.id)}
            style={{ borderRadius: 14, borderWidth: 2, borderColor: on ? c.primary : c.cardBorder, backgroundColor: on ? c.primaryTint : c.card, padding: 14, gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={{ width: 26, height: 26, borderRadius: 13, borderWidth: 2, borderColor: on ? c.primary : c.faint, alignItems: 'center', justifyContent: 'center' }}>
                {on ? <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: c.primary }} /> : null}
              </View>
              <AppText head weight={800} size={18} style={{ flex: 1 }}>{b.name}</AppText>
              {b.tasksToday > 0 ? <Chip tone="success" label={`${b.tasksToday} ${b.tasksToday === 1 ? 'task' : 'tasks'} today`} /> : null}
            </View>
            <AppText size={14} color={c.muted}>
              {b.taskLocations} task {b.taskLocations === 1 ? 'location' : 'locations'} · {b.assets.toLocaleString()} assets{b.id === homeId ? ' · this handheld’s branch' : ''}
            </AppText>
          </Pressable>
        );
      })}
      {list ? (
        <Card style={{ flexDirection: 'row', gap: 10 }}>
          <Icon name="shield" size={20} color={c.primary} />
          <AppText size={13} color={c.muted} style={{ flex: 1 }}>Only your branches are shown. The locations of your tasks download for offline use; add others later with Download this location in Inventory.</AppText>
        </Card>
      ) : null}
      <View style={{ flex: 1 }} />
      {entering ? (
        <Card style={{ gap: 8 }}>
          <AppText size={14} weight={700}>Getting {entering.name} ready</AppText>
          <View style={{ height: 8, borderRadius: 4, backgroundColor: '#EEF1F6' }}>
            <View style={{ width: `${sync.total ? Math.round((sync.done / sync.total) * 100) : 0}%`, height: 8, borderRadius: 4, backgroundColor: c.primary }} />
          </View>
          <AppText size={13} color={c.muted}>{sync.step ? `${sync.step} · step ${Math.min(sync.done + 1, sync.total)} of ${sync.total}` : 'Starting…'}</AppText>
        </Card>
      ) : null}
      {list ? <Button label={chosen ? `Start working in ${chosen.name}` : 'Choose a branch'} disabled={!chosen || !!entering} busy={!!entering} onPress={() => chosen && enter(chosen)} /> : null}
    </StartFrame>
  );
}
