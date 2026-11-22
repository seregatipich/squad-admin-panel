// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/dashboard' }));
const mockRead = vi.fn((path: string | null) => ({
  data: path ? { total: 2 } : null,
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

  it('does not ask for applications without whitelist:view', () => {
    mockRead.mockClear();
    render(<BottomNav permissions={[]} />);
    expect(mockRead).toHaveBeenCalledWith(null);
    expect(document.querySelector('[data-slot="more-dot"]')).toBeNull();
  });
});
