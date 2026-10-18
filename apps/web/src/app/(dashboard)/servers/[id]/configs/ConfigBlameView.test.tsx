// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { BlameView } from './ConfigBlameView';
import type { BlameResponse } from './config-model';

afterEach(cleanup);

/** The shape `GET …/configs/:name/blame` answers with: authors keyed by player id. */
const BLAME: BlameResponse = {
  authors: { 'player-1': 'Ivan_Admin' },
  lines: [
    {
      text: 'Group=Admin:kick',
      version_id: 'abcdef1234567890',
      author_player_id: 'player-1',
      created_at: '2026-07-01T10:00:00.000Z',
    },
    {
      text: '',
      version_id: '1234567890abcdef',
      author_player_id: null,
      created_at: '2026-07-02T10:00:00.000Z',
    },
    {
      text: 'Admin=1:Admin',
      version_id: 'ffffffffffffffff',
      author_player_id: 'gone-player',
      created_at: '2026-07-03T10:00:00.000Z',
    },
  ],
};

describe('BlameView', () => {
  it('shows a skeleton while the blame loads', () => {
    render(<BlameView blame={null} />);

    expect(screen.getByText('Загружаем авторство строк')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('explains an empty blame', () => {
    render(<BlameView blame={{ lines: [], authors: {} }} />);

    expect(screen.getByText('Авторства нет')).toBeInTheDocument();
  });

  it('numbers the lines and shows the short version id and the author', () => {
    render(<BlameView blame={BLAME} />);

    const rows = screen.getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    const first = within(rows[0] as HTMLElement);
    expect(first.getByText('abcdef12')).toBeInTheDocument();
    expect(first.getByText('Ivan_Admin')).toBeInTheDocument();
    expect(first.getByText('1')).toBeInTheDocument();
    expect(first.getByText('Group=Admin:kick')).toBeInTheDocument();
  });

  it('names the panel for a line it wrote itself and a question mark for an unknown author', () => {
    render(<BlameView blame={BLAME} />);

    const rows = screen.getAllByRole('row').slice(1);
    expect(within(rows[1] as HTMLElement).getByText('панель')).toBeInTheDocument();
    expect(within(rows[2] as HTMLElement).getByText('?')).toBeInTheDocument();
  });

  it('keeps an empty line visible as a space so the row keeps its height', () => {
    render(<BlameView blame={BLAME} />);

    const rows = screen.getAllByRole('row').slice(1);
    const cells = within(rows[1] as HTMLElement).getAllByRole('cell');
    expect(cells.at(-1)?.textContent).toBe(' ');
  });

  it('warns when the history was cut off', () => {
    render(<BlameView blame={{ ...BLAME, truncated: true }} />);

    expect(screen.getByText('Показаны только последние версии файла')).toBeInTheDocument();
  });

  it('shows no truncation warning for a complete history', () => {
    render(<BlameView blame={BLAME} />);

    expect(screen.queryByText('Показаны только последние версии файла')).not.toBeInTheDocument();
  });
});
