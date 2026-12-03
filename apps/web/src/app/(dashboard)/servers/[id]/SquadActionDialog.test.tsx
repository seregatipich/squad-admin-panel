// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json } from '@/test-support';
import { SquadActionDialog, type SquadActionRequest } from './SquadActionDialog';

const SERVER_ID = 'srv-1';

const TEAM_CHANGE: SquadActionRequest = {
  kind: 'team-change',
  serverId: SERVER_ID,
  player: { eosId: 'eos/alpha', name: 'Alpha', teamId: 1 },
};
const REMOVE: SquadActionRequest = {
  kind: 'remove-from-squad',
  serverId: SERVER_ID,
  player: { eosId: 'eos-alpha', name: 'Alpha', teamId: 2, squadId: 4 },
};
const DISBAND: SquadActionRequest = {
  kind: 'disband',
  serverId: SERVER_ID,
  squad: { teamId: 1, squadId: 3, name: 'Armor', creatorEosId: 'eos-creator', memberCount: 5 },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderDialog(request: SquadActionRequest) {
  const onClose = vi.fn();
  const onDone = vi.fn();
  render(<SquadActionDialog request={request} onClose={onClose} onDone={onDone} />);
  return { onClose, onDone };
}

function stubPost(response: () => Response) {
  const fetchMock = vi.fn(() => Promise.resolve(response()));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function lastCall(fetchMock: ReturnType<typeof stubPost>): { url: string; body: unknown } {
  const [url, init] = fetchMock.mock.calls.at(-1) as unknown as [string, RequestInit];
  return { url, body: JSON.parse(String(init.body)) };
}

describe('SquadActionDialog — запросы', () => {
  it('перекидывает игрока с командой, которую видел оператор, и кодирует EOS id в пути', async () => {
    const fetchMock = stubPost(() => json({ ok: true }));
    const { onDone } = renderDialog(TEAM_CHANGE);

    fireEvent.click(screen.getByRole('button', { name: /^перекинуть$/i }));

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(lastCall(fetchMock)).toEqual({
      url: `/api/v1/servers/${SERVER_ID}/players/eos%2Falpha/team-change`,
      body: {},
    });
  });

  it('убирает из отряда с командой и отрядом из карточки', async () => {
    const fetchMock = stubPost(() => json({ ok: true }));
    renderDialog(REMOVE);

    fireEvent.click(screen.getByRole('button', { name: /убрать из отряда/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(lastCall(fetchMock)).toEqual({
      url: `/api/v1/servers/${SERVER_ID}/players/eos-alpha/remove-from-squad`,
      body: {},
    });
  });

  it('распускает отряд, передавая имя и создателя, которых видел оператор', async () => {
    const fetchMock = stubPost(() => json({ ok: true }));
    renderDialog(DISBAND);

    expect(screen.getByText(/Отряд 3 «Armor»/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^распустить$/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(lastCall(fetchMock)).toEqual({
      url: `/api/v1/servers/${SERVER_ID}/squads/1/3/disband`,
      body: {},
    });
  });
});

describe('SquadActionDialog — неподтверждённая команда', () => {
  it('закрывается сразу, когда API подтвердил результат', async () => {
    stubPost(() => json({ ok: true, outcome: 'confirmed' }));
    const { onDone } = renderDialog(TEAM_CHANGE);

    fireEvent.click(screen.getByRole('button', { name: /^перекинуть$/i }));

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it('остаётся открытым с предупреждением и не даёт повторить команду вслепую', async () => {
    const fetchMock = stubPost(() => json({ ok: true, outcome: 'unconfirmed' }));
    const { onDone } = renderDialog(TEAM_CHANGE);

    fireEvent.click(screen.getByRole('button', { name: /^перекинуть$/i }));

    expect(await screen.findByText(/игра не подтвердила её/)).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /^перекинуть$/i })).toBeNull();

    // Крестик AlertDialog тоже «Закрыть» — жмём кнопку в подвале (последнюю).
    fireEvent.click(screen.getAllByRole('button', { name: /^закрыть$/i }).at(-1) as HTMLElement);

    expect(onDone).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('SquadActionDialog — отказы', () => {
  it.each([
    [403, { code: 'forbidden', message: 'forbidden' }, /Недостаточно прав/],
    [404, { code: 'not_found', message: 'not found' }, /уже нет на сервере/],
    [502, { code: 'command_failed', message: 'rejected' }, /Игра отклонила команду/],
    [504, { code: 'timeout', message: 'timeout' }, /не ответил вовремя/],
    [502, { code: 'bridge_down', message: 'no bridge' }, /игровому серверу/],
  ])(
    'показывает причину по-русски (HTTP %s %j) и не закрывает окно',
    async (status, body, text) => {
      stubPost(() => json(body, status));
      const { onDone, onClose } = renderDialog(TEAM_CHANGE);

      fireEvent.click(screen.getByRole('button', { name: /^перекинуть$/i }));

      expect(await screen.findByText(text)).toBeTruthy();
      expect(onDone).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    },
  );

  it('при неизвестном отказе называет код HTTP', async () => {
    stubPost(() => json({}, 500));
    renderDialog(DISBAND);

    fireEvent.click(screen.getByRole('button', { name: /^распустить$/i }));

    expect(await screen.findByText(/HTTP 500/)).toBeTruthy();
  });

  it('не тащит ошибку прошлого действия в следующее окно', async () => {
    stubPost(() => json({ code: 'forbidden', message: 'forbidden' }, 403));
    const view = render(
      <SquadActionDialog request={TEAM_CHANGE} onClose={() => {}} onDone={() => {}} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /^перекинуть$/i }));
    await screen.findByText(/Недостаточно прав/);

    view.rerender(<SquadActionDialog request={DISBAND} onClose={() => {}} onDone={() => {}} />);

    expect(screen.queryByText(/Недостаточно прав/)).toBeNull();
  });
});
