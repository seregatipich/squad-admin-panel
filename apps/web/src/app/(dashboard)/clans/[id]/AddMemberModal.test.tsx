// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AddMemberModal } from './AddMemberModal';

const CANDIDATE = {
  id: 'p-1',
  canonical_name: 'Alpha',
  steam_id64: '76561198000000001',
  eos_id: null,
  clan_id: null,
  clan_name: null,
};

function stubSearch(handler: (query: string) => Response) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      const query = new URL(url, 'http://panel.test').searchParams.get('q') ?? '';
      return Promise.resolve(handler(query));
    }),
  );
}

async function search(term: string) {
  const user = userEvent.setup();
  render(
    <AddMemberModal
      open
      onClose={() => {}}
      onAdd={() => {}}
      busyPlayerIds={new Set()}
      allowDeputy={false}
    />,
  );
  await user.type(screen.getByRole('searchbox', { name: 'Поиск игрока' }), `${term}{Enter}`);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AddMemberModal search', () => {
  it('lists the players the search returns', async () => {
    stubSearch(() => new Response(JSON.stringify({ items: [CANDIDATE] }), { status: 200 }));
    await search('Alp');

    expect(await screen.findByText('Alpha')).toBeInTheDocument();
  });

  // The failure used to be swallowed (`/* ignore */`): the dialog kept the
  // previous term's rows, or claimed nothing matched.
  it('says the search failed instead of keeping stale rows or claiming no match', async () => {
    let fail = false;
    stubSearch(() =>
      fail
        ? new Response('down', { status: 503 })
        : new Response(JSON.stringify({ items: [CANDIDATE] }), { status: 200 }),
    );
    const user = userEvent.setup();
    render(
      <AddMemberModal
        open
        onClose={() => {}}
        onAdd={() => {}}
        busyPlayerIds={new Set()}
        allowDeputy={false}
      />,
    );
    const box = screen.getByRole('searchbox', { name: 'Поиск игрока' });
    await user.type(box, 'Alp{Enter}');
    expect(await screen.findByText('Alpha')).toBeInTheDocument();

    fail = true;
    await user.type(box, 'h{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось выполнить поиск');
    expect(screen.queryByText('Alpha')).not.toBeInTheDocument();
    expect(screen.queryByText('Ничего не нашлось')).not.toBeInTheDocument();
  });

  it('clears the error when the next search succeeds', async () => {
    let fail = true;
    stubSearch(() =>
      fail
        ? new Response('down', { status: 503 })
        : new Response(JSON.stringify({ items: [CANDIDATE] }), { status: 200 }),
    );
    const user = userEvent.setup();
    render(
      <AddMemberModal
        open
        onClose={() => {}}
        onAdd={() => {}}
        busyPlayerIds={new Set()}
        allowDeputy={false}
      />,
    );
    const box = screen.getByRole('searchbox', { name: 'Поиск игрока' });
    await user.type(box, 'Alp{Enter}');
    expect(await screen.findByRole('alert')).toBeInTheDocument();

    fail = false;
    await user.type(box, 'h{Enter}');

    expect(await screen.findByText('Alpha')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
