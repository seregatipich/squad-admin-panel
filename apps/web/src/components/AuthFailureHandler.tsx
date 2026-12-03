'use client';

import type { AuthFailure } from '@squad/api-client';
import { useCallback, useEffect, useState } from 'react';
import { AlertDialog } from '@/components/ui';
import { AUTH_FAILURE_EVENT } from '@/lib/auth-failure';
import { navigateDocument } from '@/lib/document-navigation';
import { rememberReturnTo } from '@/lib/return-to';

const STEAM_LOGIN_PATH = '/api/v1/auth/steam/login';

function isAuthFailure(value: unknown): value is AuthFailure {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    (value.kind === 'unauthenticated' || value.kind === 'reauth_required')
  );
}

/** The page the failure happened on, read at that moment. */
function currentPath(): string {
  return `${window.location.pathname}${window.location.search}`;
}

/**
 * Mounted once in the dashboard shell. Reacts to the backend's auth answers
 * announced by the API layer (`lib/auth-failure.ts`):
 * - `401` → back to `/login`, remembering this page for after the login;
 * - `403 reauth_required` → a dialog offering a fresh Steam login (dangerous
 *   permissions need a login younger than 15 minutes), then back here.
 */
export function AuthFailureHandler() {
  const [reauthOpen, setReauthOpen] = useState(false);

  useEffect(() => {
    const onFailure = (event: Event) => {
      const failure: unknown = event instanceof CustomEvent ? event.detail : null;
      if (!isAuthFailure(failure)) return;
      switch (failure.kind) {
        case 'unauthenticated':
          navigateDocument(`/login?${new URLSearchParams({ next: currentPath() }).toString()}`);
          return;
        case 'reauth_required':
          setReauthOpen(true);
          return;
        default: {
          const exhaustive: never = failure;
          return exhaustive;
        }
      }
    };
    window.addEventListener(AUTH_FAILURE_EVENT, onFailure);
    return () => window.removeEventListener(AUTH_FAILURE_EVENT, onFailure);
  }, []);

  const relogin = useCallback(() => {
    rememberReturnTo(currentPath());
    navigateDocument(STEAM_LOGIN_PATH);
  }, []);

  return (
    <AlertDialog
      open={reauthOpen}
      onClose={() => setReauthOpen(false)}
      title="Нужен повторный вход"
      body="Это действие требует входа через Steam не старше 15 минут. После входа вы вернётесь на эту страницу и сможете повторить действие."
      confirmLabel="Войти через Steam"
      cancelLabel="Отмена"
      onConfirm={relogin}
    />
  );
}
