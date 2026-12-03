// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeProvider } from '@/lib/me-context';
import { json, meWith } from '@/test-support';
import SchedulePage from './page';

const TASK = {
  id: 7,
  server_id: 's1',
  cron: '0 4 * * *',
  action: 'restart',
  mode: 'round_end',
  message: null,
  enabled: true,
  next_run_at: '2026-12-04T04:00:00Z',
  created_by_player_id: 1,
  created_by_service_account_id: null,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
};

type Call = { url: string; method: string; body: unknown };

function stub(items: object[] = [TASK], mutation: () => Response = () => json(TASK)) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({
        url: String(input),
        method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return Promise.resolve(method === 'GET' ? json({ items, next_cursor: null }) : mutation());
    }),
  );
  return calls;
}

async function mount(permissions = ['servers:read', 'servers:control']) {
  await act(async () => {
    render(
      <MeProvider initialMe={meWith(permissions)}>
        <Suspense fallback={null}>
          <SchedulePage params={Promise.resolve({ id: 's1' })} />
        </Suspense>
      </MeProvider>,
    );
  });
}

const mutations = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('schedule page', () => {
  it('lists the tasks of GET /servers/{id}/scheduled-tasks with a readable cron', async () => {
    const calls = stub();
    await mount();
    expect(await screen.findByText('Ежедневно в 04:00 UTC')).toBeInTheDocument();
    expect(screen.getByText('0 4 * * *')).toBeInTheDocument();
    expect(screen.getByText('после конца раунда')).toBeInTheDocument();
    expect(calls[0]?.url).toBe('/api/v1/servers/s1/scheduled-tasks');
  });

  it('shows an empty state without tasks', async () => {
    stub([]);
    await mount();
    expect(await screen.findByText('Задач нет')).toBeInTheDocument();
  });

  it('is read-only without servers:control', async () => {
    stub();
    await mount(['servers:read']);
    await screen.findByText('Ежедневно в 04:00 UTC');
    expect(screen.getByText(/Только просмотр/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Новая задача' })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('creates a task: POST carries cron, action, mode and the message only when given', async () => {
    const calls = stub();
    await mount();
    await screen.findByText('Ежедневно в 04:00 UTC');
    fireEvent.click(screen.getByRole('button', { name: 'Новая задача' }));
    fireEvent.change(await screen.findByPlaceholderText('0 4 * * *'), {
      target: { value: '30 5 * * 1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Создать задачу' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toEqual({
      url: '/api/v1/servers/s1/scheduled-tasks',
      method: 'POST',
      body: { cron: '30 5 * * 1', action: 'restart', mode: 'now' },
    });
  });

  it('keeps the sheet open and explains a backend invalid_cron', async () => {
    stub([TASK], () =>
      json({ code: 'invalid_cron', message: 'x', details: null, request_id: null }, 400),
    );
    await mount();
    await screen.findByText('Ежедневно в 04:00 UTC');
    fireEvent.click(screen.getByRole('button', { name: 'Новая задача' }));
    fireEvent.change(await screen.findByPlaceholderText('0 4 * * *'), {
      target: { value: '99 * * * *' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Создать задачу' }));
    expect(await screen.findByText(/Расписание не принято/)).toBeInTheDocument();
  });

  it('toggles a task with PATCH { enabled }', async () => {
    const calls = stub();
    await mount();
    await screen.findByText('Ежедневно в 04:00 UTC');
    fireEvent.click(screen.getByRole('switch'));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toEqual({
      url: '/api/v1/servers/s1/scheduled-tasks/7',
      method: 'PATCH',
      body: { enabled: false },
    });
  });

  it('deletes only after the confirmation', async () => {
    const calls = stub();
    await mount();
    await screen.findByText('Ежедневно в 04:00 UTC');
    fireEvent.click(screen.getByRole('button', { name: /Удалить задачу/ }));
    expect(mutations(calls)).toHaveLength(0);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toMatchObject({
      url: '/api/v1/servers/s1/scheduled-tasks/7',
      method: 'DELETE',
    });
  });

  it('drops the controls once the API answers 403', async () => {
    stub([TASK], () =>
      json({ code: 'forbidden', message: 'x', details: null, request_id: null }, 403),
    );
    await mount();
    await screen.findByText('Ежедневно в 04:00 UTC');
    fireEvent.click(screen.getByRole('switch'));
    expect(await screen.findByText('Недостаточно прав для этого действия.')).toBeInTheDocument();
    expect(screen.queryByRole('switch')).toBeNull();
  });
});
