import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PoolClient } from 'pg';
import { AuditHttpError, type ActorContext } from './audit-engine.js';

/**
 * Private file storage on local disk (signatures, service reports, certificates).
 * Nothing here is served as static content: reads go through routes that check permission first.
 */

const ROOT = process.env.FILES_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.files');
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

const KINDS: Array<{ mime: string; ext: string; magic: number[] }> = [
  { mime: 'application/pdf', ext: 'pdf', magic: [0x25, 0x50, 0x44, 0x46] },
  { mime: 'image/png', ext: 'png', magic: [0x89, 0x50, 0x4e, 0x47] },
  { mime: 'image/jpeg', ext: 'jpg', magic: [0xff, 0xd8, 0xff] },
];

/** The type is decided by the content, never by the name or header the client sent. */
function sniff(data: Buffer) {
  return KINDS.find((k) => k.magic.every((b, i) => data[i] === b));
}

export async function saveFile(
  client: PoolClient,
  actor: ActorContext,
  input: { data: Buffer; name: string; deviceId?: string | null },
): Promise<{ id: string; name: string; mime: string; size: number }> {
  if (input.data.length === 0) throw new AuditHttpError(400, 'The file is empty.');
  if (input.data.length > MAX_FILE_BYTES) throw new AuditHttpError(413, 'Files can be at most 10 MB.');
  const kind = sniff(input.data);
  if (!kind) throw new AuditHttpError(415, 'Upload a PDF, PNG or JPEG file.');
  const name = path.basename(input.name).replace(/[^\w .()-]/g, '_').slice(0, 120) || `file.${kind.ext}`;
  const key = `${actor.companyId}/${randomUUID()}.${kind.ext}`;
  await mkdir(path.join(ROOT, actor.companyId), { recursive: true });
  await writeFile(path.join(ROOT, key), input.data);
  const id = (
    await client.query<{ id: string }>(
      `INSERT INTO app.files (company_id, bucket, object_key, original_name, mime_type, size_bytes, sha256, uploaded_by, uploaded_device_id, created_by)
       VALUES ($1, 'documents', $2, $3, $4, $5, $6, $7, $8, $7) RETURNING id`,
      [actor.companyId, key, name, kind.mime, input.data.length, createHash('sha256').update(input.data).digest('hex'), actor.userId, input.deviceId ?? null],
    )
  ).rows[0].id;
  return { id, name, mime: kind.mime, size: input.data.length };
}

export async function readStoredFile(client: PoolClient, id: string): Promise<{ data: Buffer; name: string; mime: string }> {
  const f = (await client.query<{ object_key: string; original_name: string; mime_type: string }>(`SELECT object_key, original_name, mime_type FROM app.files WHERE id = $1`, [id])).rows[0];
  if (!f) throw new AuditHttpError(404, 'File not found.');
  const data = await readFile(path.join(ROOT, f.object_key)).catch(() => null);
  if (!data) throw new AuditHttpError(404, 'The file is no longer available.');
  return { data, name: f.original_name, mime: f.mime_type };
}

// ---------------------------------------------------------------------------
// Files the server generates itself (report exports). Written to disk as a stream, then registered.
// ---------------------------------------------------------------------------

export async function newGeneratedFile(companyId: string, ext: string) {
  const key = `${companyId}/exports/${randomUUID()}.${ext}`;
  await mkdir(path.join(ROOT, companyId, 'exports'), { recursive: true });
  return { key, path: path.join(ROOT, key) };
}

export const storedPath = (objectKey: string) => path.join(ROOT, objectKey);

export async function registerGeneratedFile(client: PoolClient, input: { companyId: string; userId: string; key: string; name: string; mime: string }): Promise<{ id: string; size: number }> {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(path.join(ROOT, input.key))) {
    hash.update(chunk as Buffer);
    size += (chunk as Buffer).length;
  }
  const id = (
    await client.query<{ id: string }>(
      `INSERT INTO app.files (company_id, bucket, object_key, original_name, mime_type, size_bytes, sha256, uploaded_by, created_by)
       VALUES ($1, 'exports', $2, $3, $4, $5, $6, $7, $7) RETURNING id`,
      [input.companyId, input.key, input.name, input.mime, size, hash.digest('hex'), input.userId],
    )
  ).rows[0].id;
  return { id, size };
}

export async function removeStoredFile(objectKey: string) {
  await rm(path.join(ROOT, objectKey), { force: true });
}
