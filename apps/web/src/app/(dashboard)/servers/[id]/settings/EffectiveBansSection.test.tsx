// @vitest-environment happy-dom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EffectiveBansSection } from './EffectiveBansSection';

const URL_PATH = '/api/v1/servers/srv-1/bans/effective';

const BASE_BAN = {
  provenance: 'panel',
  enforced_via: 'bans_cfg',
  moderation_action_id: 'act-1',
  player_id: 'pl-1',
  name: 'Cheater One',
  steam_id64: '76561198000000001',
  eos_id: '0002d8c200e54d8f8ec2706a6af59a9e',
  reason: 'aimbot',
  issued_at: '2026-10-20T10:00:00.000Z',
  expires_at: null,
  observed_at: '2026-10-20T10:00:01.000Z',
  last_join_refused_at: null,
  state: 'enforced',
};

let permissions: string[];
let body: unknown;
let urls: string[];

beforeEach(() => {
  permissions = ['player:view'];
  body = {
    server_id: 'srv-1',
    generated_at: '2026-10-21T12:00:00.000Z',
    observation_days: 90,
    log_observation: 'container',
    bans: [BASE_BAN],
  };
  urls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url === '/api/v1/me') {
        return Promise.resolve(new Response(JSON.stringify({ permissions }), { status: 200 }));
      }
      if (url === URL_PATH)
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      return Promise.resolve(new Response('{}', { status: 404 }));
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderSection() {
  await act(async () => {
    render(<EffectiveBansSection serverId="srv-1" />);
  });
}

describe('EffectiveBansSection', () => {
  it('lists a panel ban with its state, path, reason and «навсегда» for a permanent ban', async () => {
    await renderSection();
    const table = await screen.findByRole('table', { name: 'Действующие баны' });
    const row = within(table).getByText('Cheater One').closest('tr') as HTMLElement;
    expect(within(row).getByText('Действует')).toBeInTheDocument();
    expect(within(row).getByText('Bans.cfg')).toBeInTheDocument();
    expect(within(row).getByText('aimbot')).toBeInTheDocument();
    expect(within(row).getByText('навсегда')).toBeInTheDocument();
    expect(within(row).getByText(/76561198000000001/)).toBeInTheDocument();
  });

  it('labels the three states and the published-list path', async () => {
    body = {
      ...(body as object),
      bans: [
        { ...BASE_BAN, state: 'ledger_only', enforced_via: 'remote_list', name: 'Pending' },
        {
          ...BASE_BAN,
          state: 'unmanaged',
          provenance: 'unmanaged',
          enforced_via: null,
          moderation_action_id: null,
          name: 'InGame',
          reason: null,
        },
      ],
    };
    await renderSection();
    const table = await screen.findByRole('table', { name: 'Действующие баны' });
    expect(within(table).getByText('Только в панели')).toBeInTheDocument();
    expect(within(table).getByText('Список панели')).toBeInTheDocument();
    expect(within(table).getByText('Не из панели')).toBeInTheDocument();
  });

  it('warns when the server has no log source', async () => {
    body = { ...(body as object), log_observation: 'none' };
    await renderSection();
    expect(await screen.findByText('У сервера нет источника логов')).toBeInTheDocument();
  });

  it('explains that the view is built from the log and the ledger, not from Bans.cfg', async () => {
    await renderSection();
    expect(await screen.findByText(/а не из чтения Bans\.cfg/)).toBeInTheDocument();
    expect(screen.queryByText('У сервера нет источника логов')).toBeNull();
  });

  it('says so when no ban is in force', async () => {
    body = { ...(body as object), bans: [] };
    await renderSection();
    expect(await screen.findByText('Действующих банов на этом сервере нет.')).toBeInTheDocument();
  });

  it('shows no access and makes no request without player:view', async () => {
    permissions = ['server:view'];
    await renderSection();
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
    expect(urls).not.toContain(URL_PATH);
  });
});
