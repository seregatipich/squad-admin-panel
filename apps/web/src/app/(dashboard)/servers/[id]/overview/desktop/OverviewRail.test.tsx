// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

afterEach(cleanup);

import { OverviewRail } from './OverviewRail';

describe('OverviewRail', () => {
  it('ставит карту над чатом, а объявление под ним', () => {
    render(
      <OverviewRail
        map={<section aria-label="Карта">слой</section>}
        chat={<section aria-label="Чат сервера">лента</section>}
        broadcast={<section aria-label="Объявление">поле</section>}
      />,
    );
    const map = screen.getByRole('region', { name: 'Карта' });
    const chat = screen.getByRole('region', { name: 'Чат сервера' });
    const broadcast = screen.getByRole('region', { name: 'Объявление' });
    expect(map.compareDocumentPosition(chat) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(chat.compareDocumentPosition(broadcast) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
