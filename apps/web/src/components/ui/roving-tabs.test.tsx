// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleTablistKeyDown } from './roving-tabs';

const IDS = ['a', 'b', 'c'] as const;
type Id = (typeof IDS)[number];

function Tabs({
  ids = IDS,
  current,
  onSelect,
}: {
  ids?: readonly Id[];
  current: Id;
  onSelect: (id: Id) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Тест"
      onKeyDown={(event) => handleTablistKeyDown(event, ids, current, onSelect)}
    >
      {IDS.map((id) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={id === current}
          tabIndex={id === current ? 0 : -1}
        >
          {id}
        </button>
      ))}
    </div>
  );
}

afterEach(cleanup);

describe('handleTablistKeyDown', () => {
  it('moves focus and selection to the next tab and wraps at the end', () => {
    const onSelect = vi.fn();
    render(<Tabs current="c" onSelect={onSelect} />);

    fireEvent.keyDown(screen.getByRole('tab', { name: 'c' }), { key: 'ArrowRight' });

    expect(screen.getByRole('tab', { name: 'a' })).toHaveFocus();
    expect(onSelect).toHaveBeenCalledWith('a');
  });

  it('moves to the previous tab and wraps at the start', () => {
    const onSelect = vi.fn();
    render(<Tabs current="a" onSelect={onSelect} />);

    fireEvent.keyDown(screen.getByRole('tab', { name: 'a' }), { key: 'ArrowLeft' });

    expect(screen.getByRole('tab', { name: 'c' })).toHaveFocus();
    expect(onSelect).toHaveBeenCalledWith('c');
  });

  it('jumps to the first and last tab on Home and End', () => {
    const onSelect = vi.fn();
    render(<Tabs current="b" onSelect={onSelect} />);

    fireEvent.keyDown(screen.getByRole('tab', { name: 'b' }), { key: 'End' });
    expect(screen.getByRole('tab', { name: 'c' })).toHaveFocus();
    expect(onSelect).toHaveBeenLastCalledWith('c');

    fireEvent.keyDown(screen.getByRole('tab', { name: 'b' }), { key: 'Home' });
    expect(screen.getByRole('tab', { name: 'a' })).toHaveFocus();
    expect(onSelect).toHaveBeenLastCalledWith('a');
  });

  it('does not re-select the tab that is already selected', () => {
    const onSelect = vi.fn();
    render(<Tabs current="a" onSelect={onSelect} />);

    fireEvent.keyDown(screen.getByRole('tab', { name: 'a' }), { key: 'Home' });

    expect(onSelect).not.toHaveBeenCalled();
  });

  it('leaves other keys alone', () => {
    const onSelect = vi.fn();
    render(<Tabs current="a" onSelect={onSelect} />);

    const notPrevented = fireEvent.keyDown(screen.getByRole('tab', { name: 'a' }), {
      key: 'Enter',
    });

    expect(notPrevented).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('does nothing when the current tab is not among the ids', () => {
    const onSelect = vi.fn();
    render(<Tabs ids={['a', 'b']} current="c" onSelect={onSelect} />);

    const notPrevented = fireEvent.keyDown(screen.getByRole('tab', { name: 'c' }), {
      key: 'ArrowRight',
    });

    expect(notPrevented).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
  });
});
