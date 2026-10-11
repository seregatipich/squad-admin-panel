import { createCipheriv, randomBytes } from 'node:crypto';
import type { EncryptedBlob } from '@squad/shared-config';

/**
 * The API is the only writer of the secret envelope; decryption (key loading,
 * blob parsing, IV/tag validation) is shared with the workers.
 */
export {
  decryptString,
  deserializeBlob as deserialize,
  type EncryptedBlob,
  loadEncryptionKey,
} from '@squad/shared-config';

const ALGO = 'aes-256-gcm';
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

export function encrypt(key: Buffer, plaintext: string | Buffer, keyVersion = 1): EncryptedBlob {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGO, key, iv, { authTagLength: AUTH_TAG_BYTES });
  const pt = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf-8') : plaintext;
  const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    kv: keyVersion,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: ct.toString('base64'),
  };
}

export function serialize(blob: EncryptedBlob): Buffer {
  return Buffer.from(JSON.stringify(blob), 'utf-8');
}
