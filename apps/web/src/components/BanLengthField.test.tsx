// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useId, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BanLengthField, isBanLengthValid } from './BanLengthField';

afterEach(cleanup);

function Harness({ initial, onValue }: { initial: string; onValue?: (value: string) => void }) {
  const id = useId();
  const [value, setValue] = useState(initial);
  return (
    <BanLengthField
      id={id}
      value={value}
      onChange={(next) => {
        onValue?.(next);
        setValue(next);
      }}
      canBanTemp
      canBanPerm
    />
  );
}

describe('isBanLengthValid', () => {
  it.each(['1h', '7d', '0', '12h', '30m', '2w'])('accepts %s', (value) => {
    expect(isBanLengthValid(value)).toBe(true);
  });

  it.each(['', '0h', '0d', '00m', 'abc', 'h'])('rejects %j', (value) => {
    expect(isBanLengthValid(value)).toBe(false);
  });
});

describe('BanLengthField', () => {
  it('keeps the custom input and an error when the amount is cleared and zero is typed', () => {
    render(<Harness initial="2h" />);

    fireEvent.change(screen.getByLabelText('Длительность бана, число'), {
      target: { value: '' },
    });
    fireEvent.change(screen.getByLabelText('Длительность бана, число'), {
      target: { value: '0' },
    });

    const input = screen.getByLabelText('Длительность бана, число') as HTMLInputElement;
    expect(input.value).toBe('0');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('Укажите срок больше нуля');
    expect(screen.getByRole('button', { name: 'Свой срок…' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Навсегда' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('shows the error for an emptied amount and clears it once a positive number is typed', () => {
    render(<Harness initial="2h" />);
    fireEvent.change(screen.getByLabelText('Длительность бана, число'), {
      target: { value: '' },
    });
    expect(screen.getByRole('alert')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Длительность бана, число'), {
      target: { value: '5' },
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('reports no error for a preset', () => {
    const onValue = vi.fn();
    render(<Harness initial="1h" onValue={onValue} />);
    fireEvent.click(screen.getByRole('button', { name: 'Навсегда' }));
    expect(onValue).toHaveBeenCalledWith('0');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
