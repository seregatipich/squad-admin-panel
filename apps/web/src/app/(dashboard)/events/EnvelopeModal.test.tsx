// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EventRecord } from '@/lib/data/dto';
import { EnvelopeModal } from './EnvelopeModal';

const EVENT: EventRecord = {
  server_id: '019a7c3e-5b10-7a21-9c4d-1f2e3a4b5c61',
  id: 77,
  event_at: '2026-07-14T12:00:00.000123Z',
  event_type: 'PLAYER_KICKED',
  match_id: null,
  payload: {
    data: { name: 'Рэмбо', reason: 'тимкилл' },
    ctx: {
      match_id: null,
      steam_id: '76561198000733103',
      eos_id: null,
      team_id: 1,
      squad_id: 2,
      participants: [],
      teamkill: null,
      by: null,
      backfill: false,
    },
  },
  ip: '203.0.113.7',
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('EnvelopeModal', () => {
  it('renders nothing while closed', () => {
    render(<EnvelopeModal event={null} onClose={vi.fn()} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows the whole record of the row without a request', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(<EnvelopeModal event={EVENT} serverName="Гарнизон | Narva" onClose={vi.fn()} />);
    expect(screen.getByRole('dialog', { name: 'Кик игрока' })).toBeInTheDocument();
    expect(screen.getByText(/Гарнизон \| Narva · #77/)).toBeInTheDocument();
    expect(screen.getByText(/"reason": "тимкилл"/)).toBeInTheDocument();
    expect(screen.getByText(/"ip": "203\.0\.113\.7"/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('closes on «Закрыть»', () => {
    const onClose = vi.fn();
    render(<EnvelopeModal event={EVENT} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
    expect(onClose).toHaveBeenCalled();
  });
});
