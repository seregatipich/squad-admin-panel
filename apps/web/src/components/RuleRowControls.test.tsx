// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RuleRowControls } from './RuleRowControls';

afterEach(cleanup);

function renderControls(overrides: Partial<Parameters<typeof RuleRowControls>[0]> = {}) {
  const props = {
    name: 'Падение боевого',
    enabled: true,
    canManage: true,
    busy: false,
    onToggle: vi.fn(),
    onDelete: vi.fn(),
    ...overrides,
  };
  render(<RuleRowControls {...props} />);
  return props;
}

describe('RuleRowControls', () => {
  it('lets a manager toggle and delete an enabled rule', () => {
    const props = renderControls();

    expect(screen.getByText('Включено')).toBeInTheDocument();
    const toggle = screen.getByRole('switch', { name: 'Включить правило Падение боевого' });
    expect(toggle).toBeEnabled();
    fireEvent.click(toggle);
    expect(props.onToggle).toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByRole('button', { name: 'Удалить правило Падение боевого' }));
    expect(props.onDelete).toHaveBeenCalledTimes(1);
  });

  it('shows a disabled rule as off', () => {
    renderControls({ enabled: false });

    expect(screen.getByText('Выключено')).toBeInTheDocument();
    expect(
      screen.getByRole('switch', { name: 'Включить правило Падение боевого' }),
    ).not.toBeChecked();
  });

  it('disables both controls while a request for the rule is in flight', () => {
    renderControls({ busy: true });

    expect(screen.getByRole('switch', { name: 'Включить правило Падение боевого' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Удалить правило Падение боевого' })).toBeDisabled();
  });

  it('gives a viewer without manage rights a disabled switch and no delete button', () => {
    renderControls({ canManage: false });

    expect(screen.getByRole('switch', { name: 'Включить правило Падение боевого' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Удалить правило Падение боевого' })).toBeNull();
  });
});
