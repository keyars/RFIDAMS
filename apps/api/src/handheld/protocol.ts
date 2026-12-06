import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';

/**
 * How a handheld proves a request is its own (docs/HANDHELD-API.md). Shared by the server,
 * the simulator and the tests, so there is one definition of what gets signed.
 */

export const CLOCK_WINDOW_MS = 5 * 60_000;

/** SHA-256 of the exact bytes sent; the empty string for a request without a body. */
export const bodyHash = (body: Buffer | string) => createHash('sha256').update(body).digest('hex');

export const signingString = (method: string, url: string, time: string, nonce: string, body: Buffer | string) =>
  [method.toUpperCase(), url, time, nonce, bodyHash(body)].join('\n');

export interface DeviceKeys {
  publicKeyPem: string;
  privateKeyPem: string;
}

/** The handheld makes an EC P-256 pair in its keystore; the private half never leaves it. */
export function createDeviceKeys(): DeviceKeys {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(), privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
}

export function signedHeaders(privateKeyPem: string, method: string, url: string, body: Buffer | string = '', at = Date.now()): Record<string, string> {
  const time = String(at);
  const nonce = randomBytes(16).toString('base64url');
  return {
    'x-device-time': time,
    'x-device-nonce': nonce,
    'x-device-signature': sign('sha256', Buffer.from(signingString(method, url, time, nonce, body)), privateKeyPem).toString('base64'),
  };
}

/** EC P-256 or RSA 2048+, as an SPKI PEM. Anything else is refused. */
export function readPublicKey(pem: string) {
  try {
    const key = createPublicKey(pem);
    const d = key.asymmetricKeyDetails;
    if (key.asymmetricKeyType === 'ec' && d?.namedCurve === 'prime256v1') return key;
    if (key.asymmetricKeyType === 'rsa' && (d?.modulusLength ?? 0) >= 2048) return key;
  } catch {
    return null;
  }
  return null;
}

export function verifySignature(publicKeyPem: string, text: string, signatureB64: string): boolean {
  const key = readPublicKey(publicKeyPem);
  if (!key) return false;
  try {
    return verify('sha256', Buffer.from(text), key, Buffer.from(signatureB64, 'base64'));
  } catch {
    return false;
  }
}
