// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EffectiveBansSection } from './EffectiveBansSection';
import { byTextContent } from './textContent';

/** Кнопки действий строки; копирование идентификатора под ником (PlayerIdentityCell) не в счёт. */
const NOT_COPY = /^(?!Скопировать )/;

const URL_PATH = '/api/v1/servers/srv-1/bans/effective';
const ADOPT_PATH = '/api/v1/servers/srv-1/bans/adopt';

const UNMANAGED_BAN = {
  state: 'unmanaged',
  provenance: 'unmanaged',
  enforced_via: null,
  moderation_action_id: null,
  observation_event_id: 'evt-1',
  observed_admin_label: 'IngameAdmin',
  player_id: 'pl-2',
  name: 'InGameBanned',
  steam_id64: '76561198000000002',
  eos_id: '0002d8c200e54d8f8ec2706a6af59a9f',
  reason: null,
  issued_at: '2026-10-20T11:00:00.000Z',
  expires_at: null,
  observed_at: '2026-10-20T11:00:00.000Z',
  last_join_refused_at: null,
};

const FILE_LINE_BAN = {
  ...UNMANAGED_BAN,
  observation_event_id: null,
  observed_admin_label: null,
  file_line: { id: '0002d8c200e54d8f8ec2706a6af59a9f', expiry_unix: 1_792_600_000 },
  name: 'HandWritten',
  issued_at: '2026-10-21T09:00:00.000Z',
  expires_at: '2026-10-21T16:26:40.000Z',
  observed_at: '2026-10-21T09:00:00.000Z',
  line_in_file: true,
  gone_at: null,
  expired_in_file: false,
};

const BASE_BAN = {
  provenance: 'panel',
  enforced_via: 'bans_cfg',
  moderation_action_id: 'act-1',
  observation_event_id: null,
  observed_admin_label: null,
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
let posts: Array<{ url: string; body: unknown }>;
let adoptResponse: { status: number; body: unknown };
let revertResponse: { status: number; body: unknown };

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
  posts = [];
  adoptResponse = { status: 201, body: { moderation_action_id: 'act-new', player_id: 'pl-2' } };
  revertResponse = { status: 200, body: { action: {} } };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        const answer = url === ADOPT_PATH ? adoptResponse : revertResponse;
        return Promise.resolve(
          new Response(JSON.stringify(answer.body), { status: answer.status }),
        );
      }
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

  describe('the Bans.cfg line column', () => {
    async function rowOf(ban: object, extra: object = {}) {
      body = {
        ...(body as object),
        file_observation: 'container',
        file_observed_since: '2026-10-20T00:00:00.000Z',
        ...extra,
        bans: [{ ...BASE_BAN, ...ban }],
      };
      await renderSection();
      const table = await screen.findByRole('table', { name: 'Действующие баны' });
      return within(table).getByText('Cheater One').closest('tr') as HTMLElement;
    }

    it('shows when the line vanished from the file and marks the ban as only in the panel', async () => {
      const row = await rowOf({
        state: 'ledger_only',
        line_in_file: false,
        gone_at: '2026-10-21T08:30:00.000Z',
        expired_in_file: false,
      });

      expect(within(row).getByText(/^Пропала /)).toBeInTheDocument();
      expect(within(row).getByText('Только в панели')).toBeInTheDocument();
    });

    it('shows a line that expired in the file against a ban the ledger keeps in force', async () => {
      const row = await rowOf({
        state: 'expired_in_file',
        line_in_file: true,
        gone_at: null,
        expired_in_file: true,
      });

      expect(within(row).getByText('Истёк в файле')).toBeInTheDocument();
      expect(within(row).getByText('Истекла')).toBeInTheDocument();
    });

    it('says the line is present, or absent and never seen', async () => {
      const present = await rowOf({ line_in_file: true, gone_at: null, expired_in_file: false });
      expect(within(present).getByText('Есть')).toBeInTheDocument();
      cleanup();

      const absent = await rowOf({ line_in_file: false, gone_at: null, expired_in_file: false });
      expect(within(absent).getByText('Нет')).toBeInTheDocument();
    });

    it('says «неизвестно» for an external server, and before the file was first read', async () => {
      const external = await rowOf(
        { line_in_file: null, gone_at: null, expired_in_file: null },
        { file_observation: 'none', file_observed_since: null },
      );
      expect(within(external).getByText('неизвестно')).toBeInTheDocument();
      cleanup();

      const unobserved = await rowOf(
        { line_in_file: null, gone_at: null, expired_in_file: null },
        { file_observed_since: null },
      );
      expect(within(unobserved).getByText('неизвестно')).toBeInTheDocument();
    });

    it('shows a Bans.cfg line nobody explains as not from the panel, with the line present', async () => {
      body = {
        ...(body as object),
        file_observation: 'container',
        file_observed_since: '2026-10-20T00:00:00.000Z',
        bans: [FILE_LINE_BAN],
      };
      await renderSection();
      const table = await screen.findByRole('table', { name: 'Действующие баны' });
      const row = within(table).getByText('HandWritten').closest('tr') as HTMLElement;
      expect(within(row).getByText('Не из панели')).toBeInTheDocument();
      expect(within(row).getByText('Есть')).toBeInTheDocument();
    });

    it('warns that only the newest lines of a long file are listed, with the count in the file', async () => {
      body = {
        ...(body as object),
        file_observation: 'container',
        file_observed_since: '2026-10-20T00:00:00.000Z',
        unmanaged_file_total: 66_001,
        unmanaged_file_truncated: true,
        bans: [FILE_LINE_BAN],
      };
      await renderSection();
      expect(
        await screen.findByText(byTextContent('Показана только часть строк Bans.cfg')),
      ).toBeInTheDocument();
      expect(screen.getByText(/В файле 66001 строк.*в списке самые новые: 1/)).toBeInTheDocument();
    });

    it('shows no truncation warning when every line is listed', async () => {
      body = {
        ...(body as object),
        file_observation: 'container',
        unmanaged_file_total: 1,
        unmanaged_file_truncated: false,
        bans: [FILE_LINE_BAN],
      };
      await renderSection();
      await screen.findByRole('table', { name: 'Действующие баны' });
      expect(screen.queryByText(byTextContent('Показана только часть строк Bans.cfg'))).toBeNull();
    });

    it('shows when such a line was removed from the file', async () => {
      body = {
        ...(body as object),
        file_observation: 'container',
        file_observed_since: '2026-10-20T00:00:00.000Z',
        bans: [{ ...FILE_LINE_BAN, line_in_file: false, gone_at: '2026-10-21T10:30:00.000Z' }],
      };
      await renderSection();
      const table = await screen.findByRole('table', { name: 'Действующие баны' });
      const row = within(table).getByText('HandWritten').closest('tr') as HTMLElement;
      expect(within(row).getByText(/^Пропала /)).toBeInTheDocument();
    });

    it('shows nothing for a ban the published list holds', async () => {
      const row = await rowOf({
        enforced_via: 'remote_list',
        line_in_file: null,
        gone_at: null,
        expired_in_file: null,
      });

      expect(within(row).queryByText('неизвестно')).not.toBeInTheDocument();
      expect(within(row).getByText('Список панели')).toBeInTheDocument();
    });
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

  const STALE_FETCH = {
    stale: true,
    overdue: true,
    assessable: true,
    unassessable_reason: null,
    last_fetched_at: '2026-10-21T08:00:00.000Z',
    age_seconds: 14_400,
    latest_match_started_at: '2026-10-21T11:40:00.000Z',
    list_only_bans: 1,
  };

  it('warns that list-only bans may not be enforced when the game missed the list fetch', async () => {
    body = {
      ...(body as object),
      stale_fetch: STALE_FETCH,
      bans: [{ ...BASE_BAN, enforced_via: 'remote_list', name: 'ListOnly' }],
    };
    await renderSection();
    const banner = await screen.findByText('Игра не скачала список банов на старте матча');
    const text = banner.parentElement?.textContent ?? '';
    expect(text).toContain(
      'Баны, которые держатся только в списке панели, могут не действовать в этом матче',
    );
    expect(text).toContain('240 мин 00 сек');
    expect(text).toContain('а последний матч начался');
    expect(text).toContain('таких банов в таблице: 1');
  });

  it('shows no warning when no ban lives only in the list, even if the fetch is overdue', async () => {
    body = {
      ...(body as object),
      stale_fetch: { ...STALE_FETCH, list_only_bans: 0 },
      bans: [BASE_BAN, UNMANAGED_BAN],
    };
    await renderSection();
    await screen.findByRole('table', { name: 'Действующие баны' });
    expect(
      screen.queryByText('Игра не скачала список банов на старте матча'),
    ).not.toBeInTheDocument();
  });

  const NOT_ASSESSABLE_TITLE = 'Нельзя проверить, скачивает ли игра список банов';

  it.each([
    ['no_match_data', 'Панель не знает о матчах этого сервера'],
    ['match_start_too_old', 'Последний матч начался слишком давно'],
  ])(
    'says it cannot check the list fetch (%s) while a ban lives only in the list',
    async (reason, text) => {
      body = {
        ...(body as object),
        stale_fetch: {
          ...STALE_FETCH,
          stale: false,
          overdue: false,
          assessable: false,
          unassessable_reason: reason,
          latest_match_started_at: reason === 'no_match_data' ? null : '2026-10-21T01:00:00.000Z',
        },
        bans: [{ ...BASE_BAN, enforced_via: 'remote_list', name: 'ListOnly' }],
      };
      await renderSection();
      const banner = await screen.findByText(NOT_ASSESSABLE_TITLE);
      expect(banner.parentElement?.textContent).toContain(text);
      expect(banner.parentElement?.textContent).toContain('таких банов в таблице: 1');
      expect(
        screen.queryByText('Игра не скачала список банов на старте матча'),
      ).not.toBeInTheDocument();
    },
  );

  it('does not say it cannot check the fetch when no ban lives only in the list', async () => {
    body = {
      ...(body as object),
      stale_fetch: {
        ...STALE_FETCH,
        stale: false,
        overdue: false,
        assessable: false,
        unassessable_reason: 'no_match_data',
        latest_match_started_at: null,
        list_only_bans: 0,
      },
      bans: [BASE_BAN],
    };
    await renderSection();
    await screen.findByRole('table', { name: 'Действующие баны' });
    expect(screen.queryByText(NOT_ASSESSABLE_TITLE)).not.toBeInTheDocument();
  });

  it('shows no stale-fetch warning for a fetched start, a server it does not apply to or an old API', async () => {
    const fresh = {
      ...STALE_FETCH,
      stale: false,
      overdue: false,
      assessable: true,
      last_fetched_at: '2026-10-21T11:50:00.000Z',
      age_seconds: 600,
    };
    body = {
      ...(body as object),
      bans: [{ ...BASE_BAN, enforced_via: 'remote_list', name: 'ListOnly' }],
    };
    for (const staleFetch of [fresh, null, undefined]) {
      cleanup();
      body = { ...(body as object), stale_fetch: staleFetch };
      await renderSection();
      await screen.findByRole('table', { name: 'Действующие баны' });
      expect(
        screen.queryByText('Игра не скачала список банов на старте матча'),
      ).not.toBeInTheDocument();
      expect(screen.queryByText(NOT_ASSESSABLE_TITLE)).not.toBeInTheDocument();
    }
  });

  it('labels the unknown and mismatch states with their hints', async () => {
    body = {
      ...(body as object),
      bans: [
        { ...BASE_BAN, state: 'unknown', name: 'Blind' },
        { ...BASE_BAN, state: 'mismatch', name: 'Different', moderation_action_id: 'act-2' },
      ],
    };
    await renderSection();
    const table = await screen.findByRole('table', { name: 'Действующие баны' });
    expect(within(table).getByText('Неизвестно')).toHaveAttribute(
      'title',
      expect.stringContaining('нет источника логов'),
    );
    expect(within(table).getByText('Срок не совпадает')).toHaveAttribute(
      'title',
      expect.stringContaining('больше 5 секунд'),
    );
  });

  it('warns when the server has no log source', async () => {
    body = { ...(body as object), log_observation: 'none' };
    await renderSection();
    expect(await screen.findByText('У сервера нет источника логов')).toBeInTheDocument();
  });

  it('explains that Bans.cfg is read for panel servers only, on top of the log and the ledger', async () => {
    await renderSection();
    expect(await screen.findByText(/Файл внешнего сервера панель не читает/)).toBeInTheDocument();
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

  describe('adopting an unmanaged ban', () => {
    beforeEach(() => {
      permissions = ['player:view', 'mod:ban_perm', 'mod:unban'];
      body = {
        server_id: 'srv-1',
        generated_at: '2026-10-21T12:00:00.000Z',
        observation_days: 90,
        log_observation: 'container',
        bans: [BASE_BAN, UNMANAGED_BAN],
      };
    });

    async function openDialog(buttonName: string) {
      await renderSection();
      const table = await screen.findByRole('table', { name: 'Действующие баны' });
      const row = within(table).getByText('InGameBanned').closest('tr') as HTMLElement;
      await act(async () => {
        fireEvent.click(within(row).getByRole('button', { name: buttonName }));
      });
      return screen.findByRole('dialog');
    }

    it('offers the actions only on unmanaged rows, and only with mod:ban_perm', async () => {
      await renderSection();
      const table = await screen.findByRole('table', { name: 'Действующие баны' });
      expect(within(table).getAllByRole('button', { name: 'Принять в журнал' })).toHaveLength(1);
      const panelRow = within(table).getByText('Cheater One').closest('tr') as HTMLElement;
      expect(within(panelRow).queryByRole('button', { name: NOT_COPY })).toBeNull();

      cleanup();
      permissions = ['player:view'];
      await renderSection();
      const readOnly = await screen.findByRole('table', { name: 'Действующие баны' });
      expect(within(readOnly).queryByRole('button', { name: NOT_COPY })).toBeNull();
      expect(within(readOnly).queryByText('Действия')).toBeNull();
    });

    it('shows bans as cards on a phone, «Принять и снять» outlined without a red fill (recheck NB2, condition 1)', async () => {
      vi.stubGlobal(
        'matchMedia',
        vi.fn((query: string) => ({
          matches: false,
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        })),
      );
      await renderSection();
      const list = await screen.findByRole('list', { name: 'Действующие баны' });
      expect(screen.queryByRole('table', { name: 'Действующие баны' })).toBeNull();
      expect(within(list).getByText('Cheater One')).toBeInTheDocument();
      const remove = within(list).getByRole('button', { name: 'Принять и снять' });
      expect(remove.className).not.toMatch(/bg-crit|hover:bg-crit/);
      expect(remove.className).toMatch(/text-crit-ink/);
    });

    it('hides «Принять и снять» without mod:unban', async () => {
      permissions = ['player:view', 'mod:ban_perm'];
      await renderSection();
      const table = await screen.findByRole('table', { name: 'Действующие баны' });
      expect(within(table).getByRole('button', { name: 'Принять в журнал' })).toBeInTheDocument();
      expect(within(table).queryByRole('button', { name: 'Принять и снять' })).toBeNull();
    });

    it('does not offer adoption for an unmanaged ban of a player the panel has not seen', async () => {
      body = { ...(body as object), bans: [{ ...UNMANAGED_BAN, player_id: null }] };
      await renderSection();
      const table = await screen.findByRole('table', { name: 'Действующие баны' });
      expect(within(table).queryByRole('button', { name: NOT_COPY })).toBeNull();
    });

    describe('from a Bans.cfg line', () => {
      beforeEach(() => {
        body = {
          ...(body as object),
          file_observation: 'container',
          bans: [FILE_LINE_BAN],
        };
      });

      it('adopts the line by its id and expiry, saying the line is the source', async () => {
        await renderSection();
        const table = await screen.findByRole('table', { name: 'Действующие баны' });
        const row = within(table).getByText('HandWritten').closest('tr') as HTMLElement;
        await act(async () => {
          fireEvent.click(within(row).getByRole('button', { name: 'Принять в журнал' }));
        });
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByText(byTextContent(/по строке Bans\.cfg/))).toBeInTheDocument();
        expect(posts).toEqual([]);

        await act(async () => {
          fireEvent.click(within(dialog).getByRole('button', { name: 'Принять в журнал' }));
        });
        expect(posts).toEqual([
          {
            url: ADOPT_PATH,
            body: {
              file_line: { id: '0002d8c200e54d8f8ec2706a6af59a9f', expiry_unix: 1_792_600_000 },
              reason: 'Принят из Bans.cfg сервера (строки без записи в журнале)',
            },
          },
        ]);
        expect(
          await screen.findByText('Бан игрока HandWritten принят в журнал.'),
        ).toBeInTheDocument();
      });

      it('does not offer adoption for a line that left the file', async () => {
        body = {
          ...(body as object),
          bans: [{ ...FILE_LINE_BAN, line_in_file: false, gone_at: '2026-10-21T10:30:00.000Z' }],
        };
        await renderSection();
        const table = await screen.findByRole('table', { name: 'Действующие баны' });
        expect(within(table).queryByRole('button', { name: NOT_COPY })).toBeNull();
      });

      it('says why a line of a player the panel has not seen cannot be adopted', async () => {
        body = { ...(body as object), bans: [{ ...FILE_LINE_BAN, player_id: null }] };
        await renderSection();
        const table = await screen.findByRole('table', { name: 'Действующие баны' });
        expect(within(table).queryByRole('button', { name: NOT_COPY })).toBeNull();
        expect(within(table).getByText('игрок неизвестен панели')).toBeInTheDocument();
      });
    });

    it('sends nothing until the dialog is confirmed, and says the ban reaches the published list', async () => {
      const dialog = await openDialog('Принять в журнал');
      expect(within(dialog).getByText(/Игре ничего не отправляется/)).toBeInTheDocument();
      expect(within(dialog).getByText(/попадает в список банов/)).toBeInTheDocument();
      expect(posts).toEqual([]);

      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Принять в журнал' }));
      });
      expect(posts).toEqual([
        {
          url: ADOPT_PATH,
          body: {
            observation_event_id: 'evt-1',
            reason: 'Принят из лога игры (админ: IngameAdmin)',
          },
        },
      ]);
      expect(
        await screen.findByText('Бан игрока InGameBanned принят в журнал.'),
      ).toBeInTheDocument();
    });

    it('sends nothing when the dialog is cancelled', async () => {
      const dialog = await openDialog('Принять в журнал');
      await act(async () => {
        fireEvent.click(
          within(dialog).getAllByRole('button', { name: 'Отмена' })[0] as HTMLElement,
        );
      });
      expect(posts).toEqual([]);
    });

    it('adopts and then reverts for «Принять и снять»', async () => {
      const dialog = await openDialog('Принять и снять');
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Принять и снять' }));
      });
      await waitFor(() => expect(posts).toHaveLength(2));
      expect(posts[1]).toEqual({
        url: '/api/v1/moderation-actions/act-new/revert',
        body: { reason: 'Снят после принятия в журнал из лога игры' },
      });
      expect(
        await screen.findByText('Бан игрока InGameBanned принят в журнал и снят.'),
      ).toBeInTheDocument();
    });

    it('says the ban stays adopted when the revert is refused', async () => {
      revertResponse = { status: 409, body: { error: 'external_server_unban_unsupported' } };
      const dialog = await openDialog('Принять и снять');
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Принять и снять' }));
      });
      expect(
        await screen.findByText(/Бан принят в журнал, но снять его не удалось/),
      ).toBeInTheDocument();
      expect(screen.getByText(/Это внешний сервер/)).toBeInTheDocument();
    });

    it('shows the API refusal in Russian and does not try to revert', async () => {
      adoptResponse = { status: 409, body: { error: 'ledger_ban_exists' } };
      const dialog = await openDialog('Принять и снять');
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Принять и снять' }));
      });
      expect(
        await screen.findByText(/У игрока уже есть действующий бан в журнале на этом сервере\./),
      ).toBeInTheDocument();
      expect(posts).toHaveLength(1);
    });
  });
});
