import { useEffect, useRef } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from './AppText';
import { Button } from './Button';

type Props = {
  visible: boolean;
  title?: string;
  subtitle?: string;
  onScan: (data: string) => void;
  onClose: () => void;
};

/**
 * Native Camera QR & Barcode scanner modal used automatically on iPhone and
 * any Android phone that does not have an integrated Chainway hardware scanner.
 */
export function CameraQrScannerModal({
  visible,
  title = 'Scan QR Code',
  subtitle = 'Point your camera at the QR code or barcode',
  onScan,
  onClose,
}: Props) {
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const lockedRef = useRef(false);

  useEffect(() => {
    if (visible) {
      lockedRef.current = false;
      if (permission && !permission.granted && permission.canAskAgain) {
        void requestPermission();
      }
    }
  }, [visible, permission, requestPermission]);

  if (!visible) return null;

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={styles.root}>
        {permission?.granted ? (
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{
              barcodeTypes: ['qr', 'code128', 'code39', 'ean13', 'ean8', 'pdf417', 'datamatrix'],
            }}
            onBarcodeScanned={(res) => {
              if (lockedRef.current) return;
              const val = res?.data?.trim();
              if (!val) return;
              lockedRef.current = true;
              onScan(val);
            }}
          />
        ) : (
          <View style={styles.permBox}>
            <AppText size={18} weight={700} color="#FFFFFF" style={{ textAlign: 'center', marginBottom: 8 }}>
              Camera access required
            </AppText>
            <AppText size={14} color="#CBD5E1" style={{ textAlign: 'center', marginBottom: 20 }}>
              Allow camera access so ASSET LITE can scan QR codes and barcodes on this device.
            </AppText>
            <Button label="Allow Camera" kind="primary" onPress={() => void requestPermission()} />
          </View>
        )}

        {/* Top header overlay */}
        <View style={[styles.topBar, { paddingTop: insets.top + 12 }]}>
          <View style={{ flex: 1 }}>
            <AppText size={17} weight={700} color="#FFFFFF">{title}</AppText>
            <AppText size={13} color="#CBD5E1">{subtitle}</AppText>
          </View>
          <Pressable onPress={onClose} style={styles.closeBtn} accessibilityRole="button" accessibilityLabel="Close camera scanner">
            <AppText size={14} weight={700} color="#FFFFFF">Close</AppText>
          </Pressable>
        </View>

        {/* Center viewfinder frame */}
        {permission?.granted && (
          <View pointerEvents="none" style={styles.finderWrap}>
            <View style={styles.finderBox} />
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#050E14' },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 18,
    paddingBottom: 14,
    backgroundColor: 'rgba(5, 14, 20, 0.72)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  closeBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  finderWrap: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  finderBox: {
    width: 248,
    height: 248,
    borderRadius: 20,
    borderWidth: 3,
    borderColor: '#5BE3CE',
    backgroundColor: 'rgba(91, 227, 206, 0.05)',
  },
  permBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
});
