// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/clans/x'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));

const pageRenders = vi.hoisted(() => ({ count: 0 }));
// The page renders this card itself on every pass, so its count is the page's.
vi.mock('./PublicPageCard', () => ({
  default: () => {
    pageRenders.count += 1;
    return null;
  },
}));

import ClanDetailPage from './page';
import { formatSessionDuration } from './SessionClock';

const CLAN_ID = '00000000-0000-0000-0000-0000000000c1';
const STARTED_AT = '2026-10-11T11:58:00.000Z';

function json(body: unknown): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
}

function stubFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `/api/v1/clans/${CLAN_ID}?include=none`) {
        return json({
          id: CLAN_ID,
          name: 'Альфа',
          tags: ['ALF'],
          description: '',
          is_tag_protected: false,
          is_public: true,
          max_priority_slots: 10,
          priority_count: 0,
          priority_expires_at: null,
          primary_server_id: null,
        });
      }
      if (url === `/api/v1/clans/${CLAN_ID}/online`) {
        return json({
          clan_id: CLAN_ID,
          servers: [
            {
              server_id: 's1',
              server_name: 'Сервер',
              members: [{ player_id: 'p1', name: 'Боец', session_started_at: STARTED_AT }],
            },
          ],
        });
      }
      if (url.startsWith(`/api/v1/clans/${CLAN_ID}/matches`)) {
        return json({ clan_id: CLAN_ID, items: [], next_cursor: null, limit: 20 });
      }
      if (url === '/api/v1/servers') return json({ items: [] });
      if (url === '/api/v1/me') return json({ can_manage_clans: true });
      return Promise.resolve(new Response(null, { status: 404 }));
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('formatSessionDuration', () => {
  it('formats minutes and hours, clamps a future start and survives garbage', () => {
    const start = '2026-10-11T12:00:00.000Z';
    const at = (seconds: number) => Date.parse(start) + seconds * 1000;
    expect(formatSessionDuration(start, at(65))).toBe('01:05');
    expect(formatSessionDuration(start, at(3725))).toBe('1:02:05');
    expect(formatSessionDuration(start, at(-30))).toBe('00:00');
    expect(formatSessionDuration('not a date', at(0))).toBe('—');
  });
});

describe('ClanDetailPage session clock', () => {
  it('advances the session time every second without re-rendering the page', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-11T12:00:00.000Z'));
    stubFetch();
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <ClanDetailPage params={Promise.resolve({ id: CLAN_ID })} />
        </Suspense>,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(screen.getByText('Боец')).toBeInTheDocument();
    expect(screen.getByText('02:00')).toBeInTheDocument();
    const rendersAfterLoad = pageRenders.count;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    expect(screen.getByText('02:05')).toBeInTheDocument();
    expect(pageRenders.count).toBe(rendersAfterLoad);
  });
});
