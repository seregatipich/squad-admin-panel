import { createCipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decryptString,
  deserializeBlob,
  type EncryptedBlob,
  loadEncryptionKey,
} from '../src/encryption.js';

/**
 * Reimplementation of the API's `encrypt()` + `serialize()`
 * (`apps/api/src/lib/crypto.ts`); `apps/api/test/crypto.test.ts` round-trips
 * the real functions against this module.
 */
function encryptLikeApi(key: Buffer, plaintext: string, ivBytes = 12): EncryptedBlob {
  const iv = randomBytes(ivBytes);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  const ct = Buffer.concat([cipher.update(plaintext, 'utf-8'), cipher.final()]);
  return {
    v: 1,
    kv: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
  };
}

const serialize = (value: unknown): Buffer => Buffer.from(JSON.stringify(value), 'utf-8');

describe('loadEncryptionKey', () => {
  it('decodes a base64 key of exactly 32 bytes', () => {
    expect(loadEncryptionKey(Buffer.alloc(32, 0x11).toString('base64'))).toEqual(
      Buffer.alloc(32, 0x11),
    );
  });

  it.each([
    ['too short', Buffer.alloc(16, 1)],
    ['too long', Buffer.alloc(33, 1)],
    ['empty', Buffer.alloc(0)],
  ])('rejects a key that is %s', (_name, raw) => {
    expect(() => loadEncryptionKey(raw.toString('base64'))).toThrow(
      /APP_ENCRYPTION_KEY must decode to 32 bytes/,
    );
  });
});

describe('deserializeBlob', () => {
  const key = Buffer.alloc(32, 0x42);

  it('parses a blob in the API wire format', () => {
    const blob = encryptLikeApi(key, 'secret');
    expect(deserializeBlob(serialize(blob))).toEqual(blob);
  });

  it('rejects bytes that are not JSON', () => {
    expect(() => deserializeBlob(Buffer.from('not json'))).toThrow(
      'invalid encrypted blob: not valid JSON',
    );
  });

  it.each([
    ['null', 'null'],
    ['a string', '"blob"'],
    ['an array', '[]'],
  ])('rejects JSON that is %s', (_name, raw) => {
    expect(() => deserializeBlob(Buffer.from(raw))).toThrow(
      'invalid encrypted blob: unexpected format',
    );
  });

  const valid = encryptLikeApi(key, 'secret');
  it.each([
    ['a wrong version', { ...valid, v: 2 }, 'v'],
    ['a missing version', { ...valid, v: undefined }, 'v'],
    ['a fractional key version', { ...valid, kv: 1.5 }, 'kv'],
    ['a non-numeric key version', { ...valid, kv: '1' }, 'kv'],
    ['a missing iv', { ...valid, iv: undefined }, 'iv'],
    ['a non-base64 tag', { ...valid, tag: 'not base64!' }, 'tag'],
    ['unpadded base64 ciphertext', { ...valid, ct: 'YQ' }, 'ct'],
    ['a non-string ciphertext', { ...valid, ct: 7 }, 'ct'],
  ])('rejects %s and names the field', (_name, blob, field) => {
    expect(() => deserializeBlob(serialize(blob))).toThrow(
      `invalid encrypted blob: unexpected format (${field})`,
    );
  });

  it('names every invalid field', () => {
    expect(() => deserializeBlob(serialize({ v: 1, kv: 1, iv: 'a' }))).toThrow('(iv, tag, ct)');
  });
});

describe('decryptString', () => {
  const key = Buffer.alloc(32, 0x42);

  it('round-trips ASCII and multi-byte UTF-8 plaintext', () => {
    expect(decryptString(key, encryptLikeApi(key, 'https://example.test/hook'))).toBe(
      'https://example.test/hook',
    );
    expect(decryptString(key, encryptLikeApi(key, 'Привет, мир'))).toBe('Привет, мир');
  });

  it('round-trips an empty plaintext', () => {
    expect(decryptString(key, encryptLikeApi(key, ''))).toBe('');
  });

  it('refuses an unsupported version', () => {
    const blob = { ...encryptLikeApi(key, 'x'), v: 2 } as unknown as EncryptedBlob;
    expect(() => decryptString(key, blob)).toThrow('unsupported encryption version: 2');
  });

  it('refuses an IV that is not 12 bytes before touching the cipher', () => {
    expect(() => decryptString(key, encryptLikeApi(key, 'x', 16))).toThrow('bad iv length');
  });

  it('refuses an auth tag that is not 16 bytes', () => {
    const blob = encryptLikeApi(key, 'x');
    const truncated = {
      ...blob,
      tag: Buffer.from(blob.tag, 'base64').subarray(0, 12).toString('base64'),
    };
    expect(() => decryptString(key, truncated)).toThrow('bad tag length');
  });

  it('fails authentication under the wrong key', () => {
    expect(() => decryptString(Buffer.alloc(32, 0x43), encryptLikeApi(key, 'x'))).toThrow();
  });

  it('fails authentication when the ciphertext was tampered with', () => {
    const blob = encryptLikeApi(key, 'sensitive');
    const ct = Buffer.from(blob.ct, 'base64');
    ct[0] = (ct[0] ?? 0) ^ 0xff;
    expect(() => decryptString(key, { ...blob, ct: ct.toString('base64') })).toThrow();
  });
});
