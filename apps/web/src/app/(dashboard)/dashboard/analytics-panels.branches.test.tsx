// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/dashboard'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: unknown; children: ReactNode }) => (
    <a href={typeof href === 'string' ? href : '#'} {...rest}>
      {children}
    </a>
  ),
}));

import { AnalyticsPanel } from './analytics-panel';

const SERVERS = [{ id: 's1', display_name: 'Main' }];

const ANALYTICS = {
  server_id: null,
  from: '2026-07-17T00:00:00.000Z',
  to: '2026-07-24T00:00:00.000Z',
  summary: {
    total_matches: 1234,
    total_online_hours: 56.7,
    unique_players: 89,
    avg_match_duration_seconds: 1830,
  },
  // Include a zero and a positive hour to exercise the bar-height ternary both ways.
  peak_by_hour: [
    { hour: 0, peak_players: 0 },
    { hour: 1, peak_players: 12 },
  ],
  // unknown: 0 exercises the `seg.count > 0` filter's false branch.
  match_outcomes: { team1: 10, team2: 8, draw: 2, unknown: 0, total: 20 },
  popular_maps: [
    { map: 'Yehorivka', matches: 12 },
    { map: 'Narva', matches: 5 },
  ],
  popular_layers: [{ layer: 'AAS v1', matches: 9 }],
};

const ANALYTICS_EMPTY = {
  ...ANALYTICS,
  summary: { ...ANALYTICS.summary, total_matches: 0, avg_match_duration_seconds: null },
  match_outcomes: { team1: 0, team2: 0, draw: 0, unknown: 0, total: 0 },
  popular_maps: [],
  popular_layers: [],
};

let analyticsResponse: { status: number; body: unknown } = { status: 200, body: ANALYTICS };

function installFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      const url = String(input);
      if (url.startsWith('/api/v1/analytics/dashboard')) {
        return Promise.resolve(
          new Response(JSON.stringify(analyticsResponse.body), {
            status: analyticsResponse.status,
          }),
        );
      }
      return Promise.resolve(new Response('nf', { status: 404 }));
    }),
  );
}

let createObjectURLMock: ReturnType<typeof vi.fn>;
let revokeObjectURLMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  analyticsResponse = { status: 200, body: ANALYTICS };
  installFetch();
  createObjectURLMock = vi.fn(() => 'blob:mock');
  revokeObjectURLMock = vi.fn();
  (URL as unknown as { createObjectURL: unknown }).createObjectURL = createObjectURLMock;
  (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = revokeObjectURLMock;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    // The anchor must be attached to the document at click time (some browsers skip a detached download).
    expect(document.body.contains(this)).toBe(true);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  (URL as unknown as { createObjectURL?: unknown }).createObjectURL = undefined;
  (URL as unknown as { revokeObjectURL?: unknown }).revokeObjectURL = undefined;
});

async function mount(node: ReactElement) {
  await act(async () => {
    render(node);
  });
}

describe('AnalyticsPanel — branch coverage', () => {
  it('renders the full dashboard once the post-mount range is set and data loads', async () => {
    await mount(<AnalyticsPanel servers={SERVERS} />);
    expect(await screen.findByText('Матчей')).toBeInTheDocument();
    expect(screen.getByText('Популярные карты')).toBeInTheDocument();
    expect(screen.getByText('Yehorivka')).toBeInTheDocument();
    expect(screen.getByText(/Исходы матчей \(20\)/)).toBeInTheDocument();
  });

  it('renders empty outcome and ranked-bar states', async () => {
    analyticsResponse = { status: 200, body: ANALYTICS_EMPTY };
    await mount(<AnalyticsPanel servers={SERVERS} />);
    expect(await screen.findByText('Матчей за период нет.')).toBeInTheDocument();
    expect(screen.getAllByText('Нет данных.').length).toBeGreaterThanOrEqual(2);
  });

  it('shows the error branch when the request fails', async () => {
    analyticsResponse = { status: 500, body: {} };
    await mount(<AnalyticsPanel servers={SERVERS} />);
    expect(await screen.findByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
  });

  it('offers a retry that re-runs the request after a failure', async () => {
    analyticsResponse = { status: 500, body: {} };
    await mount(<AnalyticsPanel servers={SERVERS} />);
    await screen.findByText('Сервер вернул ошибку (код 500).');

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const before = fetchMock.mock.calls.length;
    analyticsResponse = { status: 200, body: ANALYTICS };
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    });

    expect(fetchMock.mock.calls.length).toBeGreaterThan(before);
    expect(await screen.findByText('Матчей')).toBeInTheDocument();
  });

  it('exports JSON when data is present', async () => {
    await mount(<AnalyticsPanel servers={SERVERS} />);
    await screen.findByText('Матчей');
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'JSON' }));
    });
    expect(createObjectURLMock).toHaveBeenCalledTimes(1);
    // Regression: revoking in the same tick as click() risks an empty download in some browsers.
    expect(revokeObjectURLMock).not.toHaveBeenCalled();
    // The revoke is deferred to a timer; flush it before afterEach tears down the URL mocks.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:mock');
  });
});

describe('AnalyticsPanel — CSV link follows the data on screen', () => {
  it('is disabled while the changed server loads and then targets that server', async () => {
    let releaseSecond: (response: Response) => void = () => {};
    let analyticsCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string) => {
        if (!String(input).startsWith('/api/v1/analytics/dashboard')) {
          return Promise.resolve(new Response('nf', { status: 404 }));
        }
        analyticsCalls += 1;
        if (analyticsCalls === 2) {
          return new Promise<Response>((resolve) => {
            releaseSecond = resolve;
          });
        }
        return Promise.resolve(new Response(JSON.stringify(ANALYTICS), { status: 200 }));
      }),
    );
    await mount(<AnalyticsPanel servers={SERVERS} />);
    const firstLink = await screen.findByRole('link', { name: 'CSV' });
    expect(firstLink.getAttribute('href')).not.toContain('server_id=');

    const serverId = SERVERS[0]?.id ?? '';
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Сервер'), { target: { value: serverId } });
    });

    expect(screen.queryByRole('link', { name: 'CSV' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'CSV' })).toBeDisabled();

    await act(async () => {
      releaseSecond(new Response(JSON.stringify(ANALYTICS), { status: 200 }));
    });
    const secondLink = await screen.findByRole('link', { name: 'CSV' });
    expect(secondLink.getAttribute('href')).toContain(`server_id=${serverId}`);
  });

  it('is disabled after a failed load instead of exporting a window nobody sees', async () => {
    analyticsResponse = { status: 500, body: {} };
    await mount(<AnalyticsPanel servers={SERVERS} />);
    await screen.findByText('Сервер вернул ошибку (код 500).');

    expect(screen.queryByRole('link', { name: 'CSV' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'CSV' })).toBeDisabled();
  });

  it('names a missing permission instead of a bare status', async () => {
    analyticsResponse = { status: 403, body: { error: 'forbidden' } };
    await mount(<AnalyticsPanel servers={SERVERS} />);

    expect(
      await screen.findByText('Недостаточно прав для просмотра аналитики.'),
    ).toBeInTheDocument();
  });
});
