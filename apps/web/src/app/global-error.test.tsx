// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GlobalError from './global-error';

/**
 * `GlobalError` returns `<html>`/`<body>`, which React 19 renders as the document singletons of
 * its container's document. Rendered into a `<div>` of the shared test document, the singletons
 * would be that document's own `<html>`/`<body>`, an ancestor of the container: React's event
 * dispatch then climbs that cycle forever, and a later file of the shared worker inherits the
 * rewritten document. A detached document of its own as the root avoids both.
 */
function renderDocument(ui: React.ReactElement): Document {
  const doc = document.implementation.createHTMLDocument('');
  render(ui, { container: doc as unknown as HTMLElement });
  return doc;
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('глобальная граница ошибки', () => {
  it('сообщает по-русски, что приложение не загрузилось, и предлагает повторить', () => {
    const reset = vi.fn();
    const doc = renderDocument(<GlobalError error={new Error('layout failed')} reset={reset} />);

    expect(doc.documentElement.lang).toBe('ru');
    expect(doc.querySelector('h1')?.textContent).toBe('Панель недоступна');
    expect(doc.querySelector('[role="alert"]')?.textContent).toContain(
      'Не удалось загрузить приложение',
    );

    const retry = [...doc.querySelectorAll('button')].find((b) => b.textContent === 'Повторить');
    act(() => (retry as HTMLButtonElement).click());
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('показывает идентификатор записи, когда Next.js его дал', () => {
    const error = Object.assign(new Error('boom'), { digest: 'f00d42' });
    const doc = renderDocument(<GlobalError error={error} reset={vi.fn()} />);
    expect(doc.body.textContent).toContain('f00d42');
  });

  it('пишет ошибку в консоль для диагностики', () => {
    const error = new Error('layout failed');
    renderDocument(<GlobalError error={error} reset={vi.fn()} />);
    expect(console.error).toHaveBeenCalledWith(error);
  });
});
