/** Pure parts of request signing (no native code), so they can be tested.  */
export const NONCE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

export function makeNonce(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += NONCE_CHARS[b % NONCE_CHARS.length];
  return out;
}

/** The five lines joined with a newline. */
export function signingString(method: string, pathAndQuery: string, time: string, nonce: string, bodySha256Hex: string): string {
  return [method.toUpperCase(), pathAndQuery, time, nonce, bodySha256Hex].join('\n');
}

