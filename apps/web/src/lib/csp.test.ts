import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, createNonce } from './csp';

function scriptSrc(policy: string): string {
  return policy.split('; ').find((directive) => directive.startsWith('script-src ')) ?? '';
}

describe('contentSecurityPolicy', () => {
  // script-src must not carry 'unsafe-inline': an injected <script> or onerror= would run with operator rights.
  it("never allows inline scripts in production, only the request's nonce", () => {
    const policy = contentSecurityPolicy({ nonce: 'abc123', production: true });

    expect(scriptSrc(policy)).toBe("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
    expect(scriptSrc(policy)).not.toContain("'unsafe-inline'");
    expect(scriptSrc(policy)).not.toContain("'unsafe-eval'");
  });

  // Steam avatars, Monaco's data: images/font and blob: workers must work on every page: soft (next/link)
  // navigation keeps the policy of the first document.
  it('keeps the production policy exact', () => {
    const expected =
      "default-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; script-src 'self' 'nonce-n1' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.steamstatic.com; connect-src 'self' wss://panel.example; font-src 'self' data:; worker-src 'self' blob:";
    expect(
      contentSecurityPolicy({ nonce: 'n1', production: true, appOrigin: 'https://panel.example' }),
    ).toBe(expected);
  });

  it("adds 'unsafe-eval' outside production for next dev's eval devtool", () => {
    const policy = contentSecurityPolicy({ nonce: 'n1', production: false });

    expect(scriptSrc(policy)).toBe("script-src 'self' 'nonce-n1' 'strict-dynamic' 'unsafe-eval'");
  });

  it('derives the WebSocket source from APP_ORIGIN, and allows only same-origin without it', () => {
    const connect = (appOrigin?: string) =>
      contentSecurityPolicy({ nonce: 'n', production: true, appOrigin })
        .split('; ')
        .find((directive) => directive.startsWith('connect-src '));
    expect(connect('https://168-113-195-63.sslip.io')).toBe(
      "connect-src 'self' wss://168-113-195-63.sslip.io",
    );
    expect(connect('http://localhost:3000')).toBe("connect-src 'self' ws://localhost:3000");
    expect(connect(undefined)).toBe("connect-src 'self'");
    expect(connect('not a url')).toBe("connect-src 'self'");
    expect(connect('javascript:alert(1)')).toBe("connect-src 'self'");
  });

  it('allows no third-party origin except the Steam CDN, and only for images', () => {
    const policy = contentSecurityPolicy({ nonce: 'n1', production: true });
    const withoutImages = policy
      .split('; ')
      .filter((directive) => !directive.startsWith('img-src '))
      .join('; ');
    expect(withoutImages).not.toMatch(/https?:/);
  });
});

describe('createNonce', () => {
  it('returns a fresh base64 value on every call', () => {
    const first = createNonce();
    const second = createNonce();

    expect(first).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(first.length).toBeGreaterThanOrEqual(22);
    expect(first).not.toBe(second);
  });
});
