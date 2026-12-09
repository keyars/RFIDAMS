import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import { cleanServer } from './client';
import { reportInstallResult } from './handheld';
import { signedHeaders } from './protocol';

export type DownloadProgress = {
  progress: number;
  receivedBytes: number;
  totalBytes: number;
};

/**
 * Downloads a signed APK release from the server to app cache, verifies its SHA-256,
 * and launches the Android Package Installer.
 */
export async function downloadAndInstallRelease(
  ctx: { server: string; deviceId: string },
  release: { releaseId: string; sha256?: string | null },
  onProgress?: (p: DownloadProgress) => void,
): Promise<void> {
  if (Platform.OS !== 'android') {
    throw new Error('Over-the-air APK install is only supported on Android handhelds.');
  }
  const mod = NativeModules.RfidHalModule;
  if (!mod?.downloadAndInstallApk) {
    throw new Error('This build does not include the native APK installer. Install the latest APK once to enable over-the-air updates.');
  }

  const path = `/api/handheld/releases/${encodeURIComponent(release.releaseId)}/download`;
  const url = `${cleanServer(ctx.server)}${path}`;
  const headers = await signedHeaders('GET', path, '', ctx.deviceId);

  const emitter = new NativeEventEmitter(mod);
  const sub = emitter.addListener('RfidHalUpdateProgress', (ev: DownloadProgress) => {
    if (onProgress && ev) onProgress(ev);
  });

  try {
    await mod.downloadAndInstallApk(url, headers, release.sha256 ?? null);
    void reportInstallResult(ctx, release.releaseId, true).catch(() => {});
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/Allow from this source/i.test(msg)) {
      void reportInstallResult(ctx, release.releaseId, false, msg.slice(0, 280)).catch(() => {});
    }
    throw err;
  } finally {
    sub.remove();
  }
}
