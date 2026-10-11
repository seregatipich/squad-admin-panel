import { generateKeyPairSync, sign } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { rawEd25519PublicKeyHex } from '../../src/lib/discord-interactions.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness } from './harness.js';

/**
 * The interactions endpoint is public, so how it fails matters: with no
 * `DISCORD_PUBLIC_KEY` it must answer 503 (never accept an unverifiable
 * request), and a misconfigured key or a malformed signature must be answered
 * 401 rather than turning verification errors into a 500.
 */

const URL = '/api/v1/integrations/discord/interactions';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUBLIC_KEY_HEX = rawEd25519PublicKeyHex(publicKey);

let h: IntegrationHarness;

/**
 * Posts `body` signed over `signedBody` (the same body unless a test forges
 * one) with the test key, or with `signature` verbatim when one is given.
 */
function post(opts: { signature?: string; body?: string; signedBody?: string } = {}) {
  const body = opts.body ?? JSON.stringify({ type: 1 });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature =
    opts.signature ??
    sign(null, Buffer.from(timestamp + (opts.signedBody ?? body), 'utf8'), privateKey).toString(
      'hex',
    );
  return h.app.inject({
    method: 'POST',
    url: URL,
    headers: {
      'content-type': 'application/json',
      'x-signature-ed25519': signature,
      'x-signature-timestamp': timestamp,
    },
    payload: body,
  });
}

describeIfDb('Discord interactions endpoint configuration', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({
      seedOwner: { steamId64: testSteamId(188500) },
      discordInteractionsPublicKey: PUBLIC_KEY_HEX,
    });
  });

  afterEach(() => {
    h.app.config.DISCORD_PUBLIC_KEY = PUBLIC_KEY_HEX;
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it('answers 503 discord_interactions_not_configured when no public key is set, even for a valid signature', async () => {
    h.app.config.DISCORD_PUBLIC_KEY = undefined;

    const res = await post();

    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'discord_interactions_not_configured' });
  });

  it('treats a blank public key as not configured', async () => {
    h.app.config.DISCORD_PUBLIC_KEY = '';

    const res = await post();

    expect(res.statusCode).toBe(503);
  });

  it('answers 401 instead of 500 when the configured public key is not a valid Ed25519 key', async () => {
    h.app.config.DISCORD_PUBLIC_KEY = 'not-a-hex-key';

    const res = await post();

    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'invalid_signature' });
  });

  it.each([
    ['non-hex characters', 'zz'.repeat(64)],
    ['an odd number of hex digits', 'abc'],
    ['an empty signature', ''],
    ['a signature of the wrong length', 'ab'.repeat(10)],
  ])('answers 401 for a malformed signature (%s)', async (_label, signature) => {
    const res = await post({ signature });

    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'invalid_signature' });
  });

  it('rejects a valid signature made over a different body', async () => {
    const res = await post({ signedBody: JSON.stringify({ type: 2 }) });

    expect(res.statusCode).toBe(401);
  });

  it('accepts the same request once the signature matches the body', async () => {
    const res = await post();

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ type: 1 });
  });
});
