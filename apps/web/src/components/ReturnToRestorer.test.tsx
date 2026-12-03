// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RETURN_TO_KEY } from '@/lib/return-to';
import { router, setPathname } from '@/test-navigation';
import { ReturnToRestorer } from './ReturnToRestorer';

beforeEach(() => {
  router.replace.mockClear();
  setPathname('/dashboard');
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

describe('ReturnToRestorer', () => {
  it('opens the remembered page once', () => {
    window.sessionStorage.setItem(RETURN_TO_KEY, '/servers/abc');
    render(<ReturnToRestorer />);
    expect(router.replace).toHaveBeenCalledWith('/servers/abc');
    expect(window.sessionStorage.getItem(RETURN_TO_KEY)).toBeNull();
  });

  it('ignores an off-site value', () => {
    window.sessionStorage.setItem(RETURN_TO_KEY, '//evil.example');
    render(<ReturnToRestorer />);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('does nothing without a remembered page', () => {
    render(<ReturnToRestorer />);
    expect(router.replace).not.toHaveBeenCalled();
  });
});
