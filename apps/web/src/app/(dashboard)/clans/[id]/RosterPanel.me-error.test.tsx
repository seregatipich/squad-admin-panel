// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import RosterPanel from './RosterPanel';

const EMPTY_ROSTER = {
  clan_id: 'clan-1',
  items: [],
  total: 0,
  page: 1,
  limit: 25,
  priority_count: 0,
  max_priority_slots: 5,
};

function stubApi(meResponse: () => Response) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/v1/me') return Promise.resolve(meResponse());
      if (url.startsWith('/api/v1/clans/clan-1/members')) {
        return Promise.resolve(new Response(JSON.stringify(EMPTY_ROSTER), { status: 200 }));
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('RosterPanel — права доступа', () => {
  // `loadMe` used to swallow the failure (`/* ignore */`), so the management
  // buttons silently vanished with no hint why.
  it('сообщает, что права не загрузились, и даёт повторить', async () => {
    let fail = true;
    stubApi(() =>
      fail
        ? new Response('down', { status: 503 })
        : new Response(JSON.stringify({ player_id: 'p-1', can_manage_clans: true }), {
            status: 200,
          }),
    );
    render(<RosterPanel clanId="clan-1" />);

    expect(await screen.findByText('Не удалось загрузить права доступа')).toBeInTheDocument();

    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }));

    await vi.waitFor(() =>
      expect(screen.queryByText('Не удалось загрузить права доступа')).not.toBeInTheDocument(),
    );
  });

  it('не показывает сообщение, пока права загружаются успешно', async () => {
    stubApi(
      () =>
        new Response(JSON.stringify({ player_id: 'p-1', can_manage_clans: true }), { status: 200 }),
    );
    render(<RosterPanel clanId="clan-1" />);

    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(screen.queryByText('Не удалось загрузить права доступа')).not.toBeInTheDocument();
  });
});
