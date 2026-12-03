// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { RoleIcon, RoleName, roleTextColor } from './RoleIcon';

afterEach(cleanup);

describe('RoleIcon', () => {
  it.each(['VIP', 'Queue priority', 'Приоритет очереди', 'Camera', 'Оператор', 'Intern', 'Стажёр'])(
    'draws a glyph titled with the role name for %s',
    (name) => {
      const { container } = render(<RoleIcon name={name} color="red" />);

      expect(container.querySelector('svg')).not.toBeNull();
      expect(screen.getByTitle(name)).toBeInTheDocument();
    },
  );

  it('renders nothing for a role without a glyph', () => {
    const { container } = render(<RoleIcon name="Администратор" color="red" />);

    expect(container).toBeEmptyDOMElement();
  });

  it('applies the size class to the glyph', () => {
    const { container } = render(<RoleIcon name="VIP" color="red" className="size-5" />);

    expect(container.querySelector('svg')).toHaveClass('size-5');
  });
});

describe('roleTextColor', () => {
  it('points a palette name at its categorical role token (spec §1.10)', () => {
    expect(roleTextColor('amber')).toEqual({ color: 'var(--color-role-amber-ink)' });
  });

  it('keeps the custom hue and sets the lightness per theme: L 0.86 dark, L 0.40 light (§1.10)', () => {
    const style = roleTextColor('#8B008B');

    expect(style.color).toMatch(
      /^light-dark\(oklch\(from #[0-9a-f]{6} 0\.4 c h\), oklch\(from #[0-9a-f]{6} 0\.86 c h\)\)$/i,
    );
    expect(style).not.toHaveProperty('textShadow');
  });
});

describe('RoleName', () => {
  it('shows the name with the requested class', () => {
    render(<RoleName name="Модератор" color="#00AA00" className="font-bold" />);
    expect(screen.getByText('Модератор')).toHaveClass('font-bold');
  });
});
