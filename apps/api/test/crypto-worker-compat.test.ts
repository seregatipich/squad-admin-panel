import { randomBytes } from 'node:crypto';
import {
  deserializeBlob,
  type EncryptedBlob,
  decryptString as sharedDecryptString,
  loadEncryptionKey as sharedLoadEncryptionKey,
} from '@squad/shared-config';
import { describe, expect, it } from 'vitest';
import * as apiCrypto from '../src/lib/crypto.js';
import { encrypt, serialize } from '../src/lib/crypto.js';

/**
 * The API is the only writer of every encrypted `bytea` column
 * (`auth_header_encrypted`, `rcon_password_encrypted`, `ssh_private_key_encrypted`,
 * the Discord webhook URL) and the workers read them through the decrypt in
 * `@squad/shared-config`. The package's own tests encrypt with a local copy of
 * the cipher; this file pins the real `encrypt()` + `serialize()` of the API
 * against the shared reader, the path ban-sync, rcon, discord and log-ingest take:
 * `bytea` column -> `deserializeBlob` -> `decryptString`.
 */
const key = randomBytes(32);

/** The exact path a worker takes with the bytes it reads from a column. */
const open = (stored: Buffer, withKey: Buffer = key) =>
  sharedDecryptString(withKey, deserializeBlob(stored));

const flipFirstByte = (b64: string) => {
  const bytes = Buffer.from(b64, 'base64');
  bytes[0] = (bytes[0] ?? 0) ^ 0xff;
  return bytes.toString('base64');
};

describe('API encrypt -> shared decrypt', () => {
  it.each([
    ['an ASCII Authorization header', 'Bearer abc.def-123'],
    ['Cyrillic text', 'секретный токен'],
    ['an emoji (4-byte UTF-8)', 'key-🔑-end'],
    ['an empty string', ''],
    ['a 64 KiB PEM-sized string', 'A'.repeat(64 * 1024)],
  ])('opens %s written by the API', (_label, plaintext) => {
    expect(open(serialize(encrypt(key, plaintext)))).toBe(plaintext);
  });

  it('opens a Buffer plaintext written by the API as its UTF-8 text', () => {
    expect(open(serialize(encrypt(key, Buffer.from('raw-bytes', 'utf-8'))))).toBe('raw-bytes');
  });

  it('uses a fresh IV for every encryption of the same plaintext', () => {
    const first = encrypt(key, 'same');
    const second = encrypt(key, 'same');

    expect(first.iv).not.toBe(second.iv);
    expect(first.ct).not.toBe(second.ct);
  });

  it('is the very same implementation the API re-exports, so the two cannot drift apart', () => {
    expect(apiCrypto.decryptString).toBe(sharedDecryptString);
    expect(apiCrypto.deserialize).toBe(deserializeBlob);
    expect(apiCrypto.loadEncryptionKey).toBe(sharedLoadEncryptionKey);
  });

  it('decodes an APP_ENCRYPTION_KEY of 32 bytes and refuses any other length', () => {
    const valid = randomBytes(32);
    expect(sharedLoadEncryptionKey(valid.toString('base64')).equals(valid)).toBe(true);

    for (const bad of [randomBytes(16), randomBytes(31), randomBytes(33), Buffer.alloc(0)]) {
      expect(() => sharedLoadEncryptionKey(bad.toString('base64'))).toThrow(/32 bytes/);
    }
  });
});

describe('API encrypt -> shared decrypt: rejection of damaged blobs', () => {
  it('fails to open a blob encrypted under a different key', () => {
    expect(() => open(serialize(encrypt(randomBytes(32), 'secret')))).toThrow();
  });

  it('fails when the key used to open it has the wrong length', () => {
    const stored = serialize(encrypt(key, 'secret'));

    expect(() => open(stored, randomBytes(16))).toThrow();
    expect(() => open(stored, randomBytes(64))).toThrow();
  });

  it('fails when the ciphertext, the tag or the IV is tampered with', () => {
    const blob = encrypt(key, 'secret');

    for (const tampered of [
      { ...blob, ct: flipFirstByte(blob.ct) },
      { ...blob, tag: flipFirstByte(blob.tag) },
      { ...blob, iv: flipFirstByte(blob.iv) },
    ]) {
      expect(() => open(serialize(tampered))).toThrow();
    }
  });

  it('rejects an auth tag that is not 16 bytes, truncated or padded', () => {
    const blob = encrypt(key, 'secret');
    const tag = Buffer.from(blob.tag, 'base64');

    for (const badTag of [tag.subarray(0, 8), tag.subarray(0, 4), Buffer.concat([tag, tag])]) {
      expect(() => open(serialize({ ...blob, tag: badTag.toString('base64') }))).toThrow(
        /bad tag length/,
      );
    }
  });

  it('rejects an IV that is not the 12 bytes the API writes', () => {
    const blob = encrypt(key, 'secret');

    for (const iv of [randomBytes(8), randomBytes(16), Buffer.alloc(0)]) {
      expect(() => open(serialize({ ...blob, iv: iv.toString('base64') }))).toThrow(
        /bad iv length/,
      );
    }
  });

  it('rejects malformed base64 in any field at parse time', () => {
    const blob = encrypt(key, 'secret');

    for (const field of ['iv', 'tag', 'ct'] as const) {
      for (const garbage of ['!!!not-base64!!!', 'abc', 'ab=c']) {
        expect(() => deserializeBlob(serialize({ ...blob, [field]: garbage }))).toThrow(
          new RegExp(`invalid encrypted blob.*${field}`),
        );
      }
    }
  });

  it('rejects an unsupported blob version', () => {
    const blob = { ...encrypt(key, 'secret'), v: 2 };

    expect(() => deserializeBlob(Buffer.from(JSON.stringify(blob)))).toThrow(
      /invalid encrypted blob/,
    );
    expect(() => sharedDecryptString(key, blob as unknown as EncryptedBlob)).toThrow(
      /unsupported encryption version/,
    );
  });

  it('rejects stored bytes that are not a blob', () => {
    expect(() => open(Buffer.from('not json'))).toThrow(/invalid encrypted blob/);
    expect(() => open(Buffer.from('null'))).toThrow(/invalid encrypted blob/);
    expect(() => open(Buffer.from('[]'))).toThrow(/invalid encrypted blob/);
    expect(() => open(Buffer.from(JSON.stringify({ v: 1, kv: 1, iv: 'x' })))).toThrow(
      /invalid encrypted blob/,
    );
    expect(() => open(Buffer.alloc(0))).toThrow(/invalid encrypted blob/);
  });

  it('never echoes the plaintext or the key in an error message', () => {
    const stored = serialize(encrypt(key, 'super-secret-plaintext'));
    const wrongKey = randomBytes(32);
    let message = '';
    try {
      open(stored, wrongKey);
    } catch (err) {
      message = (err as Error).message;
    }

    expect(message).not.toBe('');
    expect(message).not.toContain('super-secret-plaintext');
    expect(message).not.toContain(wrongKey.toString('base64'));
    expect(message).not.toContain(wrongKey.toString('hex'));
  });
});
