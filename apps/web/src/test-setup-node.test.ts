import { afterAll, describe, expect, it, vi } from 'vitest';
import { cachedApiGet } from './lib/read-cache';

/**
 * Контракт `src/test-setup.ts` для файлов без pragma DOM-среды: они идут в
 * чистом node, и подготовка не должна загружать для них testing-library,
 * jest-dom и react-dom, но обязана по-прежнему сбрасывать кэш чтений после
 * каждого теста. Этот файл намеренно без `// @vitest-environment`; обратная
 * сторона контракта — полная подготовка в DOM-среде — проверяется в
 * `test-setup.test.ts` (happy-dom).
 */
describe('test-setup under the default node environment', () => {
  const fetchMock = vi.fn(() => Promise.resolve(new Response('{}', { status: 200 })));
  vi.stubGlobal('fetch', fetchMock);
  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it('runs without a DOM', () => {
    expect(typeof document).toBe('undefined');
    expect(typeof HTMLDialogElement).toBe('undefined');
  });

  it('does not register the jest-dom matchers, so jest-dom was never loaded', () => {
    expect('toBeInTheDocument' in expect(1)).toBe(false);
  });

  it('resets the read cache after each test: the first test fills it', async () => {
    await cachedApiGet('/api/v1/test-setup/node');
    await cachedApiGet('/api/v1/test-setup/node');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('resets the read cache after each test: the next test starts empty', async () => {
    await cachedApiGet('/api/v1/test-setup/node');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
