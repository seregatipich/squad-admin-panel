// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LiveEvent } from '@/lib/live-bus';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { EvidenceSection } from './EvidenceSection';

// The section is behind `playerEvidence` (off by default); these suites test it switched on.
vi.mock('@/lib/features', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/features')>()),
  isFeatureEnabled: () => true,
}));

vi.mock('@/lib/use-live-bus', () => ({ useLiveSubscription: vi.fn() }));

type MediaUploadedEvent = Extract<LiveEvent, { type: 'media.uploaded' }>;

let uploadedHandler: ((event: MediaUploadedEvent) => void) | undefined;

const EVIDENCE_RESPONSE = {
  items: [
    {
      link: {
        id: 'link-1',
        entity_type: 'moderation_action',
        entity_id: 'action-1',
        created_at: '2026-07-09T10:00:00.000Z',
      },
      media: {
        id: 'media-1',
        kind: 'video',
        original_filename: 'clip.mp4',
        external_url: null,
        title: 'Аимбот на записи',
        upload_token_id: null,
        uploader_player_id: 'admin-1',
      },
    },
  ],
};

const ANONYMOUS_EVIDENCE_RESPONSE = {
  items: [
    {
      link: {
        id: 'link-2',
        entity_type: 'player',
        entity_id: 'player-1',
        created_at: '2026-07-10T10:00:00.000Z',
      },
      media: {
        id: 'media-2',
        kind: 'image',
        original_filename: 'proof.png',
        external_url: null,
        title: null,
        upload_token_id: 'token-9',
        uploader_player_id: null,
      },
    },
  ],
};

/** Stubs `fetch` with a URL-dispatched handler so list loads and mints can differ. */
function stubFetch(handler: (url: string, init?: RequestInit) => Response): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => Promise.resolve(handler(url, init))),
  );
}

function listOnly(body: unknown, status = 200) {
  return () => new Response(JSON.stringify(body), { status });
}

const LIST_URL = '/api/v1/players/player-1/media';

/** Fetch stub for the live-event tests: the evidence list for the list URL, an empty list elsewhere. */
function stubList() {
  const fetchMock = vi.fn((url: string) =>
    Promise.resolve(
      new Response(JSON.stringify(url === LIST_URL ? EVIDENCE_RESPONSE : { items: [] }), {
        status: 200,
      }),
    ),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** Number of evidence-list loads, ignoring any other request the section's children make. */
function listLoads(fetchMock: ReturnType<typeof stubList>): number {
  return fetchMock.mock.calls.filter(([url]) => url === LIST_URL).length;
}

beforeEach(() => {
  vi.mocked(useLiveSubscription).mockImplementation((_type, handler) => {
    uploadedHandler = handler as (event: MediaUploadedEvent) => void;
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  uploadedHandler = undefined;
});

describe('EvidenceSection', () => {
  // The card renders every video's timecodes from the listing, without a request per video.
  it('renders each video timecodes from the listing alone', async () => {
    const fetchMock = vi.fn((_url: string) =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            can_manage_media: false,
            items: [
              {
                ...EVIDENCE_RESPONSE.items[0],
                timecodes: [
                  {
                    id: 'tc-1',
                    media_file_id: 'media-1',
                    offset_seconds: 83.5,
                    note: 'аим на дальней',
                    created_by_player_id: null,
                    created_at: '2026-07-09T10:00:00.000Z',
                    can_edit: false,
                  },
                ],
              },
            ],
          }),
          { status: 200 },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(<EvidenceSection playerId="player-1" />);

    expect(
      await screen.findByRole('button', { name: 'Перейти к 1:23.5: аим на дальней' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Изменить' })).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([LIST_URL]);
  });

  // Regression: a detach in «История модерации» must reach this list.
  it('reloads the list when the page bumps refreshKey', async () => {
    const fetchMock = stubList();

    const { rerender } = render(<EvidenceSection playerId="player-1" refreshKey={0} />);
    await screen.findByText('Аимбот на записи');
    const loadsBefore = listLoads(fetchMock);

    rerender(<EvidenceSection playerId="player-1" refreshKey={1} />);

    await waitFor(() => expect(listLoads(fetchMock)).toBe(loadsBefore + 1));
  });

  it('is a valid React component', () => {
    expect(EvidenceSection).toBeDefined();
    expect(typeof EvidenceSection).toBe('function');
  });

  it('renders the evidence list from a mocked fetch', async () => {
    stubFetch(listOnly(EVIDENCE_RESPONSE));

    render(<EvidenceSection playerId="player-1" />);
    expect(screen.getByRole('status')).toHaveTextContent('Загрузка доказательств');

    await screen.findByText('Аимбот на записи');
    const heading = screen.getByRole('heading', { name: 'Доказательства' });
    expect(heading.parentElement).toHaveTextContent('1');
  });

  it('hides entirely on 403', async () => {
    stubFetch(listOnly({ error: 'forbidden' }, 403));

    const { container } = render(<EvidenceSection playerId="player-1" />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('renders a video element whose source points at the media stream route', async () => {
    stubFetch(listOnly(EVIDENCE_RESPONSE));

    render(<EvidenceSection playerId="player-1" />);
    await screen.findByText('Аимбот на записи');

    const video = document.querySelector('video');
    expect(video).toBeInTheDocument();
    expect(video?.getAttribute('src')).toBe('/api/v1/media/media-1/stream');
  });

  it('marks evidence uploaded through a one-time link as anonymous', async () => {
    stubFetch(listOnly(ANONYMOUS_EVIDENCE_RESPONSE));

    render(<EvidenceSection playerId="player-1" />);
    await screen.findByText('proof.png');
    expect(screen.getByText('загружено по ссылке, аноним')).toBeInTheDocument();
  });

  it('mints a one-time upload link bound to this player and shows it once', async () => {
    stubFetch((url, init) => {
      if (url.startsWith('/api/v1/media/upload-tokens')) {
        expect(init?.method).toBe('POST');
        expect(JSON.parse(String(init?.body))).toEqual({
          target_entity_type: 'player',
          target_entity_id: 'player-1',
        });
        return new Response(
          JSON.stringify({
            id: 'token-1',
            upload_url: 'https://panel.test/upload/raw-token-1',
            token: 'raw-token-1',
            expires_at: '2026-07-27T12:00:00.000Z',
            max_size_bytes: 1024,
            target_entity_type: 'player',
            target_entity_id: 'player-1',
          }),
          { status: 201 },
        );
      }
      return new Response(JSON.stringify(EVIDENCE_RESPONSE), { status: 200 });
    });

    render(<EvidenceSection playerId="player-1" />);
    await screen.findByText('Аимбот на записи');

    await userEvent.click(screen.getByRole('button', { name: 'Получить ссылку для загрузки' }));

    const field = await screen.findByTestId('upload-link-value');
    expect(field).toHaveValue('https://panel.test/upload/raw-token-1');
    expect(screen.getByText(/показывается один раз/)).toBeInTheDocument();
  });

  it('surfaces a mint failure without exposing a link', async () => {
    stubFetch((url) => {
      if (url.startsWith('/api/v1/media/upload-tokens')) {
        return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 });
      }
      return new Response(JSON.stringify(EVIDENCE_RESPONSE), { status: 200 });
    });

    render(<EvidenceSection playerId="player-1" />);
    await screen.findByText('Аимбот на записи');

    await userEvent.click(screen.getByRole('button', { name: 'Получить ссылку для загрузки' }));

    expect(await screen.findByText('Не удалось создать ссылку.')).toBeInTheDocument();
    expect(screen.queryByTestId('upload-link-value')).not.toBeInTheDocument();
  });

  it('reloads the list when a media.uploaded event arrives for this player', async () => {
    const fetchMock = stubList();

    render(<EvidenceSection playerId="player-1" />);
    await screen.findByText('Аимбот на записи');
    const loadsBefore = listLoads(fetchMock);

    act(() => {
      uploadedHandler?.({
        type: 'media.uploaded',
        ts: '2026-07-27T00:00:00.000Z',
        data: {
          player_id: 'admin-1',
          media_id: 'media-9',
          token_id: 'token-9',
          target_entity_type: 'player',
          target_entity_id: 'player-1',
        },
      });
    });

    await waitFor(() => expect(listLoads(fetchMock)).toBe(loadsBefore + 1));
  });

  it('ignores a media.uploaded event bound to a different player card', async () => {
    const fetchMock = stubList();

    render(<EvidenceSection playerId="player-1" />);
    await screen.findByText('Аимбот на записи');
    const loadsBefore = listLoads(fetchMock);

    act(() => {
      uploadedHandler?.({
        type: 'media.uploaded',
        ts: '2026-07-27T00:00:00.000Z',
        data: {
          player_id: 'admin-1',
          media_id: 'media-8',
          token_id: 'token-8',
          target_entity_type: 'player',
          target_entity_id: 'player-2',
        },
      });
    });

    // Событие своей карточки, отправленное следом, доказывает, что чужое не вызвало перезагрузку:
    // к моменту, когда счётчик вырос на единицу, оба события уже обработаны. Считаются только
    // загрузки списка (`listLoads`).
    act(() => {
      uploadedHandler?.({
        type: 'media.uploaded',
        ts: '2026-07-27T00:00:01.000Z',
        data: {
          player_id: 'admin-1',
          media_id: 'media-9',
          token_id: 'token-9',
          target_entity_type: 'player',
          target_entity_id: 'player-1',
        },
      });
    });

    await waitFor(() => expect(listLoads(fetchMock)).toBe(loadsBefore + 1));
    expect(listLoads(fetchMock)).toBe(loadsBefore + 1);
  });

  it('shows an error banner and loads the list again on «Повторить»', async () => {
    let calls = 0;
    stubFetch(() => {
      calls += 1;
      return calls === 1
        ? new Response(JSON.stringify({ error: 'boom' }), { status: 500 })
        : new Response(JSON.stringify(EVIDENCE_RESPONSE), { status: 200 });
    });

    render(<EvidenceSection playerId="player-1" />);
    expect(await screen.findByText('Не удалось загрузить доказательства')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }));

    expect(await screen.findByText('Аимбот на записи')).toBeInTheDocument();
    expect(calls).toBe(2);
  });

  it('shows the empty state when nothing is attached', async () => {
    stubFetch(listOnly({ items: [] }));

    render(<EvidenceSection playerId="player-1" />);

    expect(await screen.findByText('Доказательств нет.')).toBeInTheDocument();
  });

  it('renders an external link as a link, and a link without a URL as a bare label', async () => {
    const externalMedia = {
      kind: 'external_link',
      original_filename: 'clip-link',
      title: null,
      upload_token_id: null,
      uploader_player_id: null,
    };
    stubFetch(
      listOnly({
        items: [
          {
            link: { ...ANONYMOUS_EVIDENCE_RESPONSE.items[0]?.link, id: 'link-3' },
            media: { ...externalMedia, id: 'media-3', external_url: 'https://example.com/proof' },
          },
          {
            link: { ...ANONYMOUS_EVIDENCE_RESPONSE.items[0]?.link, id: 'link-4' },
            media: {
              ...externalMedia,
              id: 'media-4',
              original_filename: 'no-url',
              external_url: null,
            },
          },
        ],
      }),
    );

    render(<EvidenceSection playerId="player-1" />);

    expect(await screen.findByText('no-url')).toBeInTheDocument();
    expect(document.querySelectorAll('a[href]')).toHaveLength(1);
    expect(document.querySelector('a[href="https://example.com/proof"]')).toBeInTheDocument();
  });

  it('renders an image item through the media stream route', async () => {
    stubFetch(listOnly(ANONYMOUS_EVIDENCE_RESPONSE));

    render(<EvidenceSection playerId="player-1" />);

    const image = await screen.findByAltText('proof.png');
    expect(image.getAttribute('src')).toBe('/api/v1/media/media-2/stream');
  });
});
