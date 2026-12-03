// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { RoleBadge } from './RoleBadge';

afterEach(cleanup);

function badge(name: string): HTMLElement {
  const el = screen.getByText(name).closest('[data-slot="role-badge"]');
  if (!(el instanceof HTMLElement)) throw new Error('бейдж не найден');
  return el;
}

describe('RoleBadge', () => {
  it('paints a palette role with its categorical tokens (spec §1.10)', () => {
    render(<RoleBadge name="VIP" color="amber" />);
    expect(badge('VIP').style.getPropertyValue('--role')).toBe('var(--color-role-amber)');
    expect(badge('VIP').style.getPropertyValue('--role-ink')).toBe('var(--color-role-amber-ink)');
  });

  it('keeps a custom HEX colour as is, without a database migration', () => {
    render(<RoleBadge name="Owner" color="#FF0000" />);
    expect(badge('Owner').style.getPropertyValue('--role')).toBe('#FF0000');
    expect(badge('Owner').style.getPropertyValue('--role-ink')).toBe('');
  });

  it('falls back to the neutral tone for an unknown colour', () => {
    render(<RoleBadge name="Стажёр" color="plaid" />);
    expect(badge('Стажёр').style.getPropertyValue('--role')).toBe('var(--color-role-neutral)');
  });
});
