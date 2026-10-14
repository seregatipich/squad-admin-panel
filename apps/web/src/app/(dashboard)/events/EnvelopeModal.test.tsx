// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json } from '@/test-support';
import { EnvelopeModal } from './EnvelopeModal';
import type { EventListItem } from './helpers';

const EVENT: EventListItem = {
  event_id: 'evt-1',
  server_id: 'srv-1',
  server_name: 'Альфа',
  server_slug: 'alpha',
  occurred_at: '2026-07-14T12:00:00.000Z',
  kind: 'player.kicked',
  version: 1,
  actor_kind: null,
  actor_id: null,
  actor_nickname: null,
  correlation_id: null,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('EnvelopeModal', () => {
  it('does not request anything while closed', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    render(<EnvelopeModal event={null} onClose={vi.fn()} />);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('loads the envelope of the selected event and shows it as formatted JSON', async () => {
    const fetchMock = vi.fn((_input: string) =>
      Promise.resolve(json({ event_id: 'evt-1', payload: { a: 1 } })),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(<EnvelopeModal event={EVENT} onClose={vi.fn()} />);

    const pre = await screen.findByText(/"payload"/);
    expect(pre.textContent).toBe(JSON.stringify({ event_id: 'evt-1', payload: { a: 1 } }, null, 2));
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/events/evt-1');
    expect(screen.getByText(/evt-1$/)).toBeInTheDocument();
  });

  it('explains a failed load', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(json({ error: 'not_found' }, 404))),
    );

    render(<EnvelopeModal event={EVENT} onClose={vi.fn()} />);

    expect(await screen.findByText('Не удалось загрузить конверт')).toBeInTheDocument();
  });

  it('closes from the close button', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(json({}))),
    );
    const onClose = vi.fn();
    render(<EnvelopeModal event={EVENT} onClose={onClose} />);
    await screen.findByRole('dialog');

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
