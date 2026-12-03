import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  keepMockIntercepting,
  mockCookiePairs,
  mockSessionActive,
  rememberMockServer,
} from './api-mode';

const cookies = [
  { name: '__Host-sid', value: 's' },
  { name: 'mock-role', value: 'moderator' },
  { name: 'mock-reauth', value: 'on' },
  { name: 'theme', value: 'dark' },
];

afterEach(() => vi.unstubAllEnvs());

describe('mock cookie forwarding', () => {
  it('forwards nothing in real mode', () => {
    vi.stubEnv('NEXT_PUBLIC_API_MODE', '');
    expect(mockCookiePairs(cookies)).toEqual([]);
    expect(mockSessionActive(undefined)).toBe(false);
  });

  it('forwards only mock-* cookies in mock mode', () => {
    vi.stubEnv('NEXT_PUBLIC_API_MODE', 'mock');
    expect(mockCookiePairs(cookies)).toEqual(['mock-role=moderator', 'mock-reauth=on']);
  });

  it('treats the mock session as active unless mock-auth=off', () => {
    vi.stubEnv('NEXT_PUBLIC_API_MODE', 'mock');
    expect(mockSessionActive(undefined)).toBe(true);
    expect(mockSessionActive('on')).toBe(true);
    expect(mockSessionActive('off')).toBe(false);
  });
});

describe('keepMockIntercepting', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('re-installs the mock server after fetch was reset, in mock mode only', () => {
    const server = { listen: vi.fn(), close: vi.fn() };
    rememberMockServer(server);

    keepMockIntercepting();
    expect(server.listen).not.toHaveBeenCalled();

    const original = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn());
    try {
      keepMockIntercepting();
      expect(server.listen).not.toHaveBeenCalled();

      vi.stubEnv('NEXT_PUBLIC_API_MODE', 'mock');
      keepMockIntercepting();
      expect(server.close).toHaveBeenCalledTimes(1);
      expect(server.listen).toHaveBeenCalledWith({ onUnhandledRequest: 'bypass' });

      keepMockIntercepting();
      expect(server.listen).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      expect(globalThis.fetch).toBe(original);
    }
  });
});
