// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaTimecode } from '@/lib/timecodes';
import { VideoWithTimecodes } from './VideoWithTimecodes';

// The section is behind `playerEvidence` (off by default); these suites test it switched on.
vi.mock('@/lib/features', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/features')>()),
  isFeatureEnabled: () => true,
}));

function timecode(overrides: Partial<MediaTimecode>): MediaTimecode {
  return {
    id: 'tc-1',
    media_file_id: 'media-1',
    offset_seconds: 10,
    note: 'момент',
    created_by_player_id: 'admin-1',
    created_at: '2026-10-18T10:00:00.000Z',
    can_edit: true,
    ...overrides,
  };
}

type FetchHandler = (url: string, init?: RequestInit) => Response;

function stubFetch(handler: FetchHandler) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => Promise.resolve(handler(url, init)));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

/** happy-dom has no media pipeline: give the element a duration, a position and a spied `play`. */
function fakePlayback(
  video: HTMLVideoElement,
  { duration, currentTime }: { duration: number; currentTime: number },
) {
  Object.defineProperty(video, 'duration', { configurable: true, get: () => duration });
  video.currentTime = currentTime;
  const play = vi.fn(() => Promise.resolve());
  video.play = play;
  return play;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('VideoWithTimecodes', () => {
  it('lists embedded timecodes in offset order and seeks and plays on click', async () => {
    const fetchMock = stubFetch(() => json({}));
    render(
      <VideoWithTimecodes
        mediaId="media-1"
        initialTimecodes={[
          timecode({ id: 'b', offset_seconds: 83.5, note: 'второй' }),
          timecode({ id: 'a', offset_seconds: 3, note: 'первый' }),
        ]}
      />,
    );
    const video = document.querySelector('video') as HTMLVideoElement;
    expect(video.getAttribute('src')).toBe('/api/v1/media/media-1/stream');
    const play = fakePlayback(video, { duration: 120, currentTime: 0 });

    const list = screen.getByRole('list', { name: 'Таймкоды' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.textContent?.slice(0, 6)),
    ).toEqual(['0:03пе', '1:23.5']);

    await userEvent.click(screen.getByRole('button', { name: 'Перейти к 1:23.5: второй' }));
    expect(video.currentTime).toBe(83.5);
    expect(play).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('loads the timecodes itself when the caller has none embedded', async () => {
    const fetchMock = stubFetch(() =>
      json({ items: [timecode({ note: 'с сервера', can_edit: false })], can_manage_media: false }),
    );
    render(<VideoWithTimecodes mediaId="media-7" />);
    expect(await screen.findByText('с сервера')).toBeInTheDocument();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/media/media-7/timecodes');
    expect(screen.queryByRole('button', { name: 'Изменить' })).not.toBeInTheDocument();
  });

  it('adds a timecode at the current playback position', async () => {
    const fetchMock = stubFetch((_url, init) => {
      const body = JSON.parse(String(init?.body)) as { offset_seconds: number; note: string };
      return json(timecode({ id: 'new', ...body }), 201);
    });
    render(<VideoWithTimecodes mediaId="media-1" initialTimecodes={[]} />);
    fakePlayback(document.querySelector('video') as HTMLVideoElement, {
      duration: 300,
      currentTime: 65.47,
    });

    await userEvent.click(screen.getByRole('button', { name: 'Добавить таймкод' }));
    expect(screen.getByRole('textbox', { name: 'Время' })).toHaveValue('1:05.4');
    await userEvent.type(screen.getByRole('textbox', { name: 'Описание' }), 'тимкилл');
    await userEvent.click(screen.getByRole('button', { name: 'Добавить' }));

    expect(
      await screen.findByRole('button', { name: 'Перейти к 1:05.4: тимкилл' }),
    ).toBeInTheDocument();
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/v1/media/media-1/timecodes');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ offset_seconds: 65.4, note: 'тимкилл' });
  });

  it('refuses a time past the end of the clip without calling the API', async () => {
    const fetchMock = stubFetch(() => json({}));
    render(<VideoWithTimecodes mediaId="media-1" initialTimecodes={[]} />);
    fakePlayback(document.querySelector('video') as HTMLVideoElement, {
      duration: 30,
      currentTime: 0,
    });

    await userEvent.click(screen.getByRole('button', { name: 'Добавить таймкод' }));
    const time = screen.getByRole('textbox', { name: 'Время' });
    await userEvent.clear(time);
    await userEvent.type(time, '0:31');
    await userEvent.type(screen.getByRole('textbox', { name: 'Описание' }), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Добавить' }));

    expect(screen.getByRole('alert')).toHaveTextContent('Таймкод дальше конца видео.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('edits and deletes an editable timecode', async () => {
    const fetchMock = stubFetch((_url, init) => {
      if (init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as { offset_seconds: number; note: string };
        return json(timecode(body));
      }
      return json({ ok: true });
    });
    render(<VideoWithTimecodes mediaId="media-1" initialTimecodes={[timecode({})]} />);

    await userEvent.click(screen.getByRole('button', { name: 'Изменить' }));
    const note = screen.getByRole('textbox', { name: 'Описание' });
    await userEvent.clear(note);
    await userEvent.type(note, 'уточнено');
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(await screen.findByText('уточнено')).toBeInTheDocument();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/media/media-1/timecodes/tc-1');

    await userEvent.click(screen.getByRole('button', { name: 'Удалить' }));
    await waitFor(() => expect(screen.queryByText('уточнено')).not.toBeInTheDocument());
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/v1/media/media-1/timecodes/tc-1');
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('DELETE');
  });

  it('offers no edit or delete for a timecode the viewer may not change', () => {
    stubFetch(() => json({}));
    render(
      <VideoWithTimecodes mediaId="media-1" initialTimecodes={[timecode({ can_edit: false })]} />,
    );
    expect(screen.queryByRole('button', { name: 'Изменить' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Удалить' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Добавить таймкод' })).toBeInTheDocument();
  });

  it('shows the API error and keeps the timecode when a delete fails', async () => {
    stubFetch(() => json({ error: 'forbidden', required: ['can_manage_media'] }, 403));
    render(<VideoWithTimecodes mediaId="media-1" initialTimecodes={[timecode({})]} />);
    await userEvent.click(screen.getByRole('button', { name: 'Удалить' }));
    expect(await screen.findByText(/Не удалось удалить таймкод/)).toBeInTheDocument();
    expect(screen.getByText('момент')).toBeInTheDocument();
  });

  // Regression: a body without `items` crashed the whole section that hosts the video.
  it('reports a malformed timecode answer instead of crashing', async () => {
    stubFetch(() => json({ actions: [] }));
    render(<VideoWithTimecodes mediaId="media-1" />);
    expect(await screen.findByText(/Таймкоды не загрузились/)).toBeInTheDocument();
    expect(document.querySelector('video')).toBeInTheDocument();
  });
});
