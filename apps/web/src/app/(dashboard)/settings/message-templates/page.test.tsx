import { describe, expect, it, vi } from 'vitest';

const redirect = vi.fn((href: string) => {
  throw new Error(`redirect:${href}`);
});
vi.mock('next/navigation', () => ({ redirect: (href: string) => redirect(href) }));

import MessageTemplatesPage from './page';

describe('/settings/message-templates', () => {
  it('redirects to the settings index: the backend has no message templates', () => {
    expect(() => MessageTemplatesPage()).toThrow('redirect:/settings');
  });
});
