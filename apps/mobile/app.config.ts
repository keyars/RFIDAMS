import type { ConfigContext, ExpoConfig } from 'expo/config';

// Must be at or above the company's minimum allowed version (Devices > App releases).
const VERSION = '2.5.3';
// Same scheme as src/device/version.ts (the config cannot import from src): 2.4.1 -> 20401
const versionCodeOf = (v: string) => { const [a = 0, b = 0, c = 0] = v.split('.').map((n) => parseInt(n, 10) || 0); return a * 10000 + b * 100 + c; };

// Nothing about the server is fixed here: the address comes from the enrolment QR.
export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'ASSET LITE',
  slug: 'rfidams-mobile',
  icon: './assets/icon.png',
  version: VERSION,
  scheme: 'rfidams',
  platforms: ['android', 'ios'],
  orientation: 'portrait',
  userInterfaceStyle: 'light',
  android: { package: 'com.rfidams.handheld', versionCode: versionCodeOf(VERSION) },
  ios: { bundleIdentifier: 'com.rfidams.handheld', buildNumber: String(versionCodeOf(VERSION)), supportsTablet: false },
  plugins: ['expo-dev-client', 'expo-secure-store', 'expo-font', ['expo-sqlite', { useSQLCipher: true }],
    ['expo-image-picker', { photosPermission: 'Choose a photo of the problem to attach to the report.', cameraPermission: 'Take a photo of the problem to attach to the report.' }],
    ['expo-camera', { cameraPermission: 'Allow ASSET LITE to use the camera to scan QR codes and barcodes.' }],
  ],
});
