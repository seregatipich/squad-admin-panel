// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PanelAccessSection } from './PanelAccessSection';

const PLAYER_ID = 'player-1';
const ADMIN_ROLE = {
  id: 'role-admin',
  name: 'Admin',
  color: 'sky',
  is_system_role: false,
  role_expires_at: null,
  role_comment: null,
};

type Answer = { status: number; body?: unknown };

function stubApi(answers: { role?: Answer; roles?: Answer; put?: Answer }) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const answer =
        url === `/api/v1/players/${PLAYER_ID}/role`
          ? method === 'PUT'
            ? (answers.put ?? { status: 200, body: { ok: true } })
            : (answers.role ?? { status: 200, body: { role: null } })
          : url === '/api/v1/roles'
            ? (answers.roles ?? { status: 200, body: [ADMIN_ROLE] })
            : { status: 404, body: { error: 'unexpected' } };
      return Promise.resolve(
        new Response(answer.body === undefined ? null : JSON.stringify(answer.body), {
          status: answer.status,
        }),
      );
    }),
  );
}

function renderSection(canManage: boolean) {
  render(
    <PanelAccessSection
      playerId={PLAYER_ID}
      canManage={canManage}
      roleRefreshKey={0}
      onRoleChanged={() => {}}
    />,
  );
}

async function submitRole() {
  fireEvent.click(await screen.findByRole('button', { name: 'Выдать роль' }));
  fireEvent.change(await screen.findByLabelText('Новая роль'), {
    target: { value: ADMIN_ROLE.id },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PanelAccessSection', () => {
  it('says the role is not readable instead of «Роль не выдана» on a 403', async () => {
    stubApi({ role: { status: 403, body: { error: 'forbidden', required: ['user:view'] } } });
    renderSection(false);

    expect(
      await screen.findByText(
        'Нет доступа к роли игрока: нужно право «Список пользователей панели».',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Роль не выдана.')).not.toBeInTheDocument();
  });

  it('still says «Роль не выдана» when the player really has no role', async () => {
    stubApi({});
    renderSection(false);

    expect(await screen.findByText('Роль не выдана.')).toBeInTheDocument();
  });

  it('explains an empty role picker when the role list is forbidden', async () => {
    stubApi({ roles: { status: 403, body: { error: 'forbidden', required: ['role:view'] } } });
    renderSection(true);

    fireEvent.click(await screen.findByRole('button', { name: 'Выдать роль' }));

    expect(await screen.findByText('Нет доступа к списку ролей')).toBeInTheDocument();
  });

  it.each([
    [400, 'role_expiry_must_be_future', 'Срок действия роли должен быть в будущем.'],
    [404, 'role_not_found', 'Роль не найдена — обновите страницу.'],
    [404, 'player_not_found', 'Игрок не найден.'],
  ])('translates a %i %s into Russian', async (status, error, text) => {
    stubApi({ put: { status, body: { error } } });
    renderSection(true);

    await submitRole();

    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByText(`HTTP ${status}`)).not.toBeInTheDocument();
  });
});
