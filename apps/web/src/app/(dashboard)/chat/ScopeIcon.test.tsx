// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CHAT_SCOPES, SCOPE_META, type ScopeIconKey, scopeMeta } from './helpers';
import { ScopeIcon } from './ScopeIcon';

afterEach(cleanup);

function svgMarkup(icon: ScopeIconKey): string {
  const { container, unmount } = render(<ScopeIcon icon={icon} />);
  const markup = container.innerHTML;
  unmount();
  return markup;
}

describe('ScopeIcon', () => {
  it('draws an svg for the icon of every chat scope', () => {
    for (const scope of CHAT_SCOPES) {
      expect(svgMarkup(SCOPE_META[scope].icon), scope).toContain('<svg');
    }
  });

  it('gives each scope its own glyph', () => {
    const markups = CHAT_SCOPES.map((scope) => svgMarkup(SCOPE_META[scope].icon));

    expect(new Set(markups).size).toBe(CHAT_SCOPES.length);
  });

  it('uses the plain chat bubble for a scope the panel does not know', () => {
    expect(svgMarkup(scopeMeta('not-a-scope').icon)).toBe(svgMarkup('chat'));
  });

  it('passes icon props to the glyph', () => {
    const { container } = render(<ScopeIcon icon="globe" className="size-6" />);

    expect(container.querySelector('svg')).toHaveClass('size-6');
  });
});
