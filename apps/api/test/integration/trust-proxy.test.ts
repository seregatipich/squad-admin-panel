import { afterEach, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { parseTrustProxy } from '../../src/lib/trust-proxy.js';
import { auditLogMark } from '../helpers/audit-since.js';
import { assertAuditRow, buildIntegrationApp, type IntegrationHarness } from './harness.js';

// The client address behind the Caddy-fronted deployment, as the audit log records it: only
// a peer inside the trusted network may supply X-Forwarded-For. POST /setup/claim-token is
// a public route whose successful call writes an audit row with the request's `req.ip`.

const SETUP_TOKEN = 'trust-proxy-setup-token-0123456789';
const CADDY_PEER = '172.18.0.5';
const CLIENT = '203.0.113.9';
const SPOOFED = '6.6.6.6';
const INTERNET_PEER = '198.51.100.7';

let h: IntegrationHarness | undefined;

afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

/** The `actor_ip` the audit log records for one claim-token request. */
async function auditedIp(
  harness: IntegrationHarness,
  request: { remoteAddress: string; forwardedFor?: string },
): Promise<string | null> {
  const since = await auditLogMark(harness.db);
  const res = await harness.app.inject({
    method: 'POST',
    url: '/api/v1/setup/claim-token',
    remoteAddress: request.remoteAddress,
    headers: {
      'content-type': 'application/json',
      ...(request.forwardedFor === undefined ? {} : { 'x-forwarded-for': request.forwardedFor }),
    },
    payload: { token: SETUP_TOKEN },
  });
  expect(res.statusCode).toBe(200);
  const row = await assertAuditRow(harness, { action: 'setup.claim_token', since });
  return row.actorIp;
}

describeIfDb('client address behind the proxy (TRUST_PROXY)', () => {
  it('takes the client from X-Forwarded-For when the peer is inside the compose network', async () => {
    h = await buildIntegrationApp({
      config: { PANEL_SETUP_TOKEN: SETUP_TOKEN },
      trustProxy: parseTrustProxy(undefined),
    });

    expect(await auditedIp(h, { remoteAddress: CADDY_PEER, forwardedFor: CLIENT })).toBe(CLIENT);
  });

  // regression: `trustProxy: true` believed the header from any peer
  it('ignores X-Forwarded-For from a peer outside the trusted network', async () => {
    h = await buildIntegrationApp({
      config: { PANEL_SETUP_TOKEN: SETUP_TOKEN },
      trustProxy: parseTrustProxy(undefined),
    });

    expect(await auditedIp(h, { remoteAddress: INTERNET_PEER, forwardedFor: SPOOFED })).toBe(
      INTERNET_PEER,
    );
  });

  it('resolves to the first untrusted hop, so a client-supplied prefix cannot choose the address', async () => {
    h = await buildIntegrationApp({
      config: { PANEL_SETUP_TOKEN: SETUP_TOKEN },
      trustProxy: parseTrustProxy(undefined),
    });

    expect(
      await auditedIp(h, { remoteAddress: CADDY_PEER, forwardedFor: `${SPOOFED}, ${CLIENT}` }),
    ).toBe(CLIENT);
  });

  it('uses the socket address when no header is sent', async () => {
    h = await buildIntegrationApp({
      config: { PANEL_SETUP_TOKEN: SETUP_TOKEN },
      trustProxy: parseTrustProxy(undefined),
    });

    expect(await auditedIp(h, { remoteAddress: CADDY_PEER })).toBe(CADDY_PEER);
  });

  it('trusts no peer when TRUST_PROXY=false', async () => {
    h = await buildIntegrationApp({
      config: { PANEL_SETUP_TOKEN: SETUP_TOKEN },
      trustProxy: parseTrustProxy('false'),
    });

    expect(await auditedIp(h, { remoteAddress: CADDY_PEER, forwardedFor: CLIENT })).toBe(
      CADDY_PEER,
    );
  });

  it('honours an explicit peer list: only the listed proxy is believed', async () => {
    h = await buildIntegrationApp({
      config: { PANEL_SETUP_TOKEN: SETUP_TOKEN },
      trustProxy: parseTrustProxy('10.9.0.0/16'),
    });

    expect(await auditedIp(h, { remoteAddress: '10.9.1.2', forwardedFor: CLIENT })).toBe(CLIENT);
    expect(await auditedIp(h, { remoteAddress: CADDY_PEER, forwardedFor: SPOOFED })).toBe(
      CADDY_PEER,
    );
  });
});
