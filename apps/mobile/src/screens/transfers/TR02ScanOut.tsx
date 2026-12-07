import { TransferScanScreen } from './TransferScanScreen';

/** TR-02: Scan out (dispatch) a transfer from this branch. */
export function TR02ScanOut() {
  return <TransferScanScreen mode="dispatch" routeId="TR-02" />;
}
