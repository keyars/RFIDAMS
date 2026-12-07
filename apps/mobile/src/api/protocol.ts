import * as Crypto from 'expo-crypto';
import { DeviceKey } from '../../modules/device-key';
import { makeNonce, signingString } from './signing';

/** Request signing, exactly as HANDHELD-API.md section 1. */
export const KEY_ALIAS = 'rfidams.device';

export async function sha256Hex(text: string): Promise<string> {
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, text, { encoding: Crypto.CryptoEncoding.HEX });
}

export async function signedHeaders(method: string, pathAndQuery: string, body: string, deviceId: string | null): Promise<Record<string, string>> {
  const time = String(Date.now());
  const nonce = makeNonce(Crypto.getRandomBytes(24));
  const signature = await DeviceKey.sign(KEY_ALIAS, signingString(method, pathAndQuery, time, nonce, await sha256Hex(body)));
  const headers: Record<string, string> = { 'x-device-time': time, 'x-device-nonce': nonce, 'x-device-signature': signature };
  if (deviceId) headers['x-device-id'] = deviceId;
  return headers;
}
