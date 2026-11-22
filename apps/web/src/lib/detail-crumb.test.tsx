// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useDetailCrumb, useDetailCrumbLabel } from './detail-crumb';

describe('detail crumb', () => {
  it('names the open record for its own path only and clears on unmount', () => {
    const page = renderHook(() => useDetailCrumb('/clans/c1', 'ВДВ Север'));
    const here = renderHook(() => useDetailCrumbLabel('/clans/c1'));
    const elsewhere = renderHook(() => useDetailCrumbLabel('/clans'));

    expect(here.result.current).toBe('ВДВ Север');
    expect(elsewhere.result.current).toBeNull();

    page.unmount();
    here.rerender();
    expect(here.result.current).toBeNull();
  });

  it('sets nothing until the name is loaded', () => {
    renderHook(() => useDetailCrumb('/clans/c2', null));
    const here = renderHook(() => useDetailCrumbLabel('/clans/c2'));
    expect(here.result.current).toBeNull();
  });
});
