import { describe, expect, it, vi } from 'vitest';

const { redirectMock } = vi.hoisted(() => ({ redirectMock: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: redirectMock }));

import VipsPage from './page';

function open(params: Record<string, string | string[]>) {
  redirectMock.mockClear();
  return VipsPage({ searchParams: Promise.resolve(params) });
}

describe('/vips → «Роли игроков», сегмент VIP (4a)', () => {
  it('redirects to the VIP segment of /users', async () => {
    await open({});
    expect(redirectMock).toHaveBeenCalledWith('/users?segment=vip');
  });

  it('keeps the role and «expiring soon» filters', async () => {
    await open({ role_id: 'r-1', expiring_soon: 'true' });
    expect(redirectMock).toHaveBeenCalledWith('/users?segment=vip&role_id=r-1&expiring_soon=true');
  });

  it('uses the first value when a query key is repeated', async () => {
    await open({ role_id: ['r-1', 'r-2'], expiring_soon: 'false' });
    expect(redirectMock).toHaveBeenCalledWith('/users?segment=vip&role_id=r-1');
  });
});
