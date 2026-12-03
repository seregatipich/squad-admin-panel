// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useId, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BanLengthField, isBanLengthValid } from './BanLengthField';

afterEach(cleanup);

function Harness({
  initial,
  onValue,
  canBanPerm = true,
}: {
  initial: string;
  onValue?: (value: string) => void;
  canBanPerm?: boolean;
}) {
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
      canBanPerm={canBanPerm}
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

describe('BanLengthField without mod:ban_perm', () => {
  const AMOUNT = 'Длительность бана, число';
  const UNIT = 'Единица срока бана';

  it('caps a typed amount at 365 days and shows the limit', () => {
    const seen: string[] = [];
    render(<Harness initial="2d" canBanPerm={false} onValue={(value) => seen.push(value)} />);

    fireEvent.change(screen.getByLabelText(AMOUNT), { target: { value: '400' } });

    expect(seen.at(-1)).toBe('365d');
    expect((screen.getByLabelText(AMOUNT) as HTMLInputElement).value).toBe('365');
    expect(screen.getByText('Без права на бессрочный бан срок не больше 365 дней.')).toBeTruthy();
  });

  it('re-caps the amount when the unit changes to a longer one', () => {
    const seen: string[] = [];
    render(<Harness initial="300d" canBanPerm={false} onValue={(value) => seen.push(value)} />);

    fireEvent.change(screen.getByLabelText(UNIT), { target: { value: 'M' } });
    expect(seen.at(-1)).toBe('12M');

    fireEvent.change(screen.getByLabelText(UNIT), { target: { value: 'w' } });
    fireEvent.change(screen.getByLabelText(AMOUNT), { target: { value: '99999' } });
    expect(seen.at(-1)).toBe('52w');
  });

  it('takes 1 as the amount when the unit changes while the amount is empty', () => {
    const seen: string[] = [];
    render(<Harness initial="2d" canBanPerm={false} onValue={(value) => seen.push(value)} />);

    fireEvent.change(screen.getByLabelText(AMOUNT), { target: { value: '' } });
    expect(seen.at(-1)).toBe('');
    fireEvent.change(screen.getByLabelText(UNIT), { target: { value: 'w' } });

    expect(seen.at(-1)).toBe('1w');
  });

  it('does not cap the amount for a role with mod:ban_perm', () => {
    const seen: string[] = [];
    render(<Harness initial="2d" onValue={(value) => seen.push(value)} />);

    fireEvent.change(screen.getByLabelText(AMOUNT), { target: { value: '400' } });

    expect(seen.at(-1)).toBe('400d');
    expect(screen.queryByText(/не больше 365 дней/)).toBeNull();
  });
});

describe('banLengthMinutes', () => {
  it('turns presets and custom lengths into duration_minutes', async () => {
    const { banLengthMinutes } = await import('./BanLengthField');
    expect(banLengthMinutes('1h')).toBe(60);
    expect(banLengthMinutes('7d')).toBe(7 * 24 * 60);
    expect(banLengthMinutes('2w')).toBe(14 * 24 * 60);
    expect(banLengthMinutes('45m')).toBe(45);
  });

  it('reads 0 and zero amounts as permanent (null)', async () => {
    const { banLengthMinutes } = await import('./BanLengthField');
    expect(banLengthMinutes('0')).toBeNull();
    expect(banLengthMinutes('0d')).toBeNull();
    expect(banLengthMinutes('')).toBeNull();
  });
});
