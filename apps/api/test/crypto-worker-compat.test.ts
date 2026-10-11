import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as banSync from '../../workers/ban-sync/src/crypto.js';
import * as discord from '../../workers/discord/src/crypto.js';
import * as logIngest from '../../workers/log-ingest/src/crypto.js';
import {
  deserialize as apiDeserialize,
  loadEncryptionKey as apiLoadEncryptionKey,
  type EncryptedBlob,
  encrypt,
  serialize,
} from '../src/lib/crypto.js';

/**
 * The API is the only writer of every encrypted `bytea` column (`auth_header_encrypted`,
 * `rcon_password_encrypted`, `ssh_private_key_encrypted`, the Discord webhook URL); the
 * workers each carry their own decrypt. Those copies must stay byte-compatible with the
 * API's real `encrypt()`/`serialize()`, which the per-worker crypto tests only check
 * against a local re-implementation. The rcon worker's copy is exercised through its
 * real `main()` in `apps/workers/rcon/test/index-credentials.test.ts`.
 */
interface WorkerCrypto {
  name: string;
  loadEncryptionKey: (base64: string) => Buffer;
  deserialize: (buf: Buffer) => unknown;
  decrypt: (key: Buffer, blob: EncryptedBlob) => string;
}

const workers: WorkerCrypto[] = [
  {
    name: 'ban-sync',
    loadEncryptionKey: banSync.loadEncryptionKey,
    deserialize: banSync.deserialize,
    decrypt: (key, blob) => banSync.decrypt(key, blob),
  },
  {
    name: 'discord',
    loadEncryptionKey: discord.loadEncryptionKey,
    deserialize: discord.deserialize,
    decrypt: (key, blob) => discord.decryptString(key, blob),
  },
  {
    name: 'log-ingest',
    loadEncryptionKey: logIngest.loadEncryptionKey,
    deserialize: logIngest.deserialize,
    decrypt: (key, blob) => logIngest.decrypt(key, blob),
  },
];

const key = randomBytes(32);

describe.each(workers)('API encrypt -> worker decrypt ($name)', (worker) => {
  /** Runs the exact path a worker takes: bytea column -> deserialize -> decrypt. */
  const open = (stored: Buffer, withKey: Buffer = key) =>
    worker.decrypt(withKey, worker.deserialize(stored) as EncryptedBlob);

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

  it('decodes an APP_ENCRYPTION_KEY exactly like the API does', () => {
    const env = randomBytes(32).toString('base64');
    expect(worker.loadEncryptionKey(env).equals(apiLoadEncryptionKey(env))).toBe(true);
  });

  it('rejects an APP_ENCRYPTION_KEY that does not decode to 32 bytes, as the API does', () => {
    for (const bad of [randomBytes(16), randomBytes(31), randomBytes(33), Buffer.alloc(0)]) {
      const env = bad.toString('base64');
      expect(() => worker.loadEncryptionKey(env)).toThrow(/32 bytes/);
      expect(() => apiLoadEncryptionKey(env)).toThrow(/32 bytes/);
    }
  });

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
    const flip = (b64: string) => {
      const bytes = Buffer.from(b64, 'base64');
      bytes[0] = (bytes[0] ?? 0) ^ 0xff;
      return bytes.toString('base64');
    };

    for (const tampered of [
      { ...blob, ct: flip(blob.ct) },
      { ...blob, tag: flip(blob.tag) },
      { ...blob, iv: flip(blob.iv) },
    ]) {
      expect(() => open(serialize(tampered))).toThrow();
    }
  });

  it('rejects an auth tag that is not 16 bytes (truncated or padded)', () => {
    const blob = encrypt(key, 'secret');
    const tag = Buffer.from(blob.tag, 'base64');
    for (const badTag of [tag.subarray(0, 8), tag.subarray(0, 4), Buffer.concat([tag, tag])]) {
      expect(() => open(serialize({ ...blob, tag: badTag.toString('base64') }))).toThrow();
    }
  });

  it('rejects an IV that is not the 12 bytes the API writes', () => {
    const blob = encrypt(key, 'secret');
    for (const iv of [randomBytes(8), randomBytes(16), Buffer.alloc(0)]) {
      expect(() => open(serialize({ ...blob, iv: iv.toString('base64') }))).toThrow();
    }
  });

  it('rejects malformed base64 in any field instead of returning garbage', () => {
    const blob = encrypt(key, 'secret');
    for (const field of ['iv', 'tag', 'ct'] as const) {
      expect(() => open(serialize({ ...blob, [field]: '!!!not-base64!!!' }))).toThrow();
    }
  });

  it('rejects an unsupported blob version', () => {
    const blob = { ...encrypt(key, 'secret'), v: 2 };
    expect(() => open(Buffer.from(JSON.stringify(blob)))).toThrow();
  });

  it('rejects stored bytes that are not a blob, at parse time or while opening', () => {
    // ban-sync's deserialize only parses JSON; it relies on decrypt to reject a wrong shape.
    expect(() => open(Buffer.from('not json'))).toThrow();
    expect(() => open(Buffer.from('null'))).toThrow();
    expect(() => open(Buffer.from(JSON.stringify({ v: 1, kv: 1, iv: 'x' })))).toThrow();
    expect(() => open(Buffer.alloc(0))).toThrow();
  });
});

describe('API blob validation', () => {
  it('rejects the malformed base64 the workers tolerate at parse time', () => {
    const blob = encrypt(key, 'secret');
    expect(() => apiDeserialize(serialize({ ...blob, iv: '!!!not-base64!!!' }))).toThrow(
      /invalid encrypted blob: iv/,
    );
  });

  it('round-trips through its own deserialize', () => {
    const blob = encrypt(key, 'secret');
    expect(apiDeserialize(serialize(blob))).toEqual(blob);
  });
});
