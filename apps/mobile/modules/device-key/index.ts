import { requireOptionalNativeModule } from 'expo-modules-core';

export type Integrity = { rooted: boolean; debuggable: boolean; signingCertSha256: string | null; osVersion: string; model: string };

type Native = {
  generate(alias: string): Promise<{ publicKeyPem: string; hardwareBacked: boolean }>;
  exists(alias: string): Promise<boolean>;
  sign(alias: string, message: string): Promise<string>;
  remove(alias: string): Promise<void>;
  integrity(): Promise<Integrity>;
};

const native = requireOptionalNativeModule<Native>('DeviceKey');

/** False when the installed app was built before this module existed (needs a rebuild). */
export const deviceKeyAvailable = native !== null;

export const DeviceKey: Native = native ?? new Proxy({} as Native, {
  get: () => () => Promise.reject(new Error('The device key module is not in this build. Rebuild the app.')),
});
