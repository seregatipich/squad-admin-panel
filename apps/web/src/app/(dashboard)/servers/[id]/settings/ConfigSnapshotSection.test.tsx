// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigSnapshotSection } from './ConfigSnapshotSection';

const TOKENS_URL = '/api/v1/servers/srv-ext/config-snapshot-tokens';
const RAW_TOKEN = 'sqcs_raw_secret_value_shown_once';
const SNIPPET = `printf '%s\\n' '${RAW_TOKEN}' > /etc/squad-config-push/raas-1.token\nsystemctl enable --now squad-config-push@raas-1.timer`;

const ACTIVE = {
  id: 'tok-1',
  created_at: '2026-10-17T10:00:00.000Z',
  last_used_at: '2026-10-19T09:58:00.000Z',
  revoked_at: null,
};
const REVOKED = {
  id: 'tok-2',
  created_at: '2026-10-10T10:00:00.000Z',
  last_used_at: null,
  revoked_at: '2026-10-12T10:00:00.000Z',
};

let permissions: string[];
let tokens: unknown[];
let calls: Array<{ method: string; url: string }>;

function installFetch() {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({ method, url });
      const json = (payload: unknown, status = 200) =>
        Promise.resolve(new Response(JSON.stringify(payload), { status }));
      if (url === '/api/v1/me') return json({ permissions });
      if (url === TOKENS_URL && method === 'GET') return json({ tokens });
      if (url === TOKENS_URL && method === 'POST') {
        return json(
          {
            id: 'tok-3',
            created_at: '2026-10-19T10:00:00.000Z',
            token: RAW_TOKEN,
            ingest_url: 'https://panel.test/api/v1/public/config-snapshots',
            instance: 'raas-1',
            install_snippet: SNIPPET,
          },
          201,
        );
      }
      if (url === `${TOKENS_URL}/tok-1` && method === 'DELETE') {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return json({ error: 'not_found' }, 404);
    }),
  );
}

beforeEach(() => {
  permissions = ['config:view', 'config:edit'];
  tokens = [ACTIVE, REVOKED];
  installFetch();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderSection() {
  await act(async () => {
    render(<ConfigSnapshotSection serverId="srv-ext" />);
  });
}

describe('ConfigSnapshotSection', () => {
  it('lists tokens with their last push and status', async () => {
    await renderSection();
    expect(
      screen.getByRole('heading', { name: 'Копия конфигов с игрового хоста' }),
    ).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: 'Токены копии конфигов' });
    expect(within(table).getByText('активен')).toBeInTheDocument();
    expect(within(table).getByText('отозван')).toBeInTheDocument();
    expect(within(table).getByText('ещё не отправлял')).toBeInTheDocument();
    expect(within(table).getAllByRole('button', { name: 'Отозвать' })).toHaveLength(1);
  });

  it('creates a token and shows the raw token and install commands once', async () => {
    await renderSection();
    await screen.findByRole('table', { name: 'Токены копии конфигов' });
    await act(async () => {
      screen.getByRole('button', { name: 'Создать токен' }).click();
    });
    const created = await screen.findByTestId('config-snapshot-created');
    expect(created).toHaveTextContent(RAW_TOKEN);
    expect(created).toHaveTextContent('squad-config-push@raas-1.timer');
    expect(created).toHaveTextContent('повторно они не показываются');
    expect(calls.some((c) => c.method === 'POST' && c.url === TOKENS_URL)).toBe(true);

    await act(async () => {
      screen.getByRole('button', { name: 'Скрыть токен' }).click();
    });
    expect(screen.queryByTestId('config-snapshot-created')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(RAW_TOKEN);
  });

  it('revokes a token after confirmation', async () => {
    await renderSection();
    const table = await screen.findByRole('table', { name: 'Токены копии конфигов' });
    await act(async () => {
      within(table).getByRole('button', { name: 'Отозвать' }).click();
    });
    await act(async () => {
      screen.getByRole('button', { name: 'Отозвать токен' }).click();
    });
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'DELETE' && c.url === `${TOKENS_URL}/tok-1`)).toBe(
        true,
      ),
    );
    expect(
      await screen.findByText('Токен отозван: хост с ним больше не сможет присылать конфиги.'),
    ).toBeInTheDocument();
  });

  it('explains the missing right instead of listing tokens', async () => {
    permissions = ['config:view'];
    await renderSection();
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Создать токен' })).not.toBeInTheDocument();
    expect(calls.some((c) => c.url === TOKENS_URL)).toBe(false);
  });
});
