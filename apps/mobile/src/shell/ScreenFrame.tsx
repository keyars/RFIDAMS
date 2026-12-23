import { useState, type ReactNode } from 'react';
import { Alert, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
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
  const go = (id: string) => {
    const targetFrame = byId.get(id)?.frame;
    if (targetFrame === 'tab') {
      if (frame === 'tab') nav.navigate(id);
      else nav.navigate('Main', { screen: id });
    } else {
      nav.navigate(id);
    }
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

  if (frame === 'start') return <View style={{ flex: 1, backgroundColor: c.bg, paddingTop: insets.top }}>{children}</View>;
  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={{ height: insets.top, backgroundColor: c.card }} />
      {frame === 'tab'
        ? <AppHeader title={title} onSync={() => go('SY-01')} onBell={() => go('N-01')} onAvatar={() => go('MO-02')} onBranch={() => go('S-06')} />
        : <BackHeader title={title} sub={sub} onBack={() => (nav.canGoBack() ? nav.goBack() : go('D-01'))} />}
      {frame === 'tab' ? (
        <>
          {reader.integrated ? <ScannerStatusBar status={status} integrated={reader.integrated} onPanel={() => go('SD-02')} onAction={onBarAction} /> : null}
          {banner ? <BannerView banner={banner} onAction={onBanner} /> : null}
        </>
      ) : null}
      <View style={{ flex: 1 }}>{children}</View>
      {frame === 'tab' ? <BottomNav activeId={routeId} scannerReady={status.connected} onPick={go} onQrScan={() => setQrOpen(true)} /> : null}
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

