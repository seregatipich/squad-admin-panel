// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ModerationHistorySection } from './ModerationHistorySection';

const VIEWER_ID = 'viewer-1';

function action(overrides: Record<string, unknown> = {}) {
  return {
    id: 'action-1',
    action_type: 'ban',
    reason: 'aimbot',
    context: {},
    report_id: null,
    created_at: '2026-07-27T10:00:00.000Z',
    reverted_at: null,
    server: { id: 'server-1', name: 'Main #1' },
    author: { kind: 'player', id: 'mod-1', name: 'Модератор Вася' },
    evidence: [],
    evidence_count: 0,
    ...overrides,
  };
}

function evidence(overrides: Record<string, unknown> = {}) {
  return {
    id: 'media-1',
    kind: 'video',
    external_url: null,
    original_filename: 'clip.mp4',
    mime_type: 'video/mp4',
    size_bytes: 1024,
    title: 'Аимбот на записи',
    linked_by_player_id: VIEWER_ID,
    linked_at: '2026-07-27T10:05:00.000Z',
    ...overrides,
  };
}

function stubFetch(body: unknown, status = 200) {
  const fetchMock = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
    Promise.resolve(new Response(JSON.stringify(body), { status })),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ModerationHistorySection', () => {
  it('renders the action list with type, reason, author, server and time', async () => {
    stubFetch({ actions: [action()] });

    render(<ModerationHistorySection playerId="player-1" viewerPlayerId={VIEWER_ID} />);
    expect(screen.getByRole('status')).toHaveTextContent('Загрузка истории модерации');

    await screen.findByText('Бан');
    expect(screen.getByRole('heading', { name: 'История модерации' })).toBeInTheDocument();
    expect(screen.getByText('1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Показать ещё' })).not.toBeInTheDocument();
    expect(screen.getByText('aimbot')).toBeInTheDocument();
    expect(screen.getByText(/Модератор Вася/)).toBeInTheDocument();
    expect(screen.getByText(/Main #1/)).toBeInTheDocument();
    expect(screen.getByText(/27\.07\.2026/)).toBeInTheDocument();
  });

  // Regression: the section fetched only the API's first page (50 rows) and presented it as the whole history.
  it('pages through the history with the cursor of the last row shown', async () => {
    const firstPage = Array.from({ length: 51 }, (_, index) =>
      action({ id: `action-${index + 1}`, reason: `reason-${index + 1}` }),
    );
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.includes('cursor=')
        ? { actions: [action({ id: 'action-51', reason: 'reason-51' })] }
        : { actions: firstPage };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<ModerationHistorySection playerId="player-1" viewerPlayerId={VIEWER_ID} />);
    await screen.findByText('reason-50');
    expect(screen.queryByText('reason-51')).not.toBeInTheDocument();
    expect(screen.getByText('50+')).toBeInTheDocument();
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      '/api/v1/players/player-1/moderation-actions?limit=51',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }));

    await screen.findByText('reason-51');
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      '/api/v1/players/player-1/moderation-actions?limit=51&cursor=action-50',
    );
    expect(screen.getByText('51')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Показать ещё' })).not.toBeInTheDocument();
  });

  it('shows the empty state when the player has no moderation actions', async () => {
    stubFetch({ actions: [] });

    render(<ModerationHistorySection playerId="player-1" viewerPlayerId={VIEWER_ID} />);
    await screen.findByText('Действий модерации нет');
  });

  it('hides entirely on 403', async () => {
    stubFetch({ error: 'forbidden' }, 403);

    const { container } = render(
      <ModerationHistorySection playerId="player-1" viewerPlayerId={VIEWER_ID} />,
    );
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('surfaces a transport error', async () => {
    stubFetch({ error: 'boom' }, 500);

    render(<ModerationHistorySection playerId="player-1" viewerPlayerId={VIEWER_ID} />);
    await screen.findByText('Не удалось загрузить историю модерации');
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
  });

  it('labels a system-issued action with its worker label', async () => {
    stubFetch({
      actions: [
        action({
          action_type: 'name_kick',
          author: { kind: 'system', label: 'banname-worker' },
          reason: null,
        }),
      ],
    });

    render(<ModerationHistorySection playerId="player-1" viewerPlayerId={VIEWER_ID} />);
    await screen.findByText('Кик за ник');
    expect(screen.getByText(/banname-worker/)).toBeInTheDocument();
  });

  it('marks a reverted action', async () => {
    stubFetch({ actions: [action({ reverted_at: '2026-07-27T12:00:00.000Z' })] });

    render(<ModerationHistorySection playerId="player-1" viewerPlayerId={VIEWER_ID} />);
    await screen.findByText('отменено');
  });

  it('marks an expired ban «истёк» and offers no unban for it', async () => {
    stubFetch({
      actions: [
        action({ id: 'live', in_force: true, reason: 'running ban' }),
        action({ id: 'old', in_force: false, reason: 'lapsed ban' }),
      ],
    });

    render(<ModerationHistorySection playerId="player-1" viewerPlayerId={VIEWER_ID} canUnban />);
    await screen.findByText('истёк');
    expect(screen.getAllByRole('button', { name: 'Разбанить' })).toHaveLength(1);
    const lapsed = screen.getByText('lapsed ban').closest('li') as HTMLElement;
    expect(within(lapsed).queryByRole('button', { name: 'Разбанить' })).toBeNull();
  });

  it('plays an uploaded video evidence clip inline through the media stream route', async () => {
    stubFetch({ actions: [action({ evidence: [evidence()], evidence_count: 1 })] });

    render(<ModerationHistorySection playerId="player-1" viewerPlayerId={VIEWER_ID} />);
    await screen.findByText('Аимбот на записи');

    const video = document.querySelector('video');
    expect(video).toBeInTheDocument();
    expect(video?.getAttribute('src')).toBe('/api/v1/media/media-1/stream');
  });

  it('renders image evidence inline and external-link evidence as an anchor', async () => {
    stubFetch({
      actions: [
        action({
          evidence: [
            evidence({ id: 'media-img', kind: 'image', title: 'Скриншот' }),
            evidence({
              id: 'media-ext',
              kind: 'external_link',
              external_url: 'https://clips.example.com/abc',
              title: null,
              original_filename: 'clip.mp4',
            }),
          ],
          evidence_count: 2,
        }),
      ],
    });

    render(<ModerationHistorySection playerId="player-1" viewerPlayerId={VIEWER_ID} />);
    await screen.findByText('Скриншот');

    const img = document.querySelector('img');
    expect(img?.getAttribute('src')).toBe('/api/v1/media/media-img/stream');

    const anchor = screen.getByRole('link', { name: 'https://clips.example.com/abc' });
    expect(anchor).toHaveAttribute('href', 'https://clips.example.com/abc');
  });

  it('hides «Открепить» on evidence linked by somebody else', async () => {
    stubFetch({
      actions: [
        action({
          evidence: [evidence({ linked_by_player_id: 'someone-else' })],
          evidence_count: 1,
        }),
      ],
    });

    render(<ModerationHistorySection playerId="player-1" viewerPlayerId={VIEWER_ID} />);
    await screen.findByText('Аимбот на записи');
    expect(screen.queryByRole('button', { name: 'Открепить' })).not.toBeInTheDocument();
  });

  // Regression: one click fired the DELETE with no confirmation.
  it('asks for confirmation and sends nothing when the operator backs out', async () => {
    const fetchMock = stubFetch({
      actions: [action({ evidence: [evidence()], evidence_count: 1 })],
    });

    render(<ModerationHistorySection playerId="player-1" viewerPlayerId={VIEWER_ID} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открепить' }));

    await screen.findByRole('heading', { name: 'Открепить доказательство?' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Отмена' })[0] as HTMLElement);

    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
    expect(screen.getByText('Аимбот на записи')).toBeInTheDocument();
  });

  it('detaches your own evidence link and drops it from the list', async () => {
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            actions: [action({ evidence: [evidence()], evidence_count: 1 })],
          }),
          { status: 200 },
        ),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const onEvidenceDetached = vi.fn();
    render(
      <ModerationHistorySection
        playerId="player-1"
        viewerPlayerId={VIEWER_ID}
        onEvidenceDetached={onEvidenceDetached}
      />,
    );
    const button = await screen.findByRole('button', { name: 'Открепить' });
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('button', { name: 'Открепить доказательство' }));

    await waitFor(() => expect(screen.queryByText('Аимбот на записи')).not.toBeInTheDocument());
    // Regression: the evidence section must learn about the detach.
    expect(onEvidenceDetached).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/media/media-1/links?entity_type=moderation_action&entity_id=action-1',
      expect.objectContaining({ method: 'DELETE' }),
    );
  });

  it('keeps the evidence and reports a refusal when detaching is forbidden', async () => {
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'forbidden', required: 'can_manage_media' }), {
            status: 403,
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            actions: [action({ evidence: [evidence()], evidence_count: 1 })],
          }),
          { status: 200 },
        ),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<ModerationHistorySection playerId="player-1" viewerPlayerId={VIEWER_ID} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Открепить' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Открепить доказательство' }));

    await screen.findByText('Недостаточно прав, чтобы открепить это доказательство.');
    expect(screen.getByText('Аимбот на записи')).toBeInTheDocument();
  });

  it('never offers «Открепить» when the viewer is not identified', async () => {
    stubFetch({
      actions: [action({ evidence: [evidence()], evidence_count: 1 })],
    });

    render(<ModerationHistorySection playerId="player-1" viewerPlayerId={null} />);
    await screen.findByText('Аимбот на записи');
    expect(screen.queryByRole('button', { name: 'Открепить' })).not.toBeInTheDocument();
  });

  describe('unban', () => {
    /** History reads answer the list; `/revert` answers with the next of `revert`, one per call. */
    function stubUnbanApi(revert: Array<() => Response>) {
      let calls = 0;
      const fetchMock = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
        if (String(input).includes('/revert')) {
          const answer = revert[Math.min(calls++, revert.length - 1)] as () => Response;
          return Promise.resolve(answer());
        }
        return Promise.resolve(
          new Response(JSON.stringify({ actions: [action()] }), { status: 200 }),
        );
      });
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    }

    const reply =
      (body: unknown, status = 200) =>
      () =>
        new Response(JSON.stringify(body), { status });

    function revertBodies(fetchMock: ReturnType<typeof stubUnbanApi>): unknown[] {
      return fetchMock.mock.calls
        .filter(([input]) => String(input).includes('/revert'))
        .map(([, init]) => JSON.parse(String(init?.body)));
    }

    async function openAndSubmit() {
      render(<ModerationHistorySection playerId="player-1" viewerPlayerId={VIEWER_ID} canUnban />);
      fireEvent.click(await screen.findByRole('button', { name: 'Разбанить' }));
      fireEvent.change(screen.getByLabelText('Причина разбана'), { target: { value: 'вручную' } });
      const dialog = screen.getByLabelText('Причина разбана').closest('dialog') as HTMLElement;
      await act(async () => {
        fireEvent.click(within(dialog).getByText('Разбанить'));
      });
      return dialog;
    }

    it('asks for an explicit acknowledgement after the API found no ban line, then sends it', async () => {
      const fetchMock = stubUnbanApi([
        reply({ error: 'ban_line_not_found' }, 409),
        reply({ unbanned_in_game: null }),
      ]);

      const dialog = await openAndSubmit();
      expect(revertBodies(fetchMock)).toEqual([{ reason: 'вручную' }]);
      const acknowledge = await within(dialog).findByRole('checkbox');

      await act(async () => {
        fireEvent.click(within(dialog).getByText('Разбанить'));
      });
      expect(revertBodies(fetchMock)).toHaveLength(1);
      expect(within(dialog).getByText(/Отметьте подтверждение/)).toBeInTheDocument();

      fireEvent.click(acknowledge);
      await act(async () => {
        fireEvent.click(within(dialog).getByText('Разбанить'));
      });
      expect(revertBodies(fetchMock)).toEqual([
        { reason: 'вручную' },
        { reason: 'вручную', acknowledge_ledger_only: true },
      ]);
      await waitFor(() => expect((dialog as HTMLDialogElement).open).toBe(false));
    });

    it('tells that the game drops a published-list ban at the next match start', async () => {
      stubUnbanApi([reply({ unbanned_in_game: null, ledger_only_reason: 'remote_list' })]);

      await openAndSubmit();

      expect(
        await screen.findByText('Бан убран из списка панели; игра применит это при старте матча'),
      ).toBeInTheDocument();
    });

    it('warns instead of reporting plain success when the game did not reload the ban list', async () => {
      stubUnbanApi([reply({ unbanned_in_game: false, removed_lines: 1 })]);

      await openAndSubmit();

      expect(
        await screen.findByText('Бан снят в панели, игра применит это при старте матча'),
      ).toBeInTheDocument();
    });
  });
});
