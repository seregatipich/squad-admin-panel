// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

afterEach(cleanup);

import { OverviewRail } from './OverviewRail';

describe('OverviewRail', () => {
  it('рисует только переданное содержимое колонки', () => {
    render(
      <OverviewRail>
        <section aria-label="Чат сервера">лента</section>
      </OverviewRail>,
    );
    expect(screen.getByRole('region', { name: 'Чат сервера' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Карта' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Объявление' })).not.toBeInTheDocument();
  });
});
