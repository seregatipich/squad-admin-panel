// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/use-live-bus', () => ({
  useLiveSubscription: () => {},
}));

import IssueTicketPage from './page';

const VALID_ID = '018f1e3a-6f3e-7c3e-9a3e-1234567890ab';

function issueDetail(overrides: Record<string, unknown> = {}) {
  return {
    id: VALID_ID,
    number: 42,
    title: 'Заголовок тикета',
    body: 'Тело тикета',
    state: 'open',
    author_player_id: 'author-1',
    assignee_player_id: null,
    author: { id: 'author-1', name: 'Автор' },
    assignee: null,
    labels: [],
    created_at: '2026-07-01T00:00:00.000Z',
    updated_at: '2026-07-01T00:00:00.000Z',
    closed_at: null,
    comments: [],
    links: [],
    ...overrides,
  };
}

function stubFetch(me: Record<string, unknown> | null, issue: Record<string, unknown>) {
  return vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/api/v1/me')) {
      return Promise.resolve(new Response(me ? JSON.stringify(me) : 'null', { status: 200 }));
    }
    if (url.startsWith('/api/v1/servers')) {
      return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    }
    if (url.startsWith(`/api/v1/issues/${VALID_ID}`)) {
      return Promise.resolve(new Response(JSON.stringify(issue), { status: 200 }));
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('IssueTicketPage', () => {
  it('refuses to fetch a non-UUID route id and shows an error instead', async () => {
    const fetchMock = vi.fn((_input: RequestInfo | URL) =>
      Promise.reject(new Error('should not be called')),
    );
    vi.stubGlobal('fetch', fetchMock);

    await act(async () => {
      render(
        <Suspense fallback={null}>
          <IssueTicketPage params={Promise.resolve({ id: '../other-route' })} />
        </Suspense>,
      );
    });

    expect(await screen.findByText('Не удалось загрузить тикет')).toBeInTheDocument();
    const issueCalls = fetchMock.mock.calls.filter(([input]) =>
      String(input).startsWith('/api/v1/issues/'),
    );
    expect(issueCalls).toHaveLength(0);
  });

  it('lets the ticket author close/reopen it without exposing assignee controls', async () => {
    vi.stubGlobal(
      'fetch',
      stubFetch(
        { player_id: 'author-1', permissions: [], can_manage_issues: false },
        issueDetail(),
      ),
    );

    await act(async () => {
      render(
        <Suspense fallback={null}>
          <IssueTicketPage params={Promise.resolve({ id: VALID_ID })} />
        </Suspense>,
      );
    });

    expect(await screen.findByRole('button', { name: 'Закрыть' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Взять в работу' })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Назначить исполнителя')).not.toBeInTheDocument();
  });

  it('hides ticket management entirely for a non-author without can_manage_issues', async () => {
    vi.stubGlobal(
      'fetch',
      stubFetch(
        { player_id: 'someone-else', permissions: [], can_manage_issues: false },
        issueDetail(),
      ),
    );

    await act(async () => {
      render(
        <Suspense fallback={null}>
          <IssueTicketPage params={Promise.resolve({ id: VALID_ID })} />
        </Suspense>,
      );
    });

    await screen.findByText('Заголовок тикета');
    expect(screen.queryByRole('button', { name: 'Закрыть' })).not.toBeInTheDocument();
  });
});

describe('IssueTicketPage — состояние загрузки и ошибки', () => {
  it('shows a Russian message for issue_not_found instead of the raw code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith('/api/v1/me')) {
          return Promise.resolve(new Response('null', { status: 200 }));
        }
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'issue_not_found' }), { status: 404 }),
        );
      }),
    );

    await act(async () => {
      render(
        <Suspense fallback={null}>
          <IssueTicketPage params={Promise.resolve({ id: VALID_ID })} />
        </Suspense>,
      );
    });

    expect(await screen.findByText('Тикет не найден — возможно, он удалён.')).toBeInTheDocument();
    expect(screen.queryByText(/issue_not_found/)).not.toBeInTheDocument();
  });

  it('hides the link attach controls from a viewer who is neither author nor manager', async () => {
    vi.stubGlobal(
      'fetch',
      stubFetch(
        { player_id: 'someone-else', permissions: [], can_manage_issues: false },
        issueDetail(),
      ),
    );

    await act(async () => {
      render(
        <Suspense fallback={null}>
          <IssueTicketPage params={Promise.resolve({ id: VALID_ID })} />
        </Suspense>,
      );
    });

    await screen.findByText('Заголовок тикета');
    await screen.findByText('Связанных объектов нет');
    expect(screen.queryByPlaceholderText('Связать с игроком')).not.toBeInTheDocument();
  });

  it('keeps the newest reload when an older one resolves last', async () => {
    const links = [
      { id: 'l1', label: 'Первая', created_by: 'author-1' },
      { id: 'l2', label: 'Вторая', created_by: 'author-1' },
    ].map((l) => ({
      ...l,
      issue_id: VALID_ID,
      entity_type: 'player',
      entity_id: l.id,
      ref: `/all-players/${l.id}`,
      exists: true,
      created_at: '2026-07-01T00:00:00.000Z',
    }));
    let releaseStale: (response: Response) => void = () => {};
    let issueReads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/v1/me')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ player_id: 'author-1', permissions: [], can_manage_issues: false }),
              { status: 200 },
            ),
          );
        }
        if (url.startsWith('/api/v1/servers')) {
          return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
        }
        if (init?.method === 'DELETE') return Promise.resolve(new Response('{}', { status: 200 }));
        issueReads += 1;
        if (issueReads === 1) {
          return Promise.resolve(
            new Response(JSON.stringify(issueDetail({ links })), { status: 200 }),
          );
        }
        if (issueReads === 2) {
          return new Promise<Response>((resolve) => {
            releaseStale = resolve;
          });
        }
        return Promise.resolve(
          new Response(JSON.stringify(issueDetail({ title: 'Свежий заголовок' })), { status: 200 }),
        );
      }),
    );

    await act(async () => {
      render(
        <Suspense fallback={null}>
          <IssueTicketPage params={Promise.resolve({ id: VALID_ID })} />
        </Suspense>,
      );
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Удалить связь: Первая' }));
    await waitFor(() => expect(issueReads).toBe(2));
    fireEvent.click(await screen.findByRole('button', { name: 'Удалить связь: Вторая' }));
    await screen.findByText('Свежий заголовок');

    await act(async () => {
      releaseStale(
        new Response(JSON.stringify(issueDetail({ title: 'Устаревший заголовок' })), {
          status: 200,
        }),
      );
    });

    expect(screen.getByText('Свежий заголовок')).toBeInTheDocument();
    expect(screen.queryByText('Устаревший заголовок')).not.toBeInTheDocument();
  });
});
