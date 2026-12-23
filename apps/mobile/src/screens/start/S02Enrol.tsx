import { useCallback, useEffect, useRef, useState } from 'react';
import { NativeModules, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { DeviceKey } from '../../../modules/device-key';
import { KEY_ALIAS } from '../../api/protocol';
import { ApiError, cleanServer } from '../../api/client';
import { enrol } from '../../api/handheld';
import { useDevice } from '../../device/deviceStore';
import { deviceFacts } from '../../device/identity';
import { reader } from '../../reader';
import { devDefaults } from '../../device/devDefaults';
import { AppText } from '../../ui/AppText';
import { Button } from '../../ui/Button';
import { CameraQrScannerModal } from '../../ui/CameraQrScannerModal';
import { Card } from '../../ui/Card';
import { Field } from '../../ui/Field';
import { Icon } from '../../ui/Icon';
import { useTheme } from '../../theme/ThemeProvider';
import { StartFrame } from './StartFrame';
import { AdeebLogoLockup, CoreNinePartnerBadge } from '../../components/AdeebBrand';

/** S-02: enrol with the one-time code (typed, or from the QR through the handheld's scanner). */
export function S02Enrol() {
  const { c } = useTheme();
  const nav = useNavigation<any>();
  const saved = useDevice((s) => s.server);
  const dev = devDefaults();
  const [server, setServer] = useState(saved ?? process.env.EXPO_PUBLIC_API_URL?.trim() ?? dev.server ?? '');
  const [code, setCode] = useState(dev.code ?? '');
  const [serial, setSerial] = useState('');
  const [busy, setBusy] = useState(false);
  const [scanningQr, setScanningQr] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const offsRef = useRef<Array<() => void>>([]);
  useEffect(() => { void deviceFacts().then((f) => setSerial(f.serialNumber)); }, []);

  const stopQr = useCallback(async () => {
    offsRef.current.forEach((f) => f());
    offsRef.current = [];
    setScanningQr(false);
    try { await NativeModules.RfidHalModule?.stopInventory?.(); } catch { /* ignore */ }
    try { await NativeModules.RfidHalModule?.setReaderMode?.('RFID'); } catch { /* ignore */ }
    await reader.release('enrol-qr').catch(() => {});
  }, []);

  useEffect(() => () => { void stopQr(); }, [stopQr]);

  const applyQrPayload = useCallback((raw: string) => {
    const text = raw.trim();
    if (!text) return false;
    try {
      const obj = JSON.parse(text) as { server?: string; url?: string; code?: string };
      if (obj && typeof obj === 'object' && (obj.server || obj.url || obj.code)) {
        if (obj.server || obj.url) setServer(String(obj.server ?? obj.url));
        if (obj.code) setCode(String(obj.code).toUpperCase());
        setError(null);
        return true;
      }
    } catch { /* not JSON */ }
    try {
      if (text.includes('://')) {
        const u = new URL(text);
        const s = u.searchParams.get('server') ?? u.searchParams.get('url');
        const cParam = u.searchParams.get('code');
        if (s) setServer(s);
        if (cParam) setCode(cParam.toUpperCase());
        if (s || cParam) { setError(null); return true; }
      }
    } catch { /* not URL */ }
    setCode(text.toUpperCase());
    setError(null);
    return true;
  }, []);

  const scanQr = useCallback(async () => {
    if (scanningQr) return;
    setError(null);
    // On iPhone and non-scanner Android phones, open the built-in Camera QR scanner
    if (!reader.integrated) {
      setCameraOpen(true);
      return;
    }
    setScanningQr(true);
    try {
      await reader.reconnect();
      const ok = await reader.claim('enrol-qr');
      if (!ok) { setError('Scanner is busy. Try again.'); setScanningQr(false); return; }
      const scanned = await reader.scanBarcode?.(6000);
      if (scanned && applyQrPayload(scanned)) {
        setError(null);
      } else {
        setError('No QR code scanned. Point the red laser at the QR code and tap Scan QR code again.');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not start QR scanner.');
    } finally {
      await stopQr();
    }
  }, [scanningQr, applyQrPayload, stopQr]);

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const url = cleanServer(server);
      const facts = await deviceFacts();
      const key = await DeviceKey.generate(KEY_ALIAS);
      const reply = await enrol(url, { code: code.trim(), publicKey: key.publicKeyPem, ...facts });
      await useDevice.getState().update({ server: url, deviceId: reply.deviceId, deviceName: reply.name, serial: facts.serialNumber, status: reply.status, requestedAt: new Date().toISOString() });
      nav.reset({ index: 0, routes: [{ name: 'S-03' }] });
    } catch (e) {
      await DeviceKey.remove(KEY_ALIAS).catch(() => {});
      setError(e instanceof ApiError || e instanceof Error ? e.message : 'Enrolment failed.');
    } finally { setBusy(false); }
  };

  return (
    <StartFrame>
      <AdeebLogoLockup variant="light" style={{ marginBottom: 4 }} />
      <AppText size={12} weight={700} color={c.primary}>STEP 1 OF 2</AppText>
      <AppText head weight={800} size={26}>Set up this handheld</AppText>
      <AppText size={15} color={c.muted}>Ask your admin for a one-time code from Devices › Enrolment in the web admin.</AppText>
      <View style={{ minHeight: 120, borderRadius: 16, backgroundColor: '#002E31', alignItems: 'center', justifyContent: 'center', padding: 16, gap: 10 }}>
        <Icon name="scan" size={36} color="#FACC15" />
        <AppText size={14} color="#FFFFFF" style={{ textAlign: 'center' }}>
          {reader.integrated ? 'Point at the QR code and press the trigger' : 'Tap Scan QR code to scan using your camera'}
        </AppText>
        <Button label={scanningQr ? 'Scanning QR…' : 'Scan QR code'} kind="secondary" tall={false} onPress={() => void (scanningQr ? stopQr() : scanQr())} />
      </View>
      <AppText size={14} color={c.muted} style={{ textAlign: 'center' }}>or type the details</AppText>
      <Field label="Server address" value={server} onChangeText={setServer} autoCapitalize="none" keyboardType="url" placeholder="Address shown in the web admin" />
      <Field big label="One-time code" value={code} onChangeText={(t) => setCode(t.toUpperCase())} autoCapitalize="characters" placeholder="ABC-123" />
      <Card style={{ flexDirection: 'row', gap: 10 }}>
        <Icon name="shield" size={20} color={c.primary} />
        <AppText size={13} color={c.muted} style={{ flex: 1 }}>This handheld{serial ? ` (ID ${serial})` : ''} creates its own security key. The private key never leaves the device.</AppText>
      </Card>
      {error ? <AppText size={14} weight={600} color={c.dangerText}>{error}</AppText> : null}
      <View style={{ flex: 1 }} />
      <Button label="Continue" busy={busy} disabled={!server.trim() || !code.trim() || !serial} onPress={submit} />
      <CoreNinePartnerBadge variant="light" style={{ marginTop: 12 }} />
      <CameraQrScannerModal
        visible={cameraOpen}
        title="Scan Enrolment QR"
        subtitle="Point your camera at the QR code on ASSET LITE Web"
        onClose={() => setCameraOpen(false)}
        onScan={(raw) => {
          setCameraOpen(false);
          if (!applyQrPayload(raw)) {
            setError('Could not read enrolment details from that QR code.');
          }
        }}
      />
    </StartFrame>
  );
}
