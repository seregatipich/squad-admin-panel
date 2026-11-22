// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { API_TIMEOUT_MS } from './api';
import { useLatestRequest } from './use-latest-request';

describe('useLatestRequest', () => {
  it('aborts the previous request when a new one starts and keeps the new one live', () => {
    const { result } = renderHook(() => useLatestRequest());
    const first = result.current();
    const second = result.current();

    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
  });

  it('keeps one identity across renders', () => {
    const { result, rerender } = renderHook(() => useLatestRequest());
    const before = result.current;
    rerender();
    expect(result.current).toBe(before);
  });

  it('aborts the last request on unmount', () => {
    const { result, unmount } = renderHook(() => useLatestRequest());
    const request = result.current();
    unmount();
    expect(request.signal.aborted).toBe(true);
  });

  it('keeps the default read timeout next to the signal', () => {
    const { result } = renderHook(() => useLatestRequest());
    expect(result.current().timeoutMs).toBe(API_TIMEOUT_MS);
  });
});
