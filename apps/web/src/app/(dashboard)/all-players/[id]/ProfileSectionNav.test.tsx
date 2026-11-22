// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ProfileSectionNav } from './ProfileSectionNav';

afterEach(cleanup);

describe('ProfileSectionNav', () => {
  it('links every profile section to its anchor', () => {
    render(
      <ProfileSectionNav
        sections={[
          { id: 'overview', label: 'Обзор' },
          { id: 'notes', label: 'Заметки' },
        ]}
      />,
    );
    const nav = screen.getByRole('navigation', { name: 'Разделы профиля' });
    expect(within(nav).getByRole('link', { name: 'Обзор' })).toHaveAttribute('href', '#overview');
    expect(within(nav).getByRole('link', { name: 'Заметки' })).toHaveAttribute('href', '#notes');
  });
});
