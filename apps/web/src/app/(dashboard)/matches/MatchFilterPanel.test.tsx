// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultFilters } from './helpers';
import { MatchFilterPanel } from './MatchFilterPanel';

afterEach(cleanup);

describe('MatchFilterPanel', () => {
  it('uses Russian labels', () => {
    render(<MatchFilterPanel filters={defaultFilters()} servers={[]} onChange={vi.fn()} />);

    expect(screen.getByLabelText('Слой')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Скрывать сидинг' })).toBeInTheDocument();
  });

  it('does not navigate when the layer field is blurred without a change', () => {
    const onChange = vi.fn();
    render(
      <MatchFilterPanel
        filters={{ ...defaultFilters(), layer: 'Narva' }}
        servers={[]}
        onChange={onChange}
      />,
    );

    const field = screen.getByLabelText('Слой');
    fireEvent.focus(field);
    fireEvent.blur(field);

    expect(onChange).not.toHaveBeenCalled();
  });

  it('commits an edited layer on blur and trims it', () => {
    const onChange = vi.fn();
    render(<MatchFilterPanel filters={defaultFilters()} servers={[]} onChange={onChange} />);

    const field = screen.getByLabelText('Слой');
    fireEvent.change(field, { target: { value: '  Yehorivka ' } });
    fireEvent.blur(field);

    expect(onChange).toHaveBeenCalledWith({ layer: 'Yehorivka' });
  });
});
