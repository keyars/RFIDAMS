import { constants, createHash, createPublicKey, verify, X509Certificate, type VerifyKeyObjectInput, type VerifyPublicKeyInput } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import { AuditHttpError } from './audit-engine.js';

/**
 * Checks an Android package the way Android does for APK Signature Scheme v2/v3:
 * the signature over the signed block, then the digest of the whole file against it.
 * Version name and code are read from the manifest inside the package.
 * https://source.android.com/docs/security/features/apksigning/v2
 */

export interface ApkInfo {
  versionName: string;
  versionCode: number;
  packageName: string;
  /** SHA-256 of the signing certificate, lower-case hex. */
  certSha256: string;
  /** SHA-256 of the whole file; handhelds check it before installing. */
  sha256: string;
  size: number;
  scheme: 'v2' | 'v3';
}

const bad = (why: string) => new AuditHttpError(422, why);
const CHUNK = 1024 * 1024;
const MAGIC = 'APK Sig Block 42';
const SCHEMES = [
  { id: 0xf05368c0, name: 'v3' as const },
  { id: 0x7109871a, name: 'v2' as const },
];

type Alg = { hash: 'sha256' | 'sha512'; padding?: number; ec?: boolean };
const ALGORITHMS: Record<number, Alg> = {
  0x0101: { hash: 'sha256', padding: constants.RSA_PKCS1_PSS_PADDING },
  0x0102: { hash: 'sha512', padding: constants.RSA_PKCS1_PSS_PADDING },
  0x0103: { hash: 'sha256', padding: constants.RSA_PKCS1_PADDING },
  0x0104: { hash: 'sha512', padding: constants.RSA_PKCS1_PADDING },
  0x0201: { hash: 'sha256', ec: true },
  0x0202: { hash: 'sha512', ec: true },
};

async function readAt(f: FileHandle, offset: number, length: number): Promise<Buffer> {
  if (offset < 0 || length < 0) throw bad('The file is not a valid APK.');
  const buf = Buffer.alloc(length);
  const { bytesRead } = await f.read(buf, 0, length, offset);
  if (bytesRead !== length) throw bad('The file is not a valid APK.');
  return buf;
}

/** Splits a run of uint32-length-prefixed values. */
function parts(buf: Buffer): Buffer[] {
  const out: Buffer[] = [];
  for (let at = 0; at < buf.length; ) {
    if (at + 4 > buf.length) throw bad('The signing block is damaged.');
    const len = buf.readUInt32LE(at);
    if (at + 4 + len > buf.length) throw bad('The signing block is damaged.');
    out.push(buf.subarray(at + 4, at + 4 + len));
    at += 4 + len;
  }
  return out;
}

/** The first `count` length-prefixed fields of a structure; anything after them is ignored. */
function fields(buf: Buffer, count: number): Buffer[] {
  const out: Buffer[] = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + 4 > buf.length) throw bad('The signing block is damaged.');
    const len = buf.readUInt32LE(at);
    if (at + 4 + len > buf.length) throw bad('The signing block is damaged.');
    out.push(buf.subarray(at + 4, at + 4 + len));
    at += 4 + len;
  }
  return out;
}

interface ZipLayout {
  size: number;
  eocd: Buffer;
  eocdOffset: number;
  cdOffset: number;
  cdSize: number;
}

async function layout(f: FileHandle): Promise<ZipLayout> {
  const size = (await f.stat()).size;
  const tail = await readAt(f, Math.max(0, size - 65_557), Math.min(size, 65_557));
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50 && tail.readUInt16LE(i + 20) === tail.length - i - 22) {
      const eocd = tail.subarray(i);
      const eocdOffset = size - eocd.length;
      const cdSize = eocd.readUInt32LE(12);
      const cdOffset = eocd.readUInt32LE(16);
      if (cdOffset === 0xffffffff || cdOffset + cdSize !== eocdOffset) throw bad('This APK layout is not supported.');
      return { size, eocd, eocdOffset, cdOffset, cdSize };
    }
  }
  throw bad('The file is not a valid APK.');
}

async function signingBlock(f: FileHandle, zip: ZipLayout) {
  if (zip.cdOffset < 32) throw bad('The APK is not signed with signature scheme v2 or v3.');
  const footer = await readAt(f, zip.cdOffset - 24, 24);
  if (footer.toString('ascii', 8) !== MAGIC) throw bad('The APK is not signed with signature scheme v2 or v3.');
  const blockSize = Number(footer.readBigUInt64LE(0));
  const start = zip.cdOffset - blockSize - 8;
  if (blockSize < 24 || blockSize > 16 * CHUNK || start < 0) throw bad('The signing block is damaged.');
  const block = await readAt(f, start, blockSize + 8);
  if (Number(block.readBigUInt64LE(0)) !== blockSize) throw bad('The signing block is damaged.');
  const pairs = new Map<number, Buffer>();
  for (let at = 8; at < block.length - 24; ) {
    const len = Number(block.readBigUInt64LE(at));
    if (len < 4 || at + 8 + len > block.length - 24) throw bad('The signing block is damaged.');
    pairs.set(block.readUInt32LE(at + 8), block.subarray(at + 12, at + 8 + len));
    at += 8 + len;
  }
  return { start, pairs };
}

/** Android's chunked digest over: the zip entries, the central directory, and the end record. */
async function contentDigest(f: FileHandle, zip: ZipLayout, blockStart: number, hash: 'sha256' | 'sha512'): Promise<Buffer> {
  // The end record is digested as if the central directory started where the signing block does
  const eocd = Buffer.from(zip.eocd);
  eocd.writeUInt32LE(blockStart, 16);
  const digests: Buffer[] = [];
  const add = (chunk: Buffer) => {
    const prefix = Buffer.alloc(5);
    prefix[0] = 0xa5;
    prefix.writeUInt32LE(chunk.length, 1);
    digests.push(createHash(hash).update(prefix).update(chunk).digest());
  };
  for (const [from, to] of [[0, blockStart], [zip.cdOffset, zip.eocdOffset]]) {
    for (let at = from; at < to; at += CHUNK) add(await readAt(f, at, Math.min(CHUNK, to - at)));
  }
  for (let at = 0; at < eocd.length; at += CHUNK) add(eocd.subarray(at, at + CHUNK));
  const head = Buffer.alloc(5);
  head[0] = 0x5a;
  head.writeUInt32LE(digests.length, 1);
  return createHash(hash).update(head).update(Buffer.concat(digests)).digest();
}

async function verifySigner(f: FileHandle, zip: ZipLayout, blockStart: number, signer: Buffer, scheme: 'v2' | 'v3'): Promise<string> {
  // v2: signed data, signatures, public key. v3 has two uint32 SDK limits after the signed data.
  const [signedData] = fields(signer, 1);
  let rest = signer.subarray(4 + signedData.length);
  if (scheme === 'v3') rest = rest.subarray(8);
  const [signatures, publicKey] = fields(rest, 2);

  const offered = parts(signatures).map((s) => ({ id: s.readUInt32LE(0), value: fields(s.subarray(4), 1)[0] }));
  const chosen = offered.filter((s) => ALGORITHMS[s.id]).sort((a, b) => b.id - a.id)[0];
  if (!chosen) throw bad('The APK uses a signing algorithm that is not supported.');
  const alg = ALGORITHMS[chosen.id];
  const key = createPublicKey({ key: publicKey, format: 'der', type: 'spki' });
  const input: VerifyKeyObjectInput | VerifyPublicKeyInput = alg.ec
    ? { key }
    : { key, padding: alg.padding, ...(alg.padding === constants.RSA_PKCS1_PSS_PADDING ? { saltLength: constants.RSA_PSS_SALTLEN_DIGEST } : {}) };
  if (!verify(alg.hash, signedData, input, chosen.value)) throw bad('The APK signature does not match its contents.');

  const [digests, certificates] = fields(signedData, 2);
  const digestList = parts(digests).map((d) => ({ id: d.readUInt32LE(0), value: fields(d.subarray(4), 1)[0] }));
  const expected = digestList.find((d) => d.id === chosen.id)?.value;
  if (!expected) throw bad('The signing block is damaged.');
  const cert = parts(certificates)[0];
  if (!cert) throw bad('The APK has no signing certificate.');
  if (!new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' }).equals(publicKey)) {
    throw bad('The signing certificate does not match the signing key.');
  }
  if (!(await contentDigest(f, zip, blockStart, alg.hash)).equals(expected)) throw bad('The APK was changed after it was signed.');
  return createHash('sha256').update(cert).digest('hex');
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------
async function zipEntry(f: FileHandle, zip: ZipLayout, name: string): Promise<Buffer> {
  const cd = await readAt(f, zip.cdOffset, zip.cdSize);
  for (let at = 0; at + 46 <= cd.length; ) {
    if (cd.readUInt32LE(at) !== 0x02014b50) break;
    const method = cd.readUInt16LE(at + 10);
    const packed = cd.readUInt32LE(at + 20);
    const unpacked = cd.readUInt32LE(at + 24);
    const nameLen = cd.readUInt16LE(at + 28);
    const local = cd.readUInt32LE(at + 42);
    if (cd.toString('utf8', at + 46, at + 46 + nameLen) === name) {
      if (unpacked > 8 * CHUNK || packed > 8 * CHUNK) throw bad('The APK manifest is too large.');
      const header = await readAt(f, local, 30);
      const data = await readAt(f, local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28), packed);
      return method === 8 ? inflateRawSync(data, { maxOutputLength: 8 * CHUNK }) : data;
    }
    at += 46 + nameLen + cd.readUInt16LE(at + 30) + cd.readUInt16LE(at + 32);
  }
  throw bad('The file has no Android manifest.');
}

const RES_VERSION_CODE = 0x0101021b;
const RES_VERSION_NAME = 0x0101021c;

/** Reads the attributes of the <manifest> element from Android's binary XML. */
export function readManifest(xml: Buffer): { versionName: string; versionCode: number; packageName: string } {
  const strings: string[] = [];
  let resources: number[] = [];
  for (let at = 8; at + 8 <= xml.length; ) {
    const type = xml.readUInt16LE(at);
    const headerSize = xml.readUInt16LE(at + 2);
    const size = xml.readUInt32LE(at + 4);
    if (size < 8 || at + size > xml.length) break;
    if (type === 0x0001) {
      const count = xml.readUInt32LE(at + 8);
      const utf8 = (xml.readUInt32LE(at + 16) & 0x100) !== 0;
      const start = at + xml.readUInt32LE(at + 20);
      for (let i = 0; i < count; i++) {
        let p = start + xml.readUInt32LE(at + headerSize + i * 4);
        if (utf8) {
          p += xml[p] & 0x80 ? 2 : 1;
          let len = xml[p++];
          if (len & 0x80) len = ((len & 0x7f) << 8) | xml[p++];
          strings.push(xml.toString('utf8', p, p + len));
        } else {
          let len = xml.readUInt16LE(p);
          p += 2;
          if (len & 0x8000) {
            len = ((len & 0x7fff) << 16) | xml.readUInt16LE(p);
            p += 2;
          }
          strings.push(xml.toString('utf16le', p, p + len * 2));
        }
      }
    } else if (type === 0x0180) {
      resources = Array.from({ length: (size - headerSize) / 4 }, (_, i) => xml.readUInt32LE(at + headerSize + i * 4));
    } else if (type === 0x0102) {
      const ext = at + headerSize;
      if (strings[xml.readUInt32LE(ext + 4)] === 'manifest') {
        const attrStart = ext + xml.readUInt16LE(ext + 8);
        const attrSize = xml.readUInt16LE(ext + 10);
        let versionName = '';
        let versionCode = 0;
        let packageName = '';
        for (let i = 0; i < xml.readUInt16LE(ext + 12); i++) {
          const a = attrStart + i * attrSize;
          const nameAt = xml.readUInt32LE(a + 4);
          const raw = xml.readInt32LE(a + 8);
          const data = xml.readUInt32LE(a + 16);
          const text = () => (raw >= 0 ? strings[raw] : strings[data]) ?? '';
          const res = resources[nameAt];
          if (res === RES_VERSION_CODE || strings[nameAt] === 'versionCode') versionCode = data;
          else if (res === RES_VERSION_NAME || strings[nameAt] === 'versionName') versionName = text();
          else if (strings[nameAt] === 'package') packageName = text();
        }
        if (!versionName || versionCode < 1) break;
        return { versionName, versionCode, packageName };
      }
    }
    at += size;
  }
  throw bad('The version could not be read from the APK manifest.');
}

async function fileSha256(f: FileHandle, size: number) {
  const h = createHash('sha256');
  for (let at = 0; at < size; at += CHUNK) h.update(await readAt(f, at, Math.min(CHUNK, size - at)));
  return h.digest('hex');
}

/** Throws with a plain reason when the file is not a correctly signed APK. */
export async function inspectApk(path: string): Promise<ApkInfo> {
  const f = await open(path, 'r');
  try {
    const zip = await layout(f);
    const { start, pairs } = await signingBlock(f, zip);
    const scheme = SCHEMES.find((s) => pairs.has(s.id));
    if (!scheme) throw bad('The APK is not signed with signature scheme v2 or v3.');
    const signers = parts(fields(pairs.get(scheme.id)!, 1)[0]);
    if (signers.length !== 1) throw bad('The APK must have exactly one signer.');
    const certSha256 = await verifySigner(f, zip, start, signers[0], scheme.name);
    const manifest = readManifest(await zipEntry(f, zip, 'AndroidManifest.xml'));
    return { ...manifest, certSha256, sha256: await fileSha256(f, zip.size), size: zip.size, scheme: scheme.name };
  } catch (err) {
    if (err instanceof AuditHttpError) throw err;
    // Out-of-range reads and unreadable keys or certificates all mean the same to the person uploading
    throw bad('The file is not a valid signed APK.');
  } finally {
    await f.close();
  }
}
