// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type DriftItem, DriftPanel } from './DriftPanel';

// The Monaco diff editor needs a real browser; the panel only has to hand it both texts.
vi.mock('next/dynamic', () => ({
  default: () =>
    function MonacoDiffStub({ original, modified }: { original: string; modified: string }) {
      return (
        <div data-testid="monaco-diff-stub">
          <pre data-testid="diff-original">{original}</pre>
          <pre data-testid="diff-modified">{modified}</pre>
        </div>
      );
    },
}));

afterEach(cleanup);

const ITEMS: DriftItem[] = [
  {
    name: 'Admins.cfg',
    state: 'drift',
    disk_sha256: 'a',
    version_sha256: 'b',
    tip_version_id: 'v1',
  },
  {
    name: 'Server.cfg',
    state: 'drift',
    disk_sha256: 'c',
    version_sha256: 'd',
    tip_version_id: 'v2',
  },
];

function renderPanel(overrides: Partial<Parameters<typeof DriftPanel>[0]> = {}) {
  const props = {
    items: ITEMS,
    diff: null,
    busy: false,
    onOpenDiff: vi.fn(),
    onCloseDiff: vi.fn(),
    onResolve: vi.fn(),
    blockedReason: () => null,
    ...overrides,
  };
  render(<DriftPanel {...props} />);
  return props;
}

describe('DriftPanel', () => {
  it('renders nothing without drift', () => {
    const { container } = render(
      <DriftPanel
        items={[]}
        diff={null}
        busy={false}
        onOpenDiff={vi.fn()}
        onCloseDiff={vi.fn()}
        onResolve={vi.fn()}
        blockedReason={() => null}
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('lists the drifted files with their count', () => {
    renderPanel();

    expect(screen.getByTestId('config-drift-banner')).toHaveTextContent(
      'Конфиги изменены на диске вне панели (2)',
    );
    expect(screen.getByText('Admins.cfg')).toBeInTheDocument();
    expect(screen.getByText('Server.cfg')).toBeInTheDocument();
  });

  it('routes each button to its own file', () => {
    const props = renderPanel();
    const diffButtons = screen.getAllByRole('button', { name: 'Diff' });
    const accept = screen.getAllByRole('button', { name: 'Принять' });
    const revert = screen.getAllByRole('button', { name: 'Откатить' });

    fireEvent.click(diffButtons[1] as HTMLElement);
    fireEvent.click(accept[0] as HTMLElement);
    fireEvent.click(revert[1] as HTMLElement);

    expect(props.onOpenDiff).toHaveBeenCalledWith(ITEMS[1]);
    expect(props.onResolve).toHaveBeenNthCalledWith(1, 'Admins.cfg', 'accept');
    expect(props.onResolve).toHaveBeenNthCalledWith(2, 'Server.cfg', 'revert');
  });

  it('blocks resolution while one is running', () => {
    renderPanel({ busy: true });

    for (const button of screen.getAllByRole('button', { name: /Принять|Откатить/ })) {
      expect(button).toBeDisabled();
    }
    expect(screen.getAllByRole('button', { name: 'Diff' })[0]).toBeEnabled();
  });

  it('blocks an action the operator lacks the permission for and says why', () => {
    renderPanel({
      blockedReason: (_name, action) => (action === 'revert' ? 'Нужно право config:write' : null),
    });

    const revert = screen.getAllByRole('button', { name: 'Откатить' })[0] as HTMLElement;
    expect(revert).toBeDisabled();
    expect(revert).toHaveAttribute('title', 'Нужно право config:write');
    expect(screen.getAllByRole('button', { name: 'Принять' })[0]).toBeEnabled();
  });

  it('shows the stored version against the disk content and closes the comparison', () => {
    const props = renderPanel({ diff: { name: 'Admins.cfg', tip: 'stored', disk: 'on disk' } });

    expect(screen.getByText('Admins.cfg: версия панели → диск')).toBeInTheDocument();
    expect(screen.getByTestId('diff-original')).toHaveTextContent('stored');
    expect(screen.getByTestId('diff-modified')).toHaveTextContent('on disk');

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть сравнение' }));
    expect(props.onCloseDiff).toHaveBeenCalledTimes(1);
  });

  it('shows no comparison until one is opened', () => {
    renderPanel();

    expect(screen.queryByTestId('config-drift-diff')).not.toBeInTheDocument();
  });
});
