import * as Application from 'expo-application';
import * as Device from 'expo-device';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { versionCodeOf } from './version';

/** Facts about this handheld sent at enrolment. The Chainway reader's own serial replaces `serial` in P2. */
export async function deviceFacts() {
  const raw = Platform.OS === 'android' ? Application.getAndroidId() : await Application.getIosIdForVendorAsync();
  const serial = (raw ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 40);
  const model = (Device.modelName ?? Platform.OS).replace(/[^A-Za-z0-9 -]/g, '').trim().slice(0, 20) || Platform.OS;
  const version = (Constants.expoConfig?.version ?? '0.0.0').slice(0, 20);
  return {
    serialNumber: serial,
    model,
    osVersion: `${Platform.OS === 'ios' ? 'iOS' : 'Android'} ${Platform.Version}`.slice(0, 40),
    appVersion: version,
    appVersionCode: Math.max(1, versionCodeOf(version)),
  };
}
