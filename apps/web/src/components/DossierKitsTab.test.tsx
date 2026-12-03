// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DossierKitsTab } from './DossierKitsTab';

afterEach(cleanup);

describe('DossierKitsTab', () => {
  it('explains an empty kit list', () => {
    render(<DossierKitsTab kits={[]} />);

    expect(screen.getByText('Нет данных по китам.')).toBeInTheDocument();
  });

  it('lists kits by played time, longest first, as hours and minutes', () => {
    render(
      <DossierKitsTab
        kits={[
          { kit: 'Rifleman', seconds: 600, last_played_at: null },
          { kit: 'Medic', seconds: 7384, last_played_at: null },
        ]}
      />,
    );

    const rows = screen.getAllByRole('row').slice(1);
    expect(within(rows[0] as HTMLElement).getByText('Medic')).toBeInTheDocument();
    expect(within(rows[0] as HTMLElement).getByText('2ч 3м')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).getByText('0ч 10м')).toBeInTheDocument();
  });

  it('shows a dash for a kit that was never played and a date for one that was', () => {
    render(
      <DossierKitsTab
        kits={[
          { kit: 'Medic', seconds: 100, last_played_at: '2026-07-14T09:30:00.000Z' },
          { kit: 'Sniper', seconds: 50, last_played_at: null },
        ]}
      />,
    );

    const rows = screen.getAllByRole('row').slice(1);
    expect(within(rows[0] as HTMLElement).getAllByRole('cell')[2]?.textContent).toMatch(/14\.07/);
    expect(within(rows[1] as HTMLElement).getAllByRole('cell')[2]).toHaveTextContent('—');
  });
});
