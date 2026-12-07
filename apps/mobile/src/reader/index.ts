import { Alert, NativeEventEmitter, NativeModules } from 'react-native';
import { ChainwayReader, type NativeReader } from './ChainwayReader';
import { noScannerReader } from './NoScannerReader';
import type { ReaderDriver } from './types';

/**
 * The single place that decides which reader is used: the Chainway driver when its native module is on the device,
 * the no-scanner driver everywhere else (iOS, emulators, ordinary phones).
 */
function pick(): ReaderDriver {
  const native = NativeModules.RfidHalModule as NativeReader | undefined;
  if (!native) return noScannerReader;
  const emitter = new NativeEventEmitter(NativeModules.RfidHalModule);
  return new ChainwayReader(native, { addListener: (e, fn) => emitter.addListener(e, fn) });
}
export const reader: ReaderDriver = pick();

export const NO_SCANNER_MESSAGE = 'No scanner integrated';

/** Call before anything that needs the scanner. Returns true when it is safe to continue. */
export function requireScanner(): boolean {
  if (reader.integrated) return true;
  Alert.alert(NO_SCANNER_MESSAGE, 'This device has no RFID scanner, so scanning is not available here.');
  return false;
}
