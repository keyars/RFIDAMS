import { useState, type ReactNode } from 'react';
import { Alert, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StackActions, useNavigation } from '@react-navigation/native';
import { useTheme } from '../theme/ThemeProvider';
import { useReaderStatus } from '../reader/useReaderStatus';
import { reader, requireScanner } from '../reader';
import { useShell } from '../state/shellStore';
import { pickBanner, type BannerModel } from './banners';
import { AppHeader } from './AppHeader';
import { BackHeader } from './BackHeader';
import { BannerView } from './BannerView';
import { BottomNav } from './BottomNav';
import { ScannerStatusBar } from './ScannerStatusBar';
import { CameraQrScannerModal } from '../ui/CameraQrScannerModal';
import { byId, type Frame } from '../navigation/routes';

type Props = { routeId: string; frame: Frame; title: string; sub?: string; children: ReactNode };

/** Focused transaction/capture forms where BottomNav stays hidden to avoid losing edits. */
const FOCUSED_FORMS = new Set([
  'CO-01', 'CO-02', 'MV-01', 'I-09', 'MA-01', 'MT-01',
  'SC-02', 'SC-03', 'SC-04', 'SC-05', 'SC-06', 'SC-07', 'SC-08', 'SC-10',
  'TA-01', 'TA-02', 'TA-03', 'TA-04', 'TA-05', 'TA-06',
  'TR-02', 'TR-03', 'A-01', 'A-02', 'A-06', 'F-02', 'D-06', 'MO-06',
]);

function parentTabFor(routeId: string): string {
  if (routeId.startsWith('D-')) return 'D-01';
  if (routeId.startsWith('I-') || routeId.startsWith('MV-') || routeId.startsWith('CO-') || routeId.startsWith('MT-') || routeId.startsWith('F-') || routeId.startsWith('TR-')) return 'I-01';
  if (routeId.startsWith('SC-') || routeId.startsWith('TA-') || routeId.startsWith('SD-') || routeId.startsWith('SV-')) return 'SC-01';
  if (routeId.startsWith('T-') || routeId.startsWith('A-') || routeId.startsWith('MA-') || routeId.startsWith('CA-')) return 'T-01';
  if (routeId.startsWith('MO-') || routeId.startsWith('SY-') || routeId.startsWith('R-') || routeId.startsWith('N-')) return 'MO-01';
  return 'D-01';
}

/** The layers every signed-in screen sits in (section 5.1). Start screens (S-01..S-08) get none. */
export function ScreenFrame({ routeId, frame, title, sub, children }: Props) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const nav = useNavigation<any>();
  const status = useReaderStatus();
  const online = useShell((s) => s.online);
  const syncFailed = useShell((s) => s.syncFailed);
  const offlineLimit = useShell((s) => s.offlineLimit);
  const update = useShell((s) => s.update);
  const [qrOpen, setQrOpen] = useState(false);
  const jumpToTab = (tabId: string) => {
    if (frame === 'tab') {
      nav.navigate(tabId);
      return;
    }
    try {
      if (nav.canGoBack()) nav.dispatch(StackActions.popToTop());
    } catch { /* already at root */ }
    nav.navigate('Main', { screen: tabId });
  };
  const go = (id: string) => {
    const targetFrame = byId.get(id)?.frame;
    if (targetFrame === 'tab') jumpToTab(id);
    else nav.navigate(id);
  };
  const banner = pickBanner({ online, syncFailed, offlineLimit, update }, status, reader.integrated);

  const onBanner = (b: BannerModel) => {
    if (b.action === 'reconnect') {
      if (requireScanner()) {
        void reader.reconnect().catch((e) => {
          Alert.alert('Could not reconnect scanner', e instanceof Error ? e.message : 'Open Troubleshoot scanner to check the reader.');
        });
      }
    } else if (b.action === 'retry' || b.action === 'sync') go('SY-01');
    else if (b.action === 'install') go('MO-04');
  };
  const onBarAction = (s: string) => {
    if (s === 'reading') { void reader.stopInventory().catch(() => {}); }
    else if (s === 'notConnected') {
      if (requireScanner()) {
        void reader.reconnect().catch((e) => {
          Alert.alert('Could not reconnect scanner', e instanceof Error ? e.message : 'Open Troubleshoot scanner to check the reader.');
        });
      }
    } else if (s === 'tooHot') go('SD-05');
    else if (requireScanner()) go('SC-01');
  };

  const showBottomNav = frame === 'tab' || !FOCUSED_FORMS.has(routeId);
  if (frame === 'start') return <View style={{ flex: 1, backgroundColor: c.bg, paddingTop: insets.top }}>{children}</View>;
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={{ height: insets.top, backgroundColor: c.card }} />
      {frame === 'tab'
        ? <AppHeader title={title} onSync={() => go('SY-01')} onBell={() => go('N-01')} onAvatar={() => go('MO-02')} onBranch={() => go('S-06')} />
        : <BackHeader title={title} sub={sub} onBack={() => (nav.canGoBack() ? nav.goBack() : go('D-01'))} onHome={() => jumpToTab('D-01')} />}
      {frame === 'tab' ? (
        <>
          {reader.integrated ? <ScannerStatusBar status={status} integrated={reader.integrated} onPanel={() => go('SD-02')} onAction={onBarAction} /> : null}
          {banner ? <BannerView banner={banner} onAction={onBanner} /> : null}
        </>
      ) : null}
      <View style={{ flex: 1 }}>{children}</View>
      {showBottomNav ? (
        <BottomNav
          activeId={frame === 'tab' ? routeId : parentTabFor(routeId)}
          scannerReady={status.connected}
          onPick={jumpToTab}
          onQrScan={() => setQrOpen(true)}
        />
      ) : null}
      {!reader.integrated ? (
        <CameraQrScannerModal
          visible={qrOpen}
          title="Scan Asset QR / Barcode"
          subtitle="Point your camera at an asset QR or barcode label"
          onClose={() => setQrOpen(false)}
          onScan={(code) => {
            setQrOpen(false);
            nav.navigate('I-06', { initialQuery: code });
          }}
        />
      ) : null}
    </View>
  );
}

