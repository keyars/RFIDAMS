import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { Platform } from 'react-native';

/**
 * Development builds only: values that prefill the enrol and sign-in screens so a test run needs no typing.
 * They come from apps/mobile/.env.local (written by `npm run dev:enrol-code` in apps/api) and from the machine
 * running Metro, never from the code. Release builds get nothing.
 */
export function devDefaults(): { server?: string; code?: string; login?: string; pin?: string } {
  if (!__DEV__) return {};
  const port = process.env.EXPO_PUBLIC_API_PORT;
  let server: string | undefined;
  if (port) {
    // A simulator or emulator reaches the computer by a special name; a real phone uses the computer's address Metro runs on.
    const metroHost = Constants.expoConfig?.hostUri?.split(':')[0];
    const host = Device.isDevice ? metroHost : Platform.OS === 'android' ? '10.0.2.2' : 'localhost';
    if (host) server = `http://${host}:${port}`;
  }
  return { server, code: process.env.EXPO_PUBLIC_DEV_ENROL_CODE, login: process.env.EXPO_PUBLIC_DEV_LOGIN, pin: process.env.EXPO_PUBLIC_DEV_PIN };
}
