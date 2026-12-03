// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { consumeReturnTo, isSafeReturnPath, RETURN_TO_KEY, rememberReturnTo } from './return-to';

afterEach(() => window.sessionStorage.clear());

describe('isSafeReturnPath', () => {
  it.each([
    '/dashboard',
    '/servers/0193f1a2-0000-7000-8000-000000000001/settings',
    '/all-players?q=abc&page=2',
    '/events#latest',
    '/',
  ])('accepts the relative path %s', (path) => {
    expect(isSafeReturnPath(path)).toBe(true);
  });

  it.each([
    ['protocol-relative', '//evil.example/x'],
    ['backslash', '/\\evil.example'],
    ['backslash later', '/foo\\bar'],
    ['absolute https', 'https://evil.example/'],
    ['javascript scheme', 'javascript:alert(1)'],
    ['data scheme', 'data:text/html,x'],
    ['no leading slash', 'dashboard'],
    ['empty', ''],
    ['tab trick', '/\t/evil.example'],
    ['newline', '/foo\nbar'],
    ['space', '/ /evil.example'],
    ['encoded slash', '/%2F%2Fevil.example'],
    ['encoded backslash', '/%5Cevil.example'],
    ['login loop', '/login'],
    ['login with query', '/login?next=/x'],
    ['setup loop', '/setup'],
    ['too long', `/${'a'.repeat(2048)}`],
  ])('rejects %s', (_label, path) => {
    expect(isSafeReturnPath(path)).toBe(false);
  });

  it('rejects non-strings', () => {
    expect(isSafeReturnPath(null)).toBe(false);
    expect(isSafeReturnPath(undefined)).toBe(false);
    expect(isSafeReturnPath(42)).toBe(false);
  });
});

describe('rememberReturnTo / consumeReturnTo', () => {
  it('round-trips a safe path once', () => {
    rememberReturnTo('/servers/abc?tab=events');
    expect(consumeReturnTo()).toBe('/servers/abc?tab=events');
    expect(consumeReturnTo()).toBeNull();
  });

  it('never stores an unsafe path', () => {
    rememberReturnTo('//evil.example');
    expect(window.sessionStorage.getItem(RETURN_TO_KEY)).toBeNull();
  });

  it('drops a tampered stored value instead of following it', () => {
    window.sessionStorage.setItem(RETURN_TO_KEY, 'https://evil.example');
    expect(consumeReturnTo()).toBeNull();
    expect(window.sessionStorage.getItem(RETURN_TO_KEY)).toBeNull();
  });
});
