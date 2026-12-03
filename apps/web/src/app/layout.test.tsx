import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  cookies: vi.fn(),
}));

import { cookies } from 'next/headers';
import RootLayout, { generateMetadata } from './layout';

beforeEach(() => {
  vi.mocked(cookies).mockResolvedValue({ get: () => undefined } as never);
});

describe('RootLayout', () => {
  it('is a valid React component', () => {
    expect(RootLayout).toBeDefined();
    expect(typeof RootLayout).toBe('function');
  });

  it('renders <html lang="ru" class="dark"> when no theme is saved', async () => {
    const element = await RootLayout({ children: null });
    expect(element.props.lang).toBe('ru');
    expect(element.props.className).toBe('dark');
  });

  it('leaves the dark class off when the saved theme is light', async () => {
    vi.mocked(cookies).mockResolvedValue({ get: () => ({ value: 'light' }) } as never);
    const element = await RootLayout({ children: null });
    expect(element.props.className).toBeUndefined();
  });
});

describe('generateMetadata', () => {
  it('returns the Russian title and description', () => {
    const meta = generateMetadata();
    expect(meta.title).toEqual({
      default: 'Squad Admin Panel',
      template: '%s — Squad Admin Panel',
    });
    expect(meta.description).toBe(
      'Опенсорсная self-hosted админ-панель для выделенных серверов Squad',
    );
  });
});
