import { TransferScanScreen } from './TransferScanScreen';

/** TR-03: Scan in (receive) an incoming transfer into a location in this branch. */
export function TR03ScanIn() {
  return <TransferScanScreen mode="receive" routeId="TR-03" />;
}
