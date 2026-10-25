// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MeBrowser } from './MeBrowser';

const TEST_TIMEOUT_MS = 15_000;

const ROLE = {
  role_id: 'role-1',
  role_name: 'VIP',
  role_expires_at: '2099-08-26T10:00:00.000Z',
};

/** Answers every fetch with `body` and `status`, recording the requested URLs. */
function stubApi(status: number, body: unknown) {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      urls.push(url);
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    }),
  );
  return urls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('MeBrowser', () => {
  it(
    'shows the signed-in player’s role and until when it holds',
    async () => {
      const urls = stubApi(200, ROLE);
      render(<MeBrowser displayName="VipPlayer" />);

      expect(await screen.findByText('VIP')).toBeInTheDocument();
      expect(screen.getByText('VipPlayer')).toBeInTheDocument();
      expect(screen.getByText(/Действует до/)).toBeInTheDocument();
      expect(urls).toEqual(['/api/v1/me/role']);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'says so when the role is permanent or missing',
    async () => {
      stubApi(200, { ...ROLE, role_expires_at: null });
      render(<MeBrowser displayName="VipPlayer" />);
      expect(await screen.findByText('Роль выдана бессрочно.')).toBeInTheDocument();

      cleanup();
      stubApi(200, { role_id: null, role_name: null, role_expires_at: null });
      render(<MeBrowser displayName="VipPlayer" />);
      expect(await screen.findByText('Роль сейчас не назначена.')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reports a failed load instead of rendering stale data',
    async () => {
      stubApi(401, { error: 'unauthenticated' });
      render(<MeBrowser displayName="VipPlayer" />);

      expect(await screen.findByText('Сессия истекла — войдите заново.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );
});
