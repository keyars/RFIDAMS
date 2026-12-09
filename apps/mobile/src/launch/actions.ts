import { DeviceKey } from '../../modules/device-key';
import { KEY_ALIAS } from '../api/protocol';
import { heartbeat, wipeConfirm, type UpdateOffer } from '../api/handheld';
import { ApiError } from '../api/client';
import { useDevice } from '../device/deviceStore';
import { deviceFacts } from '../device/identity';
import { launchRoute, type LaunchFacts } from './route';
import { offlineExpired } from './offline';
import { useShell } from '../state/shellStore';
import { eraseDb } from '../data/db/open';
import { useSync } from '../sync/syncStore';

export type BlockedState = 'pinLocked' | 'disabled' | 'offlineLimit' | 'update' | 'wipe' | 'unsafe';
export type Go = { name: string; params?: Record<string, unknown> };

export async function currentFacts(unsafe: boolean): Promise<LaunchFacts> {
  const d = useDevice.getState();
  const hasKey = await DeviceKey.exists(KEY_ALIAS).catch(() => false);
  const live = d.token !== null && (d.tokenExpiresAt ?? 0) > Date.now();
  return { unsafe, hasKey, deviceId: d.deviceId, status: d.status, signedIn: live && d.user !== null, pinMustChange: d.pinMustChange, branchChosen: d.workingBranch !== null, offlineExpired: offlineExpired(d.lastContactAt, d.settings?.offlineLimitHours, Date.now()) };
}

/** Where to go from a set of facts. Blocked screens carry the reason. */
export function destination(f: LaunchFacts, reason?: BlockedState): Go {
  const r = launchRoute(f);
  if (r === 'MAIN') return { name: 'Main' };
  if (r === 'S-07') return { name: 'S-07', params: { state: reason ?? (f.unsafe ? 'unsafe' : f.offlineExpired && f.status === 'active' ? 'offlineLimit' : 'disabled') } };
  return { name: r };
}

/** Asks the server how this handheld stands. Offline is fine: the last known state is kept. */
export async function refreshStatus(): Promise<{ blocked?: BlockedState; online: boolean }> {
  const d = useDevice.getState();
  if (!d.server || !d.deviceId) return { online: true };
  const facts = await deviceFacts();
  try {
    const hb = await heartbeat({ server: d.server, deviceId: d.deviceId }, {
      pendingUploads: 0, appVersion: facts.appVersion, appVersionCode: facts.appVersionCode, osVersion: facts.osVersion,
      readerConnected: false, network: 'wifi', ...(d.settings ? { settingsVersion: d.settings.version } : {}),
    });
    useShell.getState().patch({ online: true });
    const offer = hb.update as UpdateOffer | null | undefined;
    await useDevice.getState().update({
      lastContactAt: Date.now(),
      disabledReason: hb.status === 'active' ? null : hb.reason ?? null,
      versionInfo: {
        minVersionName: hb.minVersionName ?? null,
        offerId: offer?.releaseId ?? null,
        offerName: offer?.versionName ?? null,
        offerBytes: offer?.sizeBytes ?? null,
        offerSha256: offer?.sha256 ?? null,
      },
    });
    if (hb.wipe) return { blocked: 'wipe', online: true };
    if (hb.status !== 'active' && hb.status !== d.status) await useDevice.getState().update({ status: hb.status });
    if (hb.status === 'disabled' || hb.status === 'wiped') {
      return { blocked: hb.status === 'wiped' ? 'wipe' : 'disabled', online: true };
    }
    if (hb.settings) await useDevice.getState().update({ settings: hb.settings });
    if (hb.mustUpdate) return { blocked: 'update', online: true };
    return { online: true };
  } catch (e) {
    if (e instanceof ApiError && e.status === 426) return { blocked: 'update', online: true };
    if (e instanceof ApiError && e.status === 403) {
      await useDevice.getState().update({ status: 'disabled', disabledReason: e.message || null });
      return { blocked: 'disabled', online: true };
    }
    if (e instanceof ApiError && e.network) useShell.getState().patch({ online: false });
    return { online: !(e instanceof ApiError && e.network) };
  }
}

/** Erases this handheld's data and key after the server asked for a wipe (HANDHELD-API.md section 5). */
export const WIPE_STEPS = ['Telling the server', 'Secure key', 'Local database', 'Saved settings'] as const;
export async function performWipe(onStep?: (done: number, total: number, label: string) => void): Promise<void> {
  const d = useDevice.getState();
  const total = WIPE_STEPS.length;
  onStep?.(0, total, WIPE_STEPS[0]);
  if (d.server && d.deviceId) await wipeConfirm({ server: d.server, deviceId: d.deviceId }).catch(() => {});
  onStep?.(1, total, WIPE_STEPS[1]);
  await DeviceKey.remove(KEY_ALIAS).catch(() => {});
  onStep?.(2, total, WIPE_STEPS[2]);
  await eraseDb();
  useSync.getState().reset();
  onStep?.(3, total, WIPE_STEPS[3]);
  await useDevice.getState().reset();
  onStep?.(total, total, 'Done');
}
