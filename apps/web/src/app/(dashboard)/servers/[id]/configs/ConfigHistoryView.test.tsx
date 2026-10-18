// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/dynamic', () => ({
  __esModule: true,
  default: () =>
    function DiffStub() {
      return <div data-testid="diff-stub" />;
    },
}));

import { HistoryView } from './ConfigHistoryView';
import type { Version } from './config-model';

afterEach(cleanup);

/** Rows in the shape `GET …/configs/:name/history` answers with, newest first. */
const VERSIONS: Version[] = [
  {
    id: 'ver-0002',
    sha256: 'sha-new',
    parent_version_id: 'ver-0001',
    author_player_id: 'player-1',
    author_canonical_name: 'Ivan_Admin',
    author_ip: null,
    message: 'поднял лимит',
    size: 10,
    created_at: '2026-07-02T10:00:00.000Z',
  },
  {
    id: 'ver-0001',
    sha256: 'sha-old',
    parent_version_id: null,
    author_player_id: null,
    author_canonical_name: 'system',
    author_ip: null,
    message: 'snapshot of out-of-band disk content before overwrite',
    size: 8,
    created_at: '2026-07-01T10:00:00.000Z',
  },
];

function renderHistory(currentSha: string | null) {
  render(
    <HistoryView
      versions={VERSIONS}
      currentSha={currentSha}
      loading={false}
      diffFrom={null}
      diffFromContent=""
      currentContent=""
      onOpenDiff={vi.fn()}
      onCloseDiff={vi.fn()}
      onRestore={vi.fn()}
      restoring={null}
      canRestore
    />,
  );
  return screen.getAllByRole('row').slice(1) as HTMLElement[];
}

describe('HistoryView', () => {
  it('names the author of each version and the panel for its own writes', () => {
    const [newest, oldest] = renderHistory('sha-new');

    expect(within(newest as HTMLElement).getByText('Ivan_Admin')).toBeInTheDocument();
    expect(within(oldest as HTMLElement).getByText('панель')).toBeInTheDocument();
  });

  it('marks the version on disk as current and offers nothing to do with it', () => {
    const [newest, oldest] = renderHistory('sha-new');

    expect(within(newest as HTMLElement).getByText('текущая')).toBeInTheDocument();
    expect(within(newest as HTMLElement).queryByRole('button')).not.toBeInTheDocument();
    expect(
      within(oldest as HTMLElement).getByRole('button', { name: 'Сравнить с текущей' }),
    ).toBeInTheDocument();
    expect(
      within(oldest as HTMLElement).getByRole('button', { name: 'Восстановить' }),
    ).toBeInTheDocument();
  });

  it('marks nothing as current when the disk holds bytes the history does not', () => {
    const [newest] = renderHistory('sha-drifted');

    expect(within(newest as HTMLElement).queryByText('текущая')).not.toBeInTheDocument();
    expect(
      within(newest as HTMLElement).getByRole('button', { name: 'Восстановить' }),
    ).toBeInTheDocument();
  });
});
