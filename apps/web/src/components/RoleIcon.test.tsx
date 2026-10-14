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
  it('mixes the role hue with white and adds a soft glow of the same hue', () => {
    const style = roleTextColor('#8B008B');

    expect(style.color).toMatch(/^color-mix\(in srgb, #[0-9a-f]{6} 65%, white\)$/i);
    expect(style.textShadow).toMatch(
      /^0 0 10px color-mix\(in srgb, #[0-9a-f]{6} 55%, transparent\)$/i,
    );
  });
});

describe('RoleName', () => {
  it('shows the name in the role colour', () => {
    render(<RoleName name="Модератор" color="#00AA00" className="font-bold" />);

    const name = screen.getByText('Модератор');
    expect(name).toHaveClass('font-bold');
    expect(name.getAttribute('style')).toContain('color-mix(in srgb');
  });
});
