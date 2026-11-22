// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DateField, isoToRuDate, parseRuDate } from './DateField';

afterEach(cleanup);

describe('DateField (BUG-12)', () => {
  it('parses Russian day-first dates and rejects impossible ones', () => {
    expect(parseRuDate('22.11.2026')).toBe('2026-11-22');
    expect(parseRuDate('2.1.2026')).toBe('2026-01-02');
    expect(parseRuDate('22112026')).toBe('2026-11-22');
    expect(parseRuDate('')).toBe('');
    expect(parseRuDate('31.02.2026')).toBeNull();
    expect(parseRuDate('11/22/2026')).toBeNull();
    expect(isoToRuDate('2026-11-22')).toBe('22.11.2026');
  });

  it('shows the value as дд.мм.гггг and reports ISO on Enter', () => {
    const onChange = vi.fn();
    render(<DateField aria-label="С даты" value="2026-11-01" onChange={onChange} />);
    const input = screen.getByRole('textbox', { name: 'С даты' });
    expect(input).toHaveValue('01.11.2026');
    expect(input).toHaveAttribute('placeholder', 'дд.мм.гггг');

    fireEvent.change(input, { target: { value: '15.11.2026' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('2026-11-15');
  });

  it('marks an impossible date invalid without reporting it', () => {
    const onChange = vi.fn();
    render(<DateField aria-label="По дату" value="" onChange={onChange} />);
    const input = screen.getByRole('textbox', { name: 'По дату' });
    fireEvent.change(input, { target: { value: '31.02.2026' } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveAttribute('aria-invalid', 'true');
  });
});
