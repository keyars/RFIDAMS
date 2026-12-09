import { handheldCall } from './client';

export type EnrolReply = { deviceId: string; name: string; status: string };
export type EnrolStatus = { name: string; branch: string | null; status: 'pending_approval' | 'active' | 'disabled' | 'wiped' | string };
export type DeviceSettings = { version: number; rfidPowerDbm: number; gen2Session: string; scanMode: string; autoLockMinutes: number; allowedBranchIds: string[]; offlineLimitHours: number; weakReadDbm?: number };
export type SignInReply = {
  token: string; expiresInSeconds: number; user: { name: string; role: string; permissions: string[] }; pinMustChange: boolean; settings: DeviceSettings;
};
export type Heartbeat = { status: string; reason?: string; wipe: boolean; settings?: DeviceSettings; update?: unknown; minVersionName?: string; mustUpdate?: boolean };
export type UpdateOffer = { releaseId?: string; versionName?: string; versionCode?: number; sizeBytes?: number; sha256?: string; whatsNew?: string | null };

type Ctx = { server: string; deviceId: string | null };

export const enrol = (server: string, body: Record<string, unknown>) => handheldCall<EnrolReply>('POST', 'enrol', { server, deviceId: null, body });
export const enrolStatus = (c: Ctx) => handheldCall<EnrolStatus>('GET', 'enrol/status', c);
export const signIn = (c: Ctx, loginId: string, pin: string) => handheldCall<SignInReply>('POST', 'sign-in', { ...c, body: { loginId, pin } });
export const changePin = (c: Ctx, token: string, currentPin: string, newPin: string) => handheldCall<{ ok: boolean }>('POST', 'pin/change', { ...c, token, body: { currentPin, newPin } });
export const signOut = (c: Ctx, token: string) => handheldCall<unknown>('POST', 'sign-out', { ...c, token, body: {} });
export const heartbeat = (c: Ctx, body: Record<string, unknown>) => handheldCall<Heartbeat>('POST', 'heartbeat', { ...c, body });
export const wipeConfirm = (c: Ctx) => handheldCall<unknown>('POST', 'wipe/confirm', { ...c, body: {} });
export const reportInstallResult = (c: Ctx, releaseId: string, ok: boolean, reason?: string) =>
  handheldCall<{ ok: boolean }>('POST', `releases/${encodeURIComponent(releaseId)}/result`, { ...c, body: { ok, ...(reason ? { reason } : {}) } });

export type BranchChoice = { id: string; code: string; name: string; tasksToday: number; taskLocations: number; assets: number };
export const branches = (c: Ctx, token: string) => handheldCall<{ deviceBranchId: string | null; branches: BranchChoice[] }>('GET', 'branches', { ...c, token });
