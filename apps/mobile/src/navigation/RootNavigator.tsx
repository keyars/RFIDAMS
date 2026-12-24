import { useEffect, useRef, useState } from 'react';
import { AppState, View } from 'react-native';
import { QuickTriggerOverlay } from '../components/scan-v2/QuickTriggerOverlay';
import { refreshStatus, type BlockedState } from '../launch/actions';
import { reader } from '../reader';
import { D01Dashboard } from '../screens/dashboard/D01Dashboard';
import { D02CardDetail } from '../screens/dashboard/D02CardDetail';
import { D03Coverage } from '../screens/dashboard/D03Coverage';
import { D04Missing } from '../screens/dashboard/D04Missing';
import { D05Performance } from '../screens/dashboard/D05Performance';
import { D06Customize } from '../screens/dashboard/D06Customize';
import { useSyncSchedule } from '../sync/schedule';
import { useShellLive } from '../shell/useShellLive';
import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { useDevice } from '../device/deviceStore';
import { usePrefs } from '../state/prefsStore';
import { effectiveAutoLockMinutes } from '../launch/autoLock';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { PlaceholderScreen } from '../screens/PlaceholderScreen';
import { DevIndexScreen } from '../screens/DevIndexScreen';
import { SVDevReader } from '../screens/scan-v2/SVDevReader';
import { SVDevComponents } from '../screens/scan-v2/SVDevComponents';
import { SV01Hub } from '../screens/scan-v2/SV01Hub';
import { SV02Location } from '../screens/scan-v2/SV02Location';
import { SV03Audit } from '../screens/scan-v2/SV03Audit';
import { SV04Method } from '../screens/scan-v2/SV04Method';
import { SV04Assign } from '../screens/scan-v2/SV04Assign';
import { SV04Sweep } from '../screens/scan-v2/SV04Sweep';
import { SV04CodeThenTag } from '../screens/scan-v2/SV04CodeThenTag';
import { SV04Queue } from '../screens/scan-v2/SV04Queue';
import { SV05Verify } from '../screens/scan-v2/SV05Verify';
import { SV07Report } from '../screens/scan-v2/SV07Report';
import { SV08Summary } from '../screens/scan-v2/SV08Summary';
import { routes, tabs } from './routes';
import { S01Splash } from '../screens/start/S01Splash';
import { S02Enrol } from '../screens/start/S02Enrol';
import { S03Approval } from '../screens/start/S03Approval';
import { S04SignIn } from '../screens/start/S04SignIn';
import { S05SetPin } from '../screens/start/S05SetPin';
import { S06Branch } from '../screens/start/S06Branch';
import { MoreScreen } from '../screens/more/MoreScreen';
import { MO02Profile } from '../screens/more/MO02Profile';
import { MO03AppSettings } from '../screens/more/MO03AppSettings';
import { MO04About } from '../screens/more/MO04About';
import { MO05Help } from '../screens/more/MO05Help';
import { SignOutScreen } from '../screens/more/SignOutScreen';
import { N01Notifications } from '../screens/notifications/N01Notifications';
import { S07Blocked } from '../screens/start/S07Blocked';
import { S08AutoLock } from '../screens/start/S08AutoLock';
import { ErrorBoundary } from '../shell/ErrorBoundary';
import { I01Inventory } from '../screens/inventory/I01Inventory';
import { I02Locations } from '../screens/inventory/I02Locations';
import { I03Location } from '../screens/inventory/I03Location';
import { I04Categories } from '../screens/inventory/I04Categories';
import { I05AssetList } from '../screens/inventory/I05AssetList';
import { I06Search } from '../screens/inventory/I06Search';
import { I08Asset } from '../screens/inventory/I08Asset';
import { I09ReportIssue } from '../screens/inventory/I09ReportIssue';
import { SC01Scan } from '../screens/scan/SC01Scan';
import { SC02Location } from '../screens/scan/SC02Location';
import { SC03Audit } from '../screens/scan/SC03Audit';
import { SC05LookUp } from '../screens/scan/SC05LookUp';
import { SC06SeveralTags } from '../screens/scan/SC06SeveralTags';
import { SC07UnknownTag } from '../screens/scan/SC07UnknownTag';
import { SC10Report } from '../screens/scan/SC10Report';
import { MV01Move } from '../screens/ops/MV01Move';
import { CO01CheckOut } from '../screens/ops/CO01CheckOut';
import { CO02CheckIn } from '../screens/ops/CO02CheckIn';
import { TA06ReplaceTag } from '../screens/ops/TA06ReplaceTag';
import { SC08Finder } from '../screens/ops/SC08Finder';
import { MT01Maintenance } from '../screens/ops/MT01Maintenance';
import { T01Tasks } from '../screens/tasks/T01Tasks';
import { T02Task } from '../screens/tasks/T02Task';
import { ManualAuditScreen } from '../screens/tasks/ManualAuditScreen';
import { A03AuditItem } from '../screens/tasks/A03AuditItem';
import { A04Misplaced } from '../screens/tasks/A04Misplaced';
import { A07MyAudits } from '../screens/tasks/A07MyAudits';
import { TA01TagScope } from '../screens/tagging/TA01TagScope';
import { TA02TagMethod } from '../screens/tagging/TA02TagMethod';
import { SC04AssignScan } from '../screens/tagging/SC04AssignScan';
import { TA04TagProblem } from '../screens/tagging/TA04TagProblem';
import { TA05TagSummary } from '../screens/tagging/TA05TagSummary';
import { F01MissingNearMe } from '../screens/find/F01MissingNearMe';
import { F03FoundResult } from '../screens/find/F03FoundResult';
import { TR01Transfers } from '../screens/transfers/TR01Transfers';
import { TR02ScanOut } from '../screens/transfers/TR02ScanOut';
import { TR03ScanIn } from '../screens/transfers/TR03ScanIn';
import { SY01SyncCenter } from '../screens/sync/SY01SyncCenter';
import { SY02UploadQueue } from '../screens/sync/SY02UploadQueue';
import { SY03Conflicts } from '../screens/sync/SY03Conflicts';
import { SY04OfflineData } from '../screens/sync/SY04OfflineData';
import { SD02ScannerPanel } from '../screens/scanner/SD02ScannerPanel';
import { SD03ReaderCheck } from '../screens/scanner/SD03ReaderCheck';
import { SD04ScannerSettings } from '../screens/scanner/SD04ScannerSettings';
import { SD05Troubleshoot } from '../screens/scanner/SD05Troubleshoot';
import { CA01Calendar } from '../screens/calendar/CA01Calendar';
import { CA02Week } from '../screens/calendar/CA02Week';
import { CA03Day } from '../screens/calendar/CA03Day';
import { CA04CalendarFilters } from '../screens/calendar/CA04CalendarFilters';
import { R01Reports } from '../screens/reports/R01Reports';
import { R02AuditHistory } from '../screens/reports/R02AuditHistory';
import { R03SessionResult } from '../screens/reports/R03SessionResult';
import { R04Coverage } from '../screens/reports/R04Coverage';
import { R05MissingByAge } from '../screens/reports/R05MissingByAge';
import { R06Tagging } from '../screens/reports/R06Tagging';
import { R07Productivity } from '../screens/reports/R07Productivity';

const built: Record<string, React.ComponentType> = { 'R-01': R01Reports, 'R-02': R02AuditHistory, 'R-03': R03SessionResult, 'R-04': R04Coverage, 'R-05': R05MissingByAge, 'R-06': R06Tagging, 'R-07': R07Productivity, 'CA-01': CA01Calendar, 'CA-02': CA02Week, 'CA-03': CA03Day, 'CA-04': CA04CalendarFilters, 'SD-02': SD02ScannerPanel, 'SD-03': SD03ReaderCheck, 'SD-04': SD04ScannerSettings, 'SD-05': SD05Troubleshoot, 'T-01': T01Tasks, 'T-02': T02Task, 'MA-01': ManualAuditScreen, 'A-01': SV02Location, 'A-02': SV03Audit, 'A-03': A03AuditItem, 'A-04': A04Misplaced, 'A-05': F01MissingNearMe, 'A-06': SV07Report, 'A-07': A07MyAudits, 'MT-01': MT01Maintenance, 'SC-01': SV01Hub, 'SC-02': SV02Location, 'SC-03': SV03Audit, 'SC-04': SV04Assign, 'SC-05': SV05Verify, 'SC-06': SV05Verify, 'SC-07': SV05Verify, 'SC-10': SV07Report, 'TA-01': SV02Location, 'TA-02': SV04Method, 'TA-03': SV04Assign, 'TA-04': TA04TagProblem, 'TA-05': SV08Summary, 'F-01': F01MissingNearMe, 'F-02': SC08Finder, 'F-03': F03FoundResult, 'TR-01': TR01Transfers, 'TR-02': TR02ScanOut, 'TR-03': TR03ScanIn, 'SY-01': SY01SyncCenter, 'SY-02': SY02UploadQueue, 'SY-03': SY03Conflicts, 'SY-04': SY04OfflineData, 'MV-01': MV01Move, 'CO-01': CO01CheckOut, 'CO-02': CO02CheckIn, 'TA-06': TA06ReplaceTag, 'SC-08': SC08Finder, 'I-01': I01Inventory, 'I-02': I02Locations, 'I-03': I03Location, 'I-04': I04Categories, 'I-05': I05AssetList, 'I-06': I06Search, 'I-07': I05AssetList, 'I-08': I08Asset, 'I-09': I09ReportIssue, 'D-01': D01Dashboard, 'D-02': D02CardDetail, 'D-03': D03Coverage, 'D-04': D04Missing, 'D-05': D05Performance, 'D-06': D06Customize, 'S-01': S01Splash, 'S-02': S02Enrol, 'S-03': S03Approval, 'S-04': S04SignIn, 'S-05': S05SetPin, 'S-06': S06Branch, 'MO-01': MoreScreen, 'MO-02': MO02Profile, 'MO-03': MO03AppSettings, 'MO-04': MO04About, 'MO-05': MO05Help, 'MO-06': SignOutScreen, 'N-01': N01Notifications, 'S-07': S07Blocked, 'S-08': S08AutoLock };

const placeholders = new Map<string, React.ComponentType>();
const guarded = new Map<string, React.ComponentType>();
function screenFor(id: string): React.ComponentType {
  if (built[id]) {
    // Every built screen sits in an error boundary, so a bug shows "Try again" instead of a red error screen.
    if (!guarded.has(id)) { const Screen = built[id]!; guarded.set(id, () => <ErrorBoundary label={id}><Screen /></ErrorBoundary>); }
    return guarded.get(id)!;
  }
  if (!placeholders.has(id)) placeholders.set(id, () => <PlaceholderScreen routeId={id} />);
  return placeholders.get(id)!;
}

const navRef = createNavigationContainerRef<any>();
const NO_LOCK = new Set(['S-01', 'S-02', 'S-03', 'S-04', 'S-05', 'S-06', 'S-07', 'S-08']);

/** Locks (S-08) after the idle time: the company's auto-lock, shortened by the person's own choice. */
function useIdleLock() {
  const last = useRef(Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      const d = useDevice.getState();
      const route = navRef.isReady() ? navRef.getCurrentRoute()?.name : undefined;
      if (!d.token || !d.user || !route || NO_LOCK.has(route)) return;
      const minutes = effectiveAutoLockMinutes(d.settings?.autoLockMinutes, usePrefs.getState().autoLockMinutes);
      if (minutes && Date.now() - last.current > minutes * 60_000) navRef.reset({ index: 0, routes: [{ name: 'S-08' }] });
    }, 5000);
    return () => clearInterval(timer);
  }, []);
  return () => { last.current = Date.now(); };
}

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();

/** Tabs draw their own bottom bar inside ScreenFrame, so the navigator's bar is hidden. */
function Main() {
  return (
    <Tab.Navigator screenOptions={{ headerShown: false, tabBarStyle: { display: 'none' }, animation: 'fade' }}>
      {tabs.map((t) => (
        <Tab.Screen key={t.id} name={t.id} component={screenFor(t.id)} />
      ))}
    </Tab.Navigator>
  );
}

/** Live mid-session guard: kicks user out to S-07 Blocked if admin disables or wipes the handheld while signed in. */
function useDeviceGuard() {
  const status = useDevice((s) => s.status);
  const signedIn = useDevice((s) => s.token !== null && s.user !== null);

  const kickToBlocked = async (state: BlockedState) => {
    const route = navRef.isReady() ? navRef.getCurrentRoute()?.name : undefined;
    if (route === 'S-07' || route === 'S-01' || route === 'S-02') return;
    await reader.stopInventory().catch(() => {});
    await useDevice.getState().signedOut().catch(() => {});
    if (navRef.isReady()) {
      navRef.reset({ index: 0, routes: [{ name: 'S-07', params: { state } }] });
    }
  };

  useEffect(() => {
    if (!signedIn) return;
    if (status === 'disabled' || status === 'wiped') {
      void kickToBlocked(status === 'wiped' ? 'wipe' : 'disabled');
    }
  }, [signedIn, status]);

  useEffect(() => {
    if (!signedIn) return;
    let alive = true;
    const check = () => {
      if (!alive || AppState.currentState !== 'active') return;
      void refreshStatus().then((res) => {
        if (!alive) return;
        if (res.blocked === 'disabled' || res.blocked === 'wipe' || res.blocked === 'update') {
          void kickToBlocked(res.blocked);
        }
      }).catch(() => {});
    };
    const iv = setInterval(check, 30_000);
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') check(); });
    return () => { alive = false; clearInterval(iv); sub.remove(); };
  }, [signedIn]);
}

export function RootNavigator() {
  const touched = useIdleLock();
  const [activeRoute, setActiveRoute] = useState<string | undefined>('S-01');
  useSyncSchedule();
  useShellLive();
  useDeviceGuard();
  const syncRoute = () => {
    if (navRef.isReady()) setActiveRoute(navRef.getCurrentRoute()?.name);
  };
  return (
    <View style={{ flex: 1 }} onStartShouldSetResponderCapture={() => { touched(); return false; }}>
    <NavigationContainer ref={navRef} onReady={syncRoute} onStateChange={syncRoute}>
      <Stack.Navigator
        initialRouteName="S-01"
        screenOptions={{
          headerShown: false,
          animation: 'slide_from_right',
          gestureEnabled: true,
          fullScreenGestureEnabled: true,
        }}
      >
        <Stack.Screen name="Main" component={Main} options={{ gestureEnabled: false, animation: 'fade' }} />
        {routes.filter((r) => r.frame !== 'tab').map((r) => (
          <Stack.Screen
            key={r.id}
            name={r.id}
            component={screenFor(r.id)}
            options={r.frame === 'start' ? { animation: 'fade', gestureEnabled: false } : undefined}
          />
        ))}
        <Stack.Screen name="SV-01" component={SV01Hub} />
        <Stack.Screen name="SV-02" component={SV02Location} />
        <Stack.Screen name="SV-03" component={SV03Audit} />
        <Stack.Screen name="SV-04-METHOD" component={SV04Method} />
        <Stack.Screen name="SV-04-ASSIGN" component={SV04Assign} />
        <Stack.Screen name="SV-04-SWEEP" component={SV04Sweep} />
        <Stack.Screen name="SV-04-CODE-THEN-TAG" component={SV04CodeThenTag} />
        <Stack.Screen name="SV-04-QUEUE" component={SV04Queue} />
        <Stack.Screen name="SV-05" component={SV05Verify} />
        <Stack.Screen name="SV-07" component={SV07Report} />
        <Stack.Screen name="SV-08" component={SV08Summary} />
        {__DEV__ ? <Stack.Screen name="DEV" component={DevIndexScreen} /> : null}
        {__DEV__ ? <Stack.Screen name="SV-DEV-READER" component={SVDevReader} /> : null}
        {__DEV__ ? <Stack.Screen name="SV-DEV-COMPONENTS" component={SVDevComponents} /> : null}
      </Stack.Navigator>
    </NavigationContainer>
    <QuickTriggerOverlay activeRoute={activeRoute} navRef={navRef} />
    </View>
  );
}
