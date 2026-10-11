import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

const OWNER_STEAM_ID = 76561198000005151n;
const SERVER_ID = '0192f4a0-7c1e-7000-8000-000000000001';
const PLAYER_ID = '0192f4a0-7c1e-7000-8000-000000000002';

let h: IntegrationHarness;
let cookie: string;

beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID } });
  cookie = await loginAsOwner(h);
});

afterAll(async () => {
  await h.cleanup();
});

/**
 * The validator, not a handler-level check, must be what refuses an oversized
 * string: the answer is the flat `validation_failed` envelope whose message
 * names the length bound.
 */
function expectLengthRejected(res: { statusCode: number; json: () => unknown }): void {
  expect(res.statusCode).toBe(400);
  expect(res.json()).toMatchObject({
    error: 'validation_failed',
    message: expect.stringMatching(/<=\d+ characters/),
  });
}

describe('request body string bounds', () => {
  it('POST /me/tokens bounds every scope', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/tokens',
      headers: { cookie },
      payload: { name: 'bounded', scopes: ['x'.repeat(65)] },
    });
    expectLengthRejected(res);
  });

  it.each([
    ['color', { name: 'bounded', color: 'x'.repeat(17), squad_permissions: [] }],
    [
      'squad permission key',
      { name: 'bounded', color: 'red', squad_permissions: ['x'.repeat(65)] },
    ],
  ])('POST /roles bounds the %s', async (_field, payload) => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: { cookie },
      payload,
    });
    expectLengthRejected(res);
  });

  it('POST /players/:id/moderation-actions bounds ban_length', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/players/${PLAYER_ID}/moderation-actions`,
      headers: { cookie },
      payload: {
        server_id: SERVER_ID,
        action_type: 'ban',
        reason: 'bounded',
        ban_length: '1'.repeat(33),
      },
    });
    expectLengthRejected(res);
  });

  it('POST /settings/alt-detection/ignored-ips bounds the cidr', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/settings/alt-detection/ignored-ips',
      headers: { cookie },
      payload: { cidr: '1'.repeat(65) },
    });
    expectLengthRejected(res);
  });

  it('POST /integrations/discord/webhooks bounds the webhook url and event type', async () => {
    const url = await h.app.inject({
      method: 'POST',
      url: '/api/v1/integrations/discord/webhooks',
      headers: { cookie },
      payload: {
        event_type: 'player_banned',
        webhook_url: `https://discord.com/${'a'.repeat(600)}`,
      },
    });
    expectLengthRejected(url);
    const eventType = await h.app.inject({
      method: 'POST',
      url: '/api/v1/integrations/discord/webhooks',
      headers: { cookie },
      payload: { event_type: 'e'.repeat(65), webhook_url: 'https://discord.com/api/webhooks/1/x' },
    });
    expectLengthRejected(eventType);
  });

  it('POST /host/backups/:id/restore bounds the confirmation token', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/host/backups/latest/restore',
      headers: { cookie },
      payload: { confirm: 'x'.repeat(65) },
    });
    expectLengthRejected(res);
  });
});

describe('query string bounds', () => {
  const get = (path: string) => h.app.inject({ method: 'GET', url: path, headers: { cookie } });

  it('bounds the chat text search, and still accepts the longest allowed needle', async () => {
    expectLengthRejected(await get(`/api/v1/chat/messages?text=${'a'.repeat(501)}`));
    expectLengthRejected(await get(`/api/v1/chat/messages/count?text=${'a'.repeat(501)}`));
    expect((await get(`/api/v1/chat/messages?text=${'a'.repeat(500)}`)).statusCode).toBe(200);
  });

  it('bounds the chat and combat-event cursors', async () => {
    expectLengthRejected(await get(`/api/v1/chat/messages?cursor=${'a'.repeat(513)}`));
    expectLengthRejected(await get(`/api/v1/combat-events?cursor=${'a'.repeat(513)}`));
  });

  it('bounds the statistics server filter', async () => {
    expectLengthRejected(await get(`/api/v1/statistics?servers=${'a'.repeat(4097)}`));
  });

  it('bounds the Discord OAuth callback code and state before any lookup', async () => {
    const code = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/discord/callback?code=${'a'.repeat(513)}&state=s`,
      headers: { cookie },
    });
    expectLengthRejected(code);
    const state = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/discord/callback?code=c&state=${'a'.repeat(257)}`,
      headers: { cookie },
    });
    expectLengthRejected(state);
  });

  it('bounds the Steam callback nonce and return_to', async () => {
    const nonce = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/steam/callback?n=${'a'.repeat(129)}`,
    });
    expectLengthRejected(nonce);
    const returnTo = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/steam/callback?n=x&openid.return_to=${'a'.repeat(2049)}`,
    });
    expectLengthRejected(returnTo);
  });
});
