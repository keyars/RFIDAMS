import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

/**
 * Builds a small APK signed with scheme v2, for tests and for trying the release screens.
 * It is not an installable app: it holds only a manifest with a version.
 */

const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};
const u16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const u64 = (n: number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const lp = (...x: Buffer[]) => {
  const body = Buffer.concat(x);
  return Buffer.concat([u32(body.length), body]);
};

// ---- Just enough DER for a self-signed certificate ----
function der(tag: number, ...x: Buffer[]) {
  const body = Buffer.concat(x);
  const len = body.length < 128 ? Buffer.from([body.length]) : body.length < 256 ? Buffer.from([0x81, body.length]) : Buffer.from([0x82, body.length >> 8, body.length & 255]);
  return Buffer.concat([Buffer.from([tag]), len, body]);
}
const ECDSA_SHA256 = der(0x30, der(0x06, Buffer.from('2a8648ce3d040302', 'hex')));
const name = (cn: string) => der(0x30, der(0x31, der(0x30, der(0x06, Buffer.from('550403', 'hex')), der(0x0c, Buffer.from(cn)))));

export interface SigningKey {
  privateKey: KeyObject;
  publicKey: Buffer;
  certificate: Buffer;
  certSha256: string;
}

export function createSigningKey(commonName = 'RFIDAMS test release key'): SigningKey {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const tbs = der(0x30, der(0x02, Buffer.from([1])), ECDSA_SHA256, name(commonName), der(0x30, der(0x17, Buffer.from('250101000000Z')), der(0x17, Buffer.from('450101000000Z'))), name(commonName), spki);
  const certificate = der(0x30, tbs, ECDSA_SHA256, der(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey)));
  return { privateKey, publicKey: spki, certificate, certSha256: createHash('sha256').update(certificate).digest('hex') };
}

/** Android binary XML for <manifest package versionCode versionName/>. */
function manifest(packageName: string, versionName: string, versionCode: number) {
  const strings = ['versionCode', 'versionName', 'package', 'manifest', packageName, versionName];
  const encoded = strings.map((s) => Buffer.concat([u16(s.length), Buffer.from(s, 'utf16le'), u16(0)]));
  const offsets: Buffer[] = [];
  let at = 0;
  for (const e of encoded) {
    offsets.push(u32(at));
    at += e.length;
  }
  let data = Buffer.concat(encoded);
  if (data.length % 4) data = Buffer.concat([data, Buffer.alloc(4 - (data.length % 4))]);
  const header = 28;
  const pool = Buffer.concat([u16(0x0001), u16(header), u32(header + strings.length * 4 + data.length), u32(strings.length), u32(0), u32(0), u32(header + strings.length * 4), u32(0), ...offsets, data]);
  const resources = Buffer.concat([u16(0x0180), u16(8), u32(16), u32(0x0101021b), u32(0x0101021c)]);
  const attr = (nameIdx: number, raw: number, type: number, value: number) => Buffer.concat([u32(0xffffffff), u32(nameIdx), u32(raw), u16(8), Buffer.from([0, type]), u32(value)]);
  const attrs = Buffer.concat([attr(0, 0xffffffff, 0x10, versionCode), attr(1, 5, 0x03, 5), attr(2, 4, 0x03, 4)]);
  const start = Buffer.concat([u16(0x0102), u16(16), u32(36 + attrs.length), u32(1), u32(0xffffffff), u32(0xffffffff), u32(3), u16(20), u16(20), u16(3), u16(0), u16(0), u16(0), attrs]);
  const body = Buffer.concat([pool, resources, start]);
  return Buffer.concat([u16(0x0003), u16(8), u32(8 + body.length), body]);
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b: Buffer) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** An uncompressed zip: entries, central directory, end record. */
function zip(files: Array<{ name: string; data: Buffer }>) {
  const entries: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const n = Buffer.from(f.name);
    const common = [u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc32(f.data)), u32(f.data.length), u32(f.data.length), u16(n.length), u16(0)];
    const local = Buffer.concat([u32(0x04034b50), ...common, n, f.data]);
    central.push(Buffer.concat([u32(0x02014b50), u16(20), ...common, u16(0), u16(0), u16(0), u32(0), u32(offset), n]));
    entries.push(local);
    offset += local.length;
  }
  return { entries: Buffer.concat(entries), central: Buffer.concat(central), count: files.length };
}

const endRecord = (count: number, cdSize: number, cdOffset: number) => Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(count), u16(count), u32(cdSize), u32(cdOffset), u16(0)]);

function digest(sections: Buffer[]) {
  const chunks: Buffer[] = [];
  for (const s of sections) {
    for (let at = 0; at < s.length; at += 1024 * 1024) {
      const c = s.subarray(at, at + 1024 * 1024);
      chunks.push(createHash('sha256').update(Buffer.concat([Buffer.from([0xa5]), u32(c.length)])).update(c).digest());
    }
  }
  return createHash('sha256').update(Buffer.concat([Buffer.from([0x5a]), u32(chunks.length)])).update(Buffer.concat(chunks)).digest();
}

export function buildTestApk(key: SigningKey, versionName: string, versionCode: number, payloadBytes = 2048, packageName = 'com.example.rfidams.handheld') {
  const z = zip([
    { name: 'AndroidManifest.xml', data: manifest(packageName, versionName, versionCode) },
    { name: 'classes.dex', data: Buffer.alloc(payloadBytes, 7) },
  ]);
  const unsignedEnd = endRecord(z.count, z.central.length, z.entries.length);
  const ALG = 0x0201;
  const signedData = Buffer.concat([lp(lp(u32(ALG), lp(digest([z.entries, z.central, unsignedEnd])))), lp(lp(key.certificate)), lp()]);
  const signature = sign('sha256', signedData, key.privateKey);
  const signer = Buffer.concat([lp(signedData), lp(lp(u32(ALG), lp(signature))), lp(key.publicKey)]);
  const value = lp(lp(signer));
  const pair = Buffer.concat([u64(4 + value.length), u32(0x7109871a), value]);
  const size = pair.length + 24;
  const block = Buffer.concat([u64(size), pair, u64(size), Buffer.from('APK Sig Block 42')]);
  return Buffer.concat([z.entries, block, z.central, endRecord(z.count, z.central.length, z.entries.length + block.length)]);
}
