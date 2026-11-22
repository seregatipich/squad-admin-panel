/**
 * Общая подготовка каждого тестового файла `@squad/web` (`setupFiles` в `vitest.config.ts`).
 *
 * Всё, что нужно только DOM, подключается условно (`typeof document`): файл без
 * `// @vitest-environment happy-dom` (или `jsdom`) идёт в чистом node и не грузит
 * testing-library, jest-dom и react-dom (около четверти секунды CPU на файл). Контракт
 * закреплён в `test-setup-node.test.ts` и `test-setup.test.ts`.
 *
 * Динамический импорт jest-dom заодно подключает типы матчеров ко всей программе `tsc`,
 * поэтому файл лежит внутри `src/`.
 */
import { afterEach, beforeEach, vi } from 'vitest';
import { invalidateReadCache } from './lib/read-cache';
import { resetNavigation } from './test-navigation';

/**
 * Единственная подмена `next/navigation` для всех файлов: управляется через `src/test-navigation.ts`
 * и сбрасывается перед каждым тестом. Файлу не нужен свой `vi.mock('next/navigation')`, поэтому он
 * остаётся в общем проекте Vitest (`shared`), а не уходит в изолированный.
 */
vi.mock('next/navigation', () => import('./test-navigation'));
beforeEach(resetNavigation);

/** `cachedApiGet` держит ответы между маунтами: сбрасываем кэш после каждого теста, чтобы стабы `fetch` не протекали. */
afterEach(() => invalidateReadCache());

if (typeof document !== 'undefined') {
  const { configure } = await import('@testing-library/react');
  await import('@testing-library/jest-dom/vitest');

  /**
   * `findBy*`/`waitFor` по умолчанию ждут ~1000 мс и флакают под нагрузкой хоста (параллельные
   * воркеры). Это касается только testing-library: `vi.waitFor` держит свои 1000 мс и требует
   * явного `{ timeout }`.
   */
  configure({ asyncUtilTimeout: 5000 });
}

/**
 * Ни одна тестовая DOM-среда не ведёт `<dialog>` как браузер: jsdom не реализует
 * `showModal()`/`close()`, happy-dom — фокус внутрь окна и Escape. Полифилл повторяет то, на
 * что опираются `Modal`/`AlertDialog`: атрибут `open`, фокус и цепочку Escape → `cancel` →
 * `close`. Без `HTMLDialogElement` (node) не ставится.
 */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const escapeHandlers = new WeakMap<HTMLDialogElement, (event: KeyboardEvent) => void>();

if (typeof HTMLDialogElement !== 'undefined') {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const notPrevented = this.dispatchEvent(new Event('cancel', { cancelable: true }));
      if (notPrevented) this.close();
    };
    escapeHandlers.set(this, onKeyDown);
    this.addEventListener('keydown', onKeyDown);
    this.querySelector<HTMLElement>(FOCUSABLE)?.focus();
  };

  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement, value?: string) {
    if (value !== undefined) this.returnValue = value;
    this.removeAttribute('open');
    const onKeyDown = escapeHandlers.get(this);
    if (onKeyDown) {
      this.removeEventListener('keydown', onKeyDown);
      escapeHandlers.delete(this);
    }
    this.dispatchEvent(new Event('close'));
  };
}

/**
 * `fetch` happy-dom разрешает относительный URL против `http://localhost:3000` и уходит в
 * сеть, так что тест без стаба говорил бы с живым локальным стеком. Как и `fetch` Node в
 * jsdom, отклоняем сразу; тесты подменяют `fetch` через `vi.stubGlobal`.
 */
if ('happyDOM' in globalThis) {
  globalThis.fetch = (input: RequestInfo | URL) =>
    Promise.reject(
      new TypeError(
        `fetch не застаблен в этом тесте: ${input instanceof Request ? input.url : String(input)}`,
      ),
    );
}
