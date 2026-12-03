// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/dashboard' }));
const mockRead = vi.fn((path: string | null) => ({
  data: path ? { items: [{ id: 'w1' }], next_cursor: 'c1' } : null,
  loading: false,
  error: null,
  refresh: async () => {},
}));
vi.mock('@/lib/use-polled-resource', () => ({
  useCachedResource: (path: string | null) => mockRead(path),
}));
vi.mock('./shell-state', () => ({
  useShellState: () => ({ moreOpen: false, setMoreOpen: () => {} }),
}));

import { BottomNav } from './MobileNav';

afterEach(cleanup);

describe('BottomNav — «Ещё» dot (§3.3, W4)', () => {
  it('marks «Ещё» while whitelist applications wait', () => {
    render(<BottomNav permissions={['whitelist:view']} />);
    expect(document.querySelector('[data-slot="more-dot"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: /есть заявки whitelist/ })).toBeInTheDocument();
  });

  it('asks garnison-backend for one pending request by cursor page, not the old applications route', () => {
    mockRead.mockClear();
    render(<BottomNav permissions={['whitelist:view']} />);
    expect(mockRead).toHaveBeenCalledWith('/api/v1/whitelist?state=pending&limit=1');
  });

  it('shows no dot on an empty page', () => {
    mockRead.mockImplementationOnce(() => ({
      data: { items: [], next_cursor: null } as never,
      loading: false,
      error: null,
      refresh: async () => {},
    }));
    render(<BottomNav permissions={['whitelist:view']} />);
    expect(document.querySelector('[data-slot="more-dot"]')).toBeNull();
  });

  it('does not ask for applications without whitelist:view', () => {
    mockRead.mockClear();
    render(<BottomNav permissions={[]} />);
    expect(mockRead).toHaveBeenCalledWith(null);
    expect(document.querySelector('[data-slot="more-dot"]')).toBeNull();
  });
});
