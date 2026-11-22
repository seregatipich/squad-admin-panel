import type { MatcherFunction } from '@testing-library/react';

/**
 * Матчер по полному тексту элемента: технические имена в тексте оформлены через
 * <code> (withCode), поэтому строка разбита на несколько узлов. Находит самый
 * глубокий элемент, чей textContent совпадает.
 */
export function byTextContent(expected: string | RegExp): MatcherFunction {
  const matches = (text: string) =>
    typeof expected === 'string'
      ? text.replace(/\s+/g, ' ').trim() === expected
      : expected.test(text);
  return (_content, element) => {
    if (!element || !matches(element.textContent ?? '')) return false;
    return !Array.from(element.children).some((child) => matches(child.textContent ?? ''));
  };
}
