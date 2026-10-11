// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BalancerBrowser } from './BalancerBrowser';

const SETTINGS = {
  enabled: true,
  win_streak_threshold: 3,
  ticket_diff_threshold: 150,
  one_sided_rounds_threshold: 2,
  quorum: 5,
  pass_threshold_pct: 60,
  require_moderator_veto: false,
  prefer_squad_grouping: true,
  player_level_enabled: false,
};

const IMBALANCE_ITEM = {
  id: '019e0083-0000-7000-8000-0000000000d1',
  source_snapshot_id: 'snap-imbalance',
  server_id: '019e0083-0000-7000-8000-0000000000a1',
  layer: 'Yehorivka_RAAS_v1',
  gamemode: 'RAAS',
  mode: 'squad',
  status: 'open',
  generated_at: '2026-07-27T08:55:00.000Z',
  signals: { win_streak: 4, ticket_diff: -320, one_sided_rounds: 3 },
  proposal: [
    {
      subject_type: 'squad',
      subject_id: 'sq-alpha',
      label: 'Alpha',
      current_team: 1,
      target_team: 2,
      state: 'should_move',
    },
    {
      subject_type: 'squad',
      subject_id: 'sq-bravo',
      label: 'Bravo',
      current_team: 2,
      target_team: 2,
      state: 'on_target',
    },
    {
      subject_type: 'squad',
      subject_id: 'sq-charlie',
      label: 'Charlie',
      current_team: 1,
      target_team: 1,
      state: 'no_change',
    },
  ],
  evaluation: {
    triggered: true,
    reasons: [
      { kind: 'win_streak', observed: 4, threshold: 3 },
      { kind: 'ticket_diff', observed: 320, threshold: 150 },
    ],
  },
};

const HEALTHY_ITEM = {
  ...IMBALANCE_ITEM,
  id: '019e0083-0000-7000-8000-0000000000d2',
  source_snapshot_id: 'snap-healthy',
  evaluation: { triggered: false, reasons: [] },
};

/**
 * Routes the component's three endpoints to canned payloads. Returns the spy so
 * a test can assert the exact request the component made.
 */
function mockApi(options: {
  items?: unknown[];
  settings?: typeof SETTINGS;
  detail?: unknown;
  decisionStatus?: number;
  decisionBody?: unknown;
  proposalsFails?: boolean;
  /** Number of leading settings GETs that answer 500 before they succeed. */
  settingsFailures?: number;
  /** Holds the decision POST until the returned `release` is called. */
  holdDecision?: Promise<void>;
}) {
  let remainingSettingsFailures = options.settingsFailures ?? 0;
  const spy = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (url.startsWith('/api/v1/balancer/settings') && method === 'GET') {
      if (remainingSettingsFailures > 0) {
        remainingSettingsFailures -= 1;
        return new Response('boom', { status: 500 });
      }
      return new Response(JSON.stringify({ settings: options.settings ?? SETTINGS }), {
        status: 200,
      });
    }
    if (url.startsWith('/api/v1/balancer/settings')) {
      return new Response(JSON.stringify({ settings: options.settings ?? SETTINGS }), {
        status: 200,
      });
    }
    if (url.includes('/decision')) {
      await options.holdDecision;
      return new Response(JSON.stringify(options.decisionBody ?? { decision: 'acknowledge' }), {
        status: options.decisionStatus ?? 201,
      });
    }
    if (/\/api\/v1\/balancer\/proposals\/[^?]+$/.test(url) && method === 'GET') {
      return new Response(JSON.stringify(options.detail ?? { ...IMBALANCE_ITEM, decisions: [] }), {
        status: 200,
      });
    }
    if (options.proposalsFails) return new Response('boom', { status: 500 });
    return new Response(JSON.stringify({ items: options.items ?? [], next_cursor: null }), {
      status: 200,
    });
  });
  vi.stubGlobal('fetch', spy);
  return spy;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('BalancerBrowser empty state', () => {
  it('renders the "no upstream snapshot" state without breaking the page', async () => {
    mockApi({ items: [] });

    render(<BalancerBrowser canEdit />);

    expect(screen.getByRole('heading', { name: 'Балансировщик команд' })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText(/Снимков от экспортёра ещё не поступало/)).toBeInTheDocument();
    });
    expect(screen.getByText('Нет снимков по фильтру')).toBeInTheDocument();
  });
});

describe('BalancerBrowser healthy state', () => {
  it('reports "no imbalance" when a snapshot exists but no signal triggered', async () => {
    mockApi({ items: [HEALTHY_ITEM] });

    render(<BalancerBrowser canEdit />);

    await waitFor(() => {
      expect(screen.getByText(/Признаков дисбаланса нет/)).toBeInTheDocument();
    });
    expect(screen.getByText('В норме')).toBeInTheDocument();
    expect(screen.getByText('snap-healthy')).toBeInTheDocument();
  });
});

describe('BalancerBrowser imbalance state', () => {
  it('lists every triggered signal with its observed value and threshold', async () => {
    mockApi({ items: [IMBALANCE_ITEM] });

    render(<BalancerBrowser canEdit />);

    await waitFor(() => {
      expect(screen.getByText(/Есть снимки с превышением порогов/)).toBeInTheDocument();
    });
    expect(screen.getByText('Серия побед: 4 (порог 3)')).toBeInTheDocument();
    expect(screen.getByText('Разница тикетов: 320 (порог 150)')).toBeInTheDocument();
    // "Новое" is also a status-filter option; assert the row's own status cell.
    const row = screen.getByText('snap-imbalance').closest('tr');
    expect(within(row as HTMLElement).getByText('Новое')).toBeInTheDocument();
  });

  it('derives every diff row state from the payload enum alone', async () => {
    mockApi({ items: [IMBALANCE_ITEM] });

    render(<BalancerBrowser canEdit />);
    await waitFor(() => expect(screen.getByText('snap-imbalance')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Разобрать' }));

    await waitFor(() => expect(screen.getByText('Alpha')).toBeInTheDocument());
    const rowOf = (label: string) => screen.getByText(label).closest('tr') as HTMLElement;
    // Состояние строки названо словами, а не одним лишь цветом.
    expect(within(rowOf('Alpha')).getByText('Предлагается перевод')).toBeInTheDocument();
    expect(within(rowOf('Bravo')).getByText('На нужной стороне')).toBeInTheDocument();
    expect(within(rowOf('Charlie')).getByText('Без изменений')).toBeInTheDocument();
  });
});

describe('BalancerBrowser error state', () => {
  it('surfaces a failed proposals fetch instead of rendering a misleading empty state', async () => {
    mockApi({ proposalsFails: true });

    render(<BalancerBrowser canEdit />);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Сервер вернул ошибку (код 500).');
    });
    expect(screen.queryByText(/Снимков от экспортёра ещё не поступало/)).not.toBeInTheDocument();
    expect(screen.queryByText('Нет снимков по фильтру')).not.toBeInTheDocument();
  });
});

describe('BalancerBrowser proposal mode toggle', () => {
  it('disables the player-level mode while player_level_enabled is off', async () => {
    mockApi({ items: [] });

    render(<BalancerBrowser canEdit />);

    await waitFor(() => expect(screen.getByRole('tab', { name: 'По игрокам' })).toBeDisabled());
    expect(screen.getByRole('tab', { name: 'По отрядам' })).toBeEnabled();
  });

  it('requests mode=player once the rules allow the player-level mode', async () => {
    const spy = mockApi({
      items: [],
      settings: { ...SETTINGS, player_level_enabled: true },
    });

    render(<BalancerBrowser canEdit />);
    await waitFor(() => expect(screen.getByRole('tab', { name: 'По игрокам' })).toBeEnabled());
    fireEvent.click(screen.getByRole('tab', { name: 'По игрокам' }));

    await waitFor(() => {
      expect(spy.mock.calls.some(([url]) => String(url).includes('mode=player'))).toBe(true);
    });
  });
});

describe('BalancerBrowser decisions', () => {
  it('posts an acknowledgement for the opened snapshot and reports the new status', async () => {
    const spy = mockApi({
      items: [IMBALANCE_ITEM],
      decisionBody: { decision: 'acknowledge', status: 'reviewed' },
    });

    render(<BalancerBrowser canEdit />);
    await waitFor(() => expect(screen.getByText('snap-imbalance')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Разобрать' }));
    await waitFor(() => expect(screen.getByText('Alpha')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Принять к сведению' }));

    await waitFor(() => {
      expect(screen.getByText('Решение сохранено: Принято к сведению')).toBeInTheDocument();
    });
    const decisionCall = spy.mock.calls.find(([url]) => String(url).includes('/decision'));
    expect(decisionCall?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(decisionCall?.[1]?.body)).decision).toBe('acknowledge');
  });

  it('sends no veto fields with an acknowledgement', async () => {
    const spy = mockApi({ items: [IMBALANCE_ITEM] });

    render(<BalancerBrowser canEdit />);
    await waitFor(() => expect(screen.getByText('snap-imbalance')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Разобрать' }));
    await waitFor(() => expect(screen.getByText('Alpha')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Принять к сведению' }));

    await waitFor(() => expect(screen.getByText(/Решение сохранено/)).toBeInTheDocument());
    const decisionCall = spy.mock.calls.find(([url]) => String(url).includes('/decision'));
    const sent = JSON.parse(String(decisionCall?.[1]?.body));
    expect(sent).toEqual({ decision: 'acknowledge' });
  });

  it('blocks a veto without a comment before calling the API', async () => {
    const spy = mockApi({ items: [IMBALANCE_ITEM] });

    render(<BalancerBrowser canEdit />);
    await waitFor(() => expect(screen.getByText('snap-imbalance')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Разобрать' }));
    await waitFor(() => expect(screen.getByText('Alpha')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Вето' }));

    await waitFor(() => {
      expect(screen.getByText('Для вето нужен комментарий')).toBeInTheDocument();
    });
    expect(spy.mock.calls.some(([url]) => String(url).includes('/decision'))).toBe(false);
  });

  it('maps a known API error code to a Russian message', async () => {
    mockApi({
      items: [IMBALANCE_ITEM],
      decisionStatus: 400,
      decisionBody: { error: 'unauthenticated' },
    });

    render(<BalancerBrowser canEdit />);
    await waitFor(() => expect(screen.getByText('snap-imbalance')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Разобрать' }));
    await waitFor(() => expect(screen.getByText('Alpha')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Отклонить' }));

    await waitFor(() => {
      expect(screen.getByText('Сессия истекла, войдите заново')).toBeInTheDocument();
    });
  });

  it('reports the HTTP status when a proxy answers with a non-JSON body', async () => {
    mockApi({ items: [IMBALANCE_ITEM], decisionStatus: 502, decisionBody: undefined });
    const base = globalThis.fetch as unknown as (u: string, i?: RequestInit) => Promise<Response>;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
      url.includes('/decision') ? new Response('<html>', { status: 502 }) : base(url, init),
    );

    render(<BalancerBrowser canEdit />);
    await waitFor(() => expect(screen.getByText('snap-imbalance')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Разобрать' }));
    await waitFor(() => expect(screen.getByText('Alpha')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Отклонить' }));

    await waitFor(() =>
      expect(screen.getByText('Сервер вернул ошибку (код 502).')).toBeInTheDocument(),
    );
  });

  it('explains a superseded snapshot instead of showing HTTP 409', async () => {
    mockApi({
      items: [IMBALANCE_ITEM],
      decisionStatus: 409,
      decisionBody: { error: 'proposal_superseded' },
    });

    render(<BalancerBrowser canEdit />);
    await waitFor(() => expect(screen.getByText('snap-imbalance')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Разобрать' }));
    await waitFor(() => expect(screen.getByText('Alpha')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Отклонить' }));

    await waitFor(() => {
      expect(screen.getByText(/Снимок устарел/)).toBeInTheDocument();
    });
    expect(screen.queryByText(/409/)).not.toBeInTheDocument();
  });

  it('sends one decision when the button is clicked twice while the first is in flight', async () => {
    let release = () => {};
    const holdDecision = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = mockApi({ items: [IMBALANCE_ITEM], holdDecision });

    render(<BalancerBrowser canEdit />);
    await waitFor(() => expect(screen.getByText('snap-imbalance')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Разобрать' }));
    await waitFor(() => expect(screen.getByText('Alpha')).toBeInTheDocument());
    const acknowledge = screen.getByRole('button', { name: 'Принять к сведению' });
    fireEvent.click(acknowledge);
    fireEvent.click(acknowledge);
    await waitFor(() => expect(acknowledge).toBeDisabled());
    release();

    await waitFor(() => expect(screen.getByText(/Решение сохранено/)).toBeInTheDocument());
    const decisions = spy.mock.calls.filter(([url]) => String(url).includes('/decision'));
    expect(decisions).toHaveLength(1);
  });

  it('locks every write control for a viewer without balancer:edit', async () => {
    mockApi({ items: [IMBALANCE_ITEM] });

    render(<BalancerBrowser canEdit={false} />);

    await waitFor(() => expect(screen.getByText('snap-imbalance')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Сохранить правила' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Разобрать' }));
    await waitFor(() => expect(screen.getByText('Alpha')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Принять к сведению' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Вето' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Отклонить' })).toBeDisabled();
  });
});

describe('BalancerBrowser rules form', () => {
  it('PUTs the edited thresholds and confirms the save', async () => {
    const spy = mockApi({ items: [] });

    render(<BalancerBrowser canEdit />);
    await waitFor(() => expect(screen.getByLabelText(/Серия побед/)).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText(/Серия побед/), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить правила' }));

    await waitFor(() => expect(screen.getByText('Правила сохранены')).toBeInTheDocument());
    const putCall = spy.mock.calls.find(([, init]) => (init as RequestInit)?.method === 'PUT');
    expect(JSON.parse(String((putCall?.[1] as RequestInit).body)).win_streak_threshold).toBe(7);
  });

  it('does not let the 8s settings poll clobber an unsaved edit (#493)', async () => {
    mockApi({ items: [] });

    // Captures the poll interval's own callback so it can be invoked directly
    // — avoids mixing fake timers with testing-library's own setTimeout-based
    // polling (`findBy*`/`waitFor`), which fight each other.
    const captured: { pollTick: (() => void) | null } = { pollTick: null };
    const setIntervalSpy = vi
      .spyOn(window, 'setInterval')
      .mockImplementation((handler: TimerHandler, timeout?: number) => {
        // The component's own 8s poll — not vitest/testing-library's unrelated
        // internal intervals, which also go through window.setInterval here.
        if (timeout === 8000 && captured.pollTick === null) {
          captured.pollTick = handler as () => void;
        }
        return 0 as unknown as ReturnType<typeof setInterval>;
      });

    render(<BalancerBrowser canEdit />);
    const field = (await screen.findByLabelText(/Серия побед/)) as HTMLInputElement;
    expect(field.value).toBe('3');
    expect(captured.pollTick).not.toBeNull();

    fireEvent.change(field, { target: { value: '7' } });
    expect(field.value).toBe('7');

    // Fire the poll tick (as if 8s had elapsed) while the edit is unsaved,
    // then let its fetch round-trips settle.
    captured.pollTick?.();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect((screen.getByLabelText(/Серия побед/) as HTMLInputElement).value).toBe('7');
    setIntervalSpy.mockRestore();
  });

  it('keeps Save locked and offers a retry when the stored rules failed to load', async () => {
    const spy = mockApi({ items: [], settingsFailures: 1 });

    render(<BalancerBrowser canEdit />);

    await waitFor(() => {
      expect(screen.getByText('Не удалось загрузить правила')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Сохранить правила' })).toBeDisabled();
    expect(screen.getByLabelText(/Серия побед/)).toBeDisabled();

    fireEvent.click(screen.getAllByRole('button', { name: 'Повторить' })[0] as HTMLElement);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Сохранить правила' })).toBeEnabled();
    });
    expect(screen.queryByText('Не удалось загрузить правила')).not.toBeInTheDocument();
    expect(spy.mock.calls.some(([, init]) => (init as RequestInit)?.method === 'PUT')).toBe(false);
  });

  it('refuses to save an emptied threshold and names the field', async () => {
    const spy = mockApi({ items: [] });

    render(<BalancerBrowser canEdit />);
    await waitFor(() => expect(screen.getByLabelText(/Серия побед/)).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText(/Серия побед/), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить правила' }));

    await waitFor(() => {
      expect(screen.getByText('Поле «Серия побед»: допустимо от 1 до 100')).toBeInTheDocument();
    });
    expect(spy.mock.calls.some(([, init]) => (init as RequestInit)?.method === 'PUT')).toBe(false);
  });
});

describe('BalancerBrowser list state', () => {
  it('tells the operator when the list is truncated by the page limit', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      url.startsWith('/api/v1/balancer/settings')
        ? new Response(JSON.stringify({ settings: SETTINGS }), { status: 200 })
        : new Response(JSON.stringify({ items: [IMBALANCE_ITEM], next_cursor: 'abc' }), {
            status: 200,
          }),
    );

    render(<BalancerBrowser canEdit />);

    await waitFor(() => {
      expect(screen.getByText(/Показаны последние 25 снимков/)).toBeInTheDocument();
    });
  });
});
