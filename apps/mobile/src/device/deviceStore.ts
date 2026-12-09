import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';
import type { DeviceSettings } from '../api/handheld';

/** Everything the handheld remembers about itself. Nothing here has a default taken from a design. */
export type RecentUser = { loginId: string; name: string };
export type DeviceData = {
  server: string | null;
  deviceId: string | null;
  deviceName: string | null;
  serial: string | null;
  branchName: string | null;
  requestedAt: string | null;
  status: string | null;
  recentUsers: RecentUser[];
  lastLoginId: string | null;
  token: string | null;
  tokenExpiresAt: number | null;
  user: { name: string; role: string; permissions: string[] } | null;
  pinMustChange: boolean;
  settings: DeviceSettings | null;
  /** The one branch the person chose for this session (S-06). Cleared on sign-out. */
  workingBranch: { id: string; name: string } | null;
  /** Last time the server answered. Drives the offline limit (S-07 C). */
  lastContactAt: number | null;
  /** Why an admin disabled this handheld, as the server reported it. */
  disabledReason: string | null;
  /** The newest allowed version and the offered release, from the last status report. */
  versionInfo: { minVersionName: string | null; offerId?: string | null; offerName: string | null; offerBytes: number | null; offerSha256?: string | null } | null;
};

const empty: DeviceData = {
  server: null, deviceId: null, deviceName: null, serial: null, branchName: null, requestedAt: null, status: null,
  recentUsers: [], lastLoginId: null, token: null, tokenExpiresAt: null, user: null, pinMustChange: false, settings: null, workingBranch: null,
  lastContactAt: null, disabledReason: null, versionInfo: null,
};

const KEY = 'rfidams.device.v1';

type Store = DeviceData & { loaded: boolean; load: () => Promise<void>; update: (p: Partial<DeviceData>) => Promise<void>; signedOut: () => Promise<void>; reset: () => Promise<void> };

const persist = (d: DeviceData) => SecureStore.setItemAsync(KEY, JSON.stringify(d));
const pick = (s: Store): DeviceData => ({
  server: s.server, deviceId: s.deviceId, deviceName: s.deviceName, serial: s.serial, branchName: s.branchName, requestedAt: s.requestedAt,
  status: s.status, recentUsers: s.recentUsers, lastLoginId: s.lastLoginId, token: s.token, tokenExpiresAt: s.tokenExpiresAt, user: s.user,
  pinMustChange: s.pinMustChange, settings: s.settings, workingBranch: s.workingBranch,
  lastContactAt: s.lastContactAt, disabledReason: s.disabledReason, versionInfo: s.versionInfo,
});

export const useDevice = create<Store>((set, get) => ({
  ...empty,
  loaded: false,
  load: async () => {
    const raw = await SecureStore.getItemAsync(KEY);
    const data: DeviceData = raw ? { ...empty, ...JSON.parse(raw) } : { ...empty };
    const envUrl = process.env.EXPO_PUBLIC_API_URL?.trim();
    if (envUrl && data.server && data.server !== envUrl) {
      data.server = envUrl;
      await persist(data);
    }
    set({ ...data, loaded: true });
  },
  update: async (p) => { set(p); await persist(pick(get())); },
  /** Ends the person's session but keeps the handheld's identity and the recent-users list. */
  signedOut: async () => { set({ token: null, tokenExpiresAt: null, user: null, pinMustChange: false, workingBranch: null }); await persist(pick(get())); },
  /** Forgets this handheld entirely (different code, or after a wipe). */
  reset: async () => { set({ ...empty }); await SecureStore.deleteItemAsync(KEY); },
}));
