// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const useMe = vi.hoisted(() => vi.fn());
vi.mock('@/lib/me-context', () => ({ useMe }));

import { useServerPermissions } from './use-server-permissions';

beforeEach(() => {
  useMe.mockReset();
});

describe('useServerPermissions', () => {
  it('answers from the session permissions', () => {
    useMe.mockReturnValue({ me: { permissions: ['server:start'] }, loading: false });
    const { result } = renderHook(() => useServerPermissions());

    expect(result.current.can('server:start')).toBe(true);
    expect(result.current.can('server:stop')).toBe(false);
  });

  it('hides the buttons while the profile is still loading', () => {
    useMe.mockReturnValue({ me: null, loading: true });
    const { result } = renderHook(() => useServerPermissions());

    expect(result.current.can('server:start')).toBe(false);
  });

  it('leaves the buttons available when the profile read failed, so the API decides', () => {
    useMe.mockReturnValue({ me: null, loading: false });
    const { result } = renderHook(() => useServerPermissions());

    expect(result.current.can('server:start')).toBe(true);
  });

  it('accepts only keys of the permission catalogue', () => {
    useMe.mockReturnValue({ me: { permissions: ['server:start'] }, loading: false });
    const { result } = renderHook(() => useServerPermissions());

    // @ts-expect-error a typo'd key must fail typecheck instead of hiding a control for everyone
    expect(result.current.can('server:strat')).toBe(false);
  });

  it('keeps one function identity while the session does not change', () => {
    const state = { me: { permissions: ['server:start'] }, loading: false };
    useMe.mockReturnValue(state);
    const { result, rerender } = renderHook(() => useServerPermissions());
    const first = result.current.can;

    rerender();

    expect(result.current.can).toBe(first);
  });
});
