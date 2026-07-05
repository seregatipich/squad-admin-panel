import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/servers/abc/events'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));

import ServerEventsPage from './page';

describe('ServerEventsPage', () => {
  it('is a valid React component', () => {
    expect(ServerEventsPage).toBeDefined();
    expect(typeof ServerEventsPage).toBe('function');
  });
});
