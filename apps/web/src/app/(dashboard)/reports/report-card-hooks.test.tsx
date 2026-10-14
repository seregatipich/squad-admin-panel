// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReportListItem } from '@/lib/live-bus';
import { json } from '@/test-support';
import {
  useLinkedActions,
  useReportActionModal,
  useReporterNotify,
  useSquadPermissions,
} from './report-card-hooks';

const TARGET_ID = 'b1e2c3d4-0000-0000-0000-000000000001';

function makeReport(overrides: Partial<ReportListItem> = {}): ReportListItem {
  return {
    id: 'r1',
    server_id: 'server-1',
    reporter_player_id: 'reporter-1',
    target_player_id: TARGET_ID,
    target_raw: null,
    body: 'Cheating',
    source: 'ui',
    status: 'pending',
    handler_player_id: null,
    resolution_note: null,
    created_at: '2026-07-01T00:00:00.000Z',
    claimed_at: null,
    resolved_at: null,
    server_name: 'Test server',
    server_slug: 'test-server',
    reporter_name: 'Reporter',
    target_name: 'Target',
    handler_name: null,
    evidence: [],
    evidence_count: 0,
    ...overrides,
  };
}

type Route = (init?: RequestInit) => Response | Promise<Response>;

/** Answers by `METHOD path`; an unrouted request fails the test. Returns the recorded calls. */
function stubApi(routes: Record<string, Route>) {
  const calls: Array<{ key: string; init?: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(input)}`;
      calls.push({ key, init });
      const route = routes[key];
      if (!route) return Promise.reject(new Error(`unexpected fetch: ${key}`));
      return Promise.resolve(route(init));
    }),
  );
  return calls;
}

function bodyOf(call: { init?: RequestInit } | undefined): unknown {
  return JSON.parse(String(call?.init?.body));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useLinkedActions', () => {
  it('loads the linked actions on first open only', async () => {
    const calls = stubApi({
      'GET /api/v1/reports/r1/actions': () => json({ actions: [{ id: 'a1' }] }),
    });
    const { result } = renderHook(() => useLinkedActions('r1'));

    act(() => result.current.toggle());
    await waitFor(() => expect(result.current.actions).toEqual([{ id: 'a1' }]));
    expect(result.current.open).toBe(true);

    act(() => result.current.toggle());
    act(() => result.current.toggle());

    expect(result.current.open).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('shows a Russian caption when the load fails', async () => {
    stubApi({
      'GET /api/v1/reports/r1/actions': () => json({ error: 'report_not_found' }, 404),
    });
    const { result } = renderHook(() => useLinkedActions('r1'));

    act(() => result.current.toggle());

    await waitFor(() =>
      expect(result.current.error).toBe('Жалоба не найдена: возможно, она уже удалена.'),
    );
    expect(result.current.actions).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('retries after a failure when the section is reopened', async () => {
    let attempt = 0;
    stubApi({
      'GET /api/v1/reports/r1/actions': () =>
        ++attempt === 1 ? json({ error: 'x' }, 500) : json({ actions: [] }),
    });
    const { result } = renderHook(() => useLinkedActions('r1'));

    act(() => result.current.toggle());
    await waitFor(() => expect(result.current.error).not.toBeNull());
    act(() => result.current.toggle());
    act(() => result.current.toggle());

    await waitFor(() => expect(result.current.actions).toEqual([]));
    expect(result.current.error).toBeNull();
  });
});

describe('useSquadPermissions', () => {
  it('returns the operator squad permissions once loaded', async () => {
    stubApi({ 'GET /api/v1/me': () => json({ squad_permissions: ['kick'] }) });
    const { result } = renderHook(() => useSquadPermissions());

    expect(result.current).toBeNull();
    await waitFor(() => expect(result.current).toEqual(['kick']));
  });

  it('treats a profile without squad permissions as an empty list', async () => {
    stubApi({ 'GET /api/v1/me': () => json({}) });
    const { result } = renderHook(() => useSquadPermissions());

    await waitFor(() => expect(result.current).toEqual([]));
  });

  it('stays null when the lookup fails, so controls stay enabled', async () => {
    const calls = stubApi({ 'GET /api/v1/me': () => json({}, 500) });
    const { result } = renderHook(() => useSquadPermissions());

    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => {});
    expect(result.current).toBeNull();
  });

  it('shares one in-flight request between cards mounting together', async () => {
    const calls = stubApi({ 'GET /api/v1/me': () => json({ squad_permissions: ['ban'] }) });
    const first = renderHook(() => useSquadPermissions());
    const second = renderHook(() => useSquadPermissions());

    await waitFor(() => expect(first.result.current).toEqual(['ban']));
    await waitFor(() => expect(second.result.current).toEqual(['ban']));
    expect(calls).toHaveLength(1);
  });
});

describe('useReportActionModal', () => {
  it('opens with the report body as the reason, capped at the limit', () => {
    stubApi({});
    const { result } = renderHook(() =>
      useReportActionModal(makeReport({ body: 'x'.repeat(500) }), vi.fn()),
    );

    act(() => result.current.open('warn'));

    expect(result.current.type).toBe('warn');
    expect(result.current.reason).toHaveLength(300);
    expect(result.current.banLength).toBe('0');
  });

  it('requires a reason', async () => {
    const calls = stubApi({});
    const { result } = renderHook(() => useReportActionModal(makeReport(), vi.fn()));
    act(() => result.current.open('kick'));
    act(() => result.current.setReason('   '));

    await act(() => result.current.submit());

    expect(result.current.error).toBe('Укажите причину.');
    expect(calls).toHaveLength(0);
  });

  it('rejects a malformed ban length without calling the API', async () => {
    const calls = stubApi({ [`GET /api/v1/players/${TARGET_ID}/ban-alt-warning`]: () => json({}) });
    const { result } = renderHook(() => useReportActionModal(makeReport(), vi.fn()));
    act(() => result.current.open('ban'));
    act(() => result.current.setBanLength('soon'));
    await waitFor(() => expect(result.current.banAltWarningLoading).toBe(false));
    const callsBefore = calls.length;

    await act(() => result.current.submit());

    expect(result.current.error).toBe('Некорректный срок бана.');
    expect(calls).toHaveLength(callsBefore);
  });

  it('posts a warning, closes the modal and notifies the card', async () => {
    const onSubmitted = vi.fn();
    const calls = stubApi({ 'POST /api/v1/reports/r1/actions': () => json({ ok: true }) });
    const { result } = renderHook(() => useReportActionModal(makeReport(), onSubmitted));
    act(() => result.current.open('warn'));
    act(() => result.current.setReason('  Читы  '));

    await act(() => result.current.submit());

    expect(bodyOf(calls[0])).toEqual({ action_type: 'warn', reason: 'Читы' });
    expect(result.current.type).toBeNull();
    expect(onSubmitted).toHaveBeenCalledTimes(1);
  });

  it('posts a ban with the length and the alts the operator ticked', async () => {
    const calls = stubApi({
      [`GET /api/v1/players/${TARGET_ID}/ban-alt-warning`]: () =>
        json({
          can_view_ips: true,
          confirmed_count: 1,
          candidate_count: 0,
          confirmed: [{ player_id: 'alt-1', name: 'Alt', online: false, has_active_ban: false }],
          candidates: [],
        }),
      'POST /api/v1/reports/r1/actions': () => json({ ok: true }),
    });
    const { result } = renderHook(() => useReportActionModal(makeReport(), vi.fn()));
    act(() => result.current.open('ban'));
    await waitFor(() => expect(result.current.banAltWarning?.confirmed).toHaveLength(1));
    act(() => result.current.setBanLength('3d'));
    act(() => result.current.toggleAlt('alt-1'));
    act(() => result.current.toggleAlt('alt-2'));
    act(() => result.current.toggleAlt('alt-2'));

    await act(() => result.current.submit());

    const post = calls.find((call) => call.key.startsWith('POST'));
    expect(bodyOf(post)).toEqual({
      action_type: 'ban',
      reason: 'Cheating',
      ban_length: '3d',
      also_player_ids: ['alt-1'],
    });
  });

  it('does not look up alts for a report without a resolved target', () => {
    const calls = stubApi({});
    const { result } = renderHook(() =>
      useReportActionModal(makeReport({ target_player_id: null }), vi.fn()),
    );

    act(() => result.current.open('ban'));

    expect(calls).toHaveLength(0);
  });

  it('continues without alt data when the warning lookup fails', async () => {
    stubApi({
      [`GET /api/v1/players/${TARGET_ID}/ban-alt-warning`]: () => json({}, 503),
    });
    const { result } = renderHook(() => useReportActionModal(makeReport(), vi.fn()));

    act(() => result.current.open('ban'));

    await waitFor(() => expect(result.current.banAltWarningError).toBe('HTTP 503'));
    expect(result.current.banAltWarning).toBeNull();
  });

  it('keeps the modal open and explains a rejected action', async () => {
    stubApi({
      'POST /api/v1/reports/r1/actions': () => json({ error: 'target_offline' }, 409),
    });
    const onSubmitted = vi.fn();
    const { result } = renderHook(() => useReportActionModal(makeReport(), onSubmitted));
    act(() => result.current.open('kick'));

    await act(() => result.current.submit());

    expect(result.current.type).toBe('kick');
    expect(result.current.error).toContain('Игрок сейчас не на сервере');
    expect(result.current.busy).toBe(false);
    expect(onSubmitted).not.toHaveBeenCalled();
  });

  it('resets the previous attempt when it is reopened', async () => {
    stubApi({ 'POST /api/v1/reports/r1/actions': () => json({ error: 'action_failed' }, 502) });
    const { result } = renderHook(() => useReportActionModal(makeReport(), vi.fn()));
    act(() => result.current.open('kick'));
    await act(() => result.current.submit());
    expect(result.current.error).not.toBeNull();

    act(() => result.current.open('warn'));

    expect(result.current.error).toBeNull();
    expect(result.current.selectedAltIds).toEqual([]);
  });

  it('does nothing when submitted while closed', async () => {
    const calls = stubApi({});
    const { result } = renderHook(() => useReportActionModal(makeReport(), vi.fn()));

    await act(() => result.current.submit());

    expect(calls).toHaveLength(0);
  });
});

describe('useReporterNotify', () => {
  it('sends the chosen template and confirms', async () => {
    const calls = stubApi({
      'POST /api/v1/reports/r1/notify-reporter': () => json({ ok: true }),
    });
    const { result } = renderHook(() => useReporterNotify('r1'));
    act(() => result.current.setTemplate('resolved'));

    await act(() => result.current.submit());

    expect(bodyOf(calls[0])).toEqual({ template: 'resolved' });
    expect(result.current.message).toEqual({ kind: 'ok', text: 'Уведомление отправлено.' });
    expect(result.current.busy).toBe(false);
  });

  it('says the reporter is offline on 409', async () => {
    stubApi({ 'POST /api/v1/reports/r1/notify-reporter': () => json({}, 409) });
    const { result } = renderHook(() => useReporterNotify('r1'));

    await act(() => result.current.submit());

    expect(result.current.message).toEqual({ kind: 'err', text: 'Репортёр не в сети' });
  });

  it('describes any other failure and lets the operator dismiss the message', async () => {
    stubApi({
      'POST /api/v1/reports/r1/notify-reporter': () => json({ error: 'forbidden' }, 403),
    });
    const { result } = renderHook(() => useReporterNotify('r1'));

    await act(() => result.current.submit());
    expect(result.current.message).toEqual({
      kind: 'err',
      text: 'Недостаточно прав для этого действия.',
    });

    act(() => result.current.dismissMessage());
    expect(result.current.message).toBeNull();
  });
});
