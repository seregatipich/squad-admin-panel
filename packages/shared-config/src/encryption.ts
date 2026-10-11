import { createDecipheriv } from 'node:crypto';

/**
 * Decryption half of the panel's AES-256-GCM secret envelope.
 *
 * The API is the only writer (`apps/api/src/lib/crypto.ts` `encrypt()` +
 * `serialize()`); every worker that reads a secret column (`*_encrypted`
 * `bytea`) goes through this module so the blob format, key check and
 * IV/tag-length validation exist once. Node-only: it imports `node:crypto`,
 * so it is exported from the package index for services and must not be
 * imported by the web bundle.
 */

/** Serialized form of one encrypted secret: base64 fields of an AES-256-GCM encryption. */
export interface EncryptedBlob {
  /** Version tag; bumped whenever the scheme changes. */
  v: 1;
  /**
   * Key version recorded at encryption time. Informational only: key rotation
   * is not implemented, decryption ignores this field and always uses the
   * single configured `APP_ENCRYPTION_KEY`.
   */
  kv: number;
  /** Base64 IV ({@link IV_BYTES} bytes). */
  iv: string;
  /** Base64 auth tag ({@link AUTH_TAG_BYTES} bytes). */
  tag: string;
  /** Base64 ciphertext. */
  ct: string;
}

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const BASE64_PATTERN = /^(?:[0-9a-zA-Z+/]{4})*(?:[0-9a-zA-Z+/]{2}==|[0-9a-zA-Z+/]{3}=)?$/;

/**
 * Decodes the base64 `APP_ENCRYPTION_KEY` environment value into the AES key.
 *
 * @param base64 - The raw environment value.
 * @returns The 32-byte key.
 * @throws Error when the value does not decode to exactly 32 bytes.
 */
export function loadEncryptionKey(base64: string): Buffer {
  const raw = Buffer.from(base64, 'base64');
  if (raw.byteLength !== KEY_BYTES) {
    throw new Error(`APP_ENCRYPTION_KEY must decode to ${KEY_BYTES} bytes, got ${raw.byteLength}`);
  }
  return raw;
}

function invalidFields(value: Record<string, unknown>): string[] {
  const invalid: string[] = [];
  if (value.v !== 1) invalid.push('v');
  if (typeof value.kv !== 'number' || !Number.isInteger(value.kv)) invalid.push('kv');
  for (const field of ['iv', 'tag', 'ct']) {
    const encoded = value[field];
    if (typeof encoded !== 'string' || !BASE64_PATTERN.test(encoded)) invalid.push(field);
  }
  return invalid;
}

/**
 * Parses the JSON bytes stored in an `*_encrypted` `bytea` column.
 *
 * @param buf - The raw column value.
 * @returns The validated blob.
 * @throws Error `invalid encrypted blob: ...` when the bytes are not JSON or
 *   lack the `{ v: 1, kv, iv, tag, ct }` shape with base64 fields.
 */
export function deserializeBlob(buf: Buffer): EncryptedBlob {
  let parsed: unknown;
  try {
    parsed = JSON.parse(buf.toString('utf-8'));
  } catch {
    throw new Error('invalid encrypted blob: not valid JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('invalid encrypted blob: unexpected format');
  }
  const candidate = parsed as Record<string, unknown>;
  const invalid = invalidFields(candidate);
  if (invalid.length > 0) {
    throw new Error(`invalid encrypted blob: unexpected format (${invalid.join(', ')})`);
  }
  return candidate as unknown as EncryptedBlob;
}

/**
 * Decrypts a blob and checks its authentication tag.
 *
 * @param key - The 32-byte key from {@link loadEncryptionKey}.
 * @param blob - A blob from {@link deserializeBlob}.
 * @returns The plaintext decoded as UTF-8.
 * @throws Error on an unsupported version, a wrong IV or tag length, or a
 *   failed authentication (wrong key or tampered data).
 */
export function decryptString(key: Buffer, blob: EncryptedBlob): string {
  if (blob.v !== 1) throw new Error(`unsupported encryption version: ${blob.v}`);
  const iv = Buffer.from(blob.iv, 'base64');
  const tag = Buffer.from(blob.tag, 'base64');
  if (iv.byteLength !== IV_BYTES) throw new Error('invalid encrypted blob: bad iv length');
  if (tag.byteLength !== AUTH_TAG_BYTES) throw new Error('invalid encrypted blob: bad tag length');
  const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(blob.ct, 'base64')),
    decipher.final(),
  ]);
  return plaintext.toString('utf-8');
}
