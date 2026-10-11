// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WhitelistQuickAction } from './WhitelistQuickAction';

const PLAYER_ID = 'b1e2c3d4-0000-0000-0000-000000000001';

interface Stub {
  roleStatus?: number;
  postStatus?: number;
  postBody?: unknown;
}

function stubApi({ roleStatus = 200, postStatus = 201, postBody = { ok: true } }: Stub = {}) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/v1/whitelist/members' && init?.method === 'POST') {
        return Promise.resolve(new Response(JSON.stringify(postBody), { status: postStatus }));
      }
      if (url === '/api/v1/whitelist/settings') {
        return Promise.resolve(
          new Response(
            JSON.stringify({ whitelist_role_id: 'wl-role', whitelist_role_name: 'Whitelist' }),
            { status: 200 },
          ),
        );
      }
      if (url === `/api/v1/players/${PLAYER_ID}/role`) {
        return Promise.resolve(
          new Response(JSON.stringify(roleStatus === 200 ? { role: null } : { error: 'x' }), {
            status: roleStatus,
          }),
        );
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    }),
  );
}

function renderAction() {
  render(
    <WhitelistQuickAction
      playerId={PLAYER_ID}
      canEdit
      canManageRoles
      roleRefreshKey={0}
      onRoleChanged={() => {}}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('WhitelistQuickAction', () => {
  it('offers the add action for a player without a role', async () => {
    stubApi();
    renderAction();
    expect(await screen.findByText('Игрок не в whitelist.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'В whitelist' })).toBeInTheDocument();
  });

  // Regression: a 403 on the role read was turned into "no role", so the card
  // claimed «Игрок не в whitelist» and offered an action that could only fail.
  it('says the role is not readable and offers no action when the role read is forbidden', async () => {
    stubApi({ roleStatus: 403 });
    renderAction();
    expect(await screen.findByText(/Нет доступа к роли игрока/)).toBeInTheDocument();
    expect(screen.queryByText('Игрок не в whitelist.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'В whitelist' })).not.toBeInTheDocument();
  });

  it('shows a retryable error when the role read fails for another reason', async () => {
    stubApi({ roleStatus: 500 });
    renderAction();
    expect(await screen.findByText('Не удалось загрузить статус whitelist')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
  });

  it('translates API error codes into Russian', async () => {
    stubApi({ postStatus: 404, postBody: { error: 'player_not_found' } });
    renderAction();
    fireEvent.click(await screen.findByRole('button', { name: 'В whitelist' }));
    expect(await screen.findByText('Игрок не найден.')).toBeInTheDocument();
  });

  it('never prints a raw error code or HTTP status', async () => {
    stubApi({ postStatus: 500, postBody: { error: 'unmapped_code' } });
    renderAction();
    fireEvent.click(await screen.findByRole('button', { name: 'В whitelist' }));
    expect(await screen.findByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
    expect(screen.queryByText(/unmapped_code/)).not.toBeInTheDocument();
  });
});
