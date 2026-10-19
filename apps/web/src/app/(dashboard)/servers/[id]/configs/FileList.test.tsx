// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DriftItem } from './DriftPanel';
import { BEHAVIOR_BADGE, type FileItem, FileList } from './FileList';

afterEach(cleanup);

const FILES: FileItem[] = [
  { name: 'Admins.cfg', size: 10, sha256: 'a', behavior: 'hot_reload', exists: true },
  { name: 'Server.cfg', size: 20, sha256: 'b', behavior: 'requires_restart', exists: true },
  { name: 'LayerRotation.cfg', size: 5, sha256: null, behavior: 'rotation', exists: false },
];

describe('FileList', () => {
  it('lists every file with its count and when an edit takes effect', () => {
    render(<FileList files={FILES} selected={null} driftItems={[]} onSelect={vi.fn()} />);

    expect(screen.getAllByRole('button')).toHaveLength(3);
    expect(screen.getByText('на лету')).toBeInTheDocument();
    expect(screen.getByText('рестарт')).toBeInTheDocument();
    expect(screen.getByText('след. матч')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it('shows whole file names so the LayerVoting*.cfg variants stay distinguishable', () => {
    const voting: FileItem[] = [
      'LayerVoting.cfg',
      'LayerVotingLowPlayers.cfg',
      'LayerVotingNight.cfg',
    ].map((name) => ({ name, size: 1, sha256: 'x', behavior: 'rotation', exists: true }));
    render(<FileList files={voting} selected={null} driftItems={[]} onSelect={vi.fn()} />);

    for (const { name } of voting) {
      const label = screen.getByText(name);
      // Wrapped, never cut with an ellipsis: three names sharing a prefix must not collapse
      // into the same "LayerVoting…".
      expect(label).not.toHaveClass('truncate');
      expect(label.closest('button')).toHaveAttribute('title', name);
    }
  });

  it('explains each behaviour in a tooltip', () => {
    render(<FileList files={FILES} selected={null} driftItems={[]} onSelect={vi.fn()} />);

    expect(screen.getByText('рестарт')).toHaveAttribute(
      'title',
      BEHAVIOR_BADGE.requires_restart.hint,
    );
  });

  it('marks the open file as current', () => {
    render(<FileList files={FILES} selected="Server.cfg" driftItems={[]} onSelect={vi.fn()} />);

    expect(screen.getByRole('button', { name: /Server\.cfg/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
    expect(screen.getByRole('button', { name: /Admins\.cfg/ })).not.toHaveAttribute('aria-current');
  });

  it('selects a file by name', () => {
    const onSelect = vi.fn();
    render(<FileList files={FILES} selected={null} driftItems={[]} onSelect={onSelect} />);

    fireEvent.click(screen.getByRole('button', { name: /Server\.cfg/ }));

    expect(onSelect).toHaveBeenCalledWith('Server.cfg');
  });

  it('flags only the files that changed on disk', () => {
    const drift = [{ name: 'Admins.cfg', state: 'drift', tip_version_id: null }] as DriftItem[];
    render(<FileList files={FILES} selected={null} driftItems={drift} onSelect={vi.fn()} />);

    const markers = screen.getAllByTestId('file-drift-marker');
    expect(markers).toHaveLength(1);
    expect(screen.getByRole('button', { name: /Admins\.cfg/ })).toContainElement(
      markers[0] as HTMLElement,
    );
  });

  it('dims a file that does not exist yet', () => {
    render(<FileList files={FILES} selected={null} driftItems={[]} onSelect={vi.fn()} />);

    expect(screen.getByRole('button', { name: /LayerRotation\.cfg/ })).toHaveClass('text-ink-3');
    expect(screen.getByRole('button', { name: /Admins\.cfg/ })).not.toHaveClass('text-ink-3');
  });
});
