import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockCookiePairs, mockSessionActive } from './api-mode';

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
