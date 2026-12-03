// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeProvider } from '@/lib/me-context';
import { json, meWith } from '@/test-support';
import ChatFlagsPage from './page';

const rule = (id: number, pattern: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: 'word',
  pattern,
  lang: 'all',
  enabled: true,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  ...extra,
});

function stub(opts: { list?: Response; mutation?: Response } = {}) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({
        url: String(input),
        method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (method !== 'GET') return Promise.resolve(opts.mutation ?? json(rule(9, 'x')));
      return Promise.resolve(
        opts.list ??
          json({ items: [rule(1, 'плохо'), rule(2, '^спам', { kind: 'regex', enabled: false })] }),
      );
    }),
  );
  return calls;
}

async function renderPage(permissions = ['bans:rules_manage']) {
  render(
    <MeProvider initialMe={meWith(permissions)}>
      <ChatFlagsPage />
    </MeProvider>,
  );
  await screen.findByRole('table');
}

async function rowAction(name: string, item: string) {
  await act(async () => {
    fireEvent.click(await screen.findByRole('button', { name: `Действия: ${name}` }));
  });
  return screen.findByRole('menuitem', { name: item });
}

const mutations = (calls: ReturnType<typeof stub>) => calls.filter((c) => c.method !== 'GET');

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('chat flags page', () => {
  it('lists rules with kind and state from GET /settings/chat-flag-rules', async () => {
    const calls = stub();
    await renderPage();
    const table = within(screen.getByRole('table'));
    expect(table.getByText('плохо')).toBeInTheDocument();
    expect(table.getByText('Регулярное выражение')).toBeInTheDocument();
    expect(screen.getByText('Включено 1 из 2')).toBeInTheDocument();
    expect(calls[0]?.url).toBe('/api/v1/settings/chat-flag-rules');
  });

  it('filters by text', async () => {
    stub();
    await renderPage();
    fireEvent.change(screen.getByLabelText('Поиск по паттерну'), { target: { value: 'спам' } });
    await waitFor(() => expect(screen.queryByText('плохо')).not.toBeInTheDocument());
    expect(screen.getByText('^спам')).toBeInTheDocument();
  });

  it('shows the empty state', async () => {
    stub({ list: json({ items: [] }) });
    render(
      <MeProvider initialMe={meWith(['bans:rules_manage'])}>
        <ChatFlagsPage />
      </MeProvider>,
    );
    expect(await screen.findByText('Правил пока нет')).toBeInTheDocument();
  });

  it('explains a missing permission', async () => {
    stub({
      list: json(
        {
          code: 'forbidden',
          message: 'no',
          details: { permission: 'bans:rules_manage' },
          request_id: null,
        },
        403,
      ),
    });
    render(
      <MeProvider initialMe={meWith([])}>
        <ChatFlagsPage />
      </MeProvider>,
    );
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
    expect(screen.getByText(/bans:rules_manage/)).toBeInTheDocument();
  });

  it('creates a rule with POST', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Создать правило' }));
    fireEvent.change(screen.getByLabelText('Паттерн'), { target: { value: ' ругань ' } });
    fireEvent.change(screen.getByLabelText('Язык сообщений'), { target: { value: 'ru' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toMatchObject({
      url: '/api/v1/settings/chat-flag-rules',
      method: 'POST',
      body: { pattern: 'ругань', kind: 'word', lang: 'ru', enabled: true },
    });
    expect(await screen.findByText('Правило создано.')).toBeInTheDocument();
  });

  it('refuses a broken regex without calling the API', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Создать правило' }));
    fireEvent.change(screen.getByLabelText('Паттерн'), { target: { value: '(' } });
    fireEvent.change(screen.getByLabelText('Тип'), { target: { value: 'regex' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    expect(await screen.findByText('Регулярное выражение не компилируется.')).toBeInTheDocument();
    expect(mutations(calls)).toHaveLength(0);
  });

  it('toggles a rule with PATCH {enabled}', async () => {
    const calls = stub();
    await renderPage();
    fireEvent.click(screen.getByRole('switch', { name: 'Включить правило ^спам' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toMatchObject({
      url: '/api/v1/settings/chat-flag-rules/2',
      method: 'PATCH',
      body: { enabled: true },
    });
  });

  it('edits through PATCH and deletes through DELETE', async () => {
    const calls = stub({ mutation: new Response(null, { status: 204 }) });
    await renderPage();
    fireEvent.click(await rowAction('плохо', 'Изменить'));
    fireEvent.change(screen.getByLabelText('Паттерн'), { target: { value: 'очень плохо' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toMatchObject({
      url: '/api/v1/settings/chat-flag-rules/1',
      method: 'PATCH',
      body: { pattern: 'очень плохо' },
    });
    fireEvent.click(await rowAction('плохо', 'Удалить…'));
    const dialog = await screen.findByRole('dialog', { name: 'Удалить правило' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить правило' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(2));
    expect(mutations(calls)[1]).toMatchObject({
      url: '/api/v1/settings/chat-flag-rules/1',
      method: 'DELETE',
    });
  });

  it('reindexes after confirmation and reports a running job', async () => {
    const calls = stub({ mutation: json({ job_id: 'j1' }, 202) });
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Переиндексировать' }));
    const dialog = await screen.findByRole('dialog', { name: 'Переиндексировать чат' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Запустить' }));
    await waitFor(() => expect(mutations(calls)).toHaveLength(1));
    expect(mutations(calls)[0]).toMatchObject({
      url: '/api/v1/settings/chat-flag-rules/reindex',
      method: 'POST',
    });
    expect(await screen.findByText(/Переиндексация запущена/)).toBeInTheDocument();
    cleanup();
    stub({
      mutation: json({ code: 'job_running', message: 'x', details: null, request_id: null }, 409),
    });
    await renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Переиндексировать' }));
    const again = await screen.findByRole('dialog', { name: 'Переиндексировать чат' });
    fireEvent.click(within(again).getByRole('button', { name: 'Запустить' }));
    expect(await screen.findByText(/уже выполняется/)).toBeInTheDocument();
  });

  it('drops the controls once a mutation answers 403', async () => {
    stub({
      mutation: json(
        {
          code: 'forbidden',
          message: 'no',
          details: { permission: 'bans:rules_manage' },
          request_id: null,
        },
        403,
      ),
    });
    await renderPage();
    fireEvent.click(screen.getByRole('switch', { name: 'Включить правило ^спам' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Создать правило' })).not.toBeInTheDocument(),
    );
  });
});
