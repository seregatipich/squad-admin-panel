// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const navigateDocument = vi.fn();
vi.mock('@/lib/document-navigation', () => ({
  navigateDocument: (url: string) => navigateDocument(url),
}));

import PublicWhitelistPage from './page';

const STEAM_ID = '76561198000000001';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const envelope = (code: string) => ({ code, message: code, details: null, request_id: null });
const ME = { player_id: '42', steam_id64: STEAM_ID, canonical_name: 'Ivan', permissions: [] };

function stub(opts: { me?: Response; post?: Response } = {}) {
  const fetchMock = vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    if (url === '/api/v1/me') return opts.me ?? json(ME);
    if (url === '/api/v1/whitelist' && init.method === 'POST') {
      return opts.post ?? json({ id: 1, state: 'pending' }, 201);
    }
    return json(envelope('not_found'), 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function send(message: string) {
  fireEvent.change(await screen.findByLabelText(/Сообщение/), { target: { value: message } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Отправить заявку' })));
}

beforeEach(() => {
  navigateDocument.mockClear();
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PublicWhitelistPage', () => {
  it('invites a visitor without a session to sign in with Steam and comes back here', async () => {
    stub({ me: json(envelope('unauthenticated'), 401) });
    await act(async () => render(<PublicWhitelistPage />));
    await act(async () =>
      fireEvent.click(await screen.findByRole('button', { name: 'Войти через Steam' })),
    );
    expect(navigateDocument).toHaveBeenCalledWith('/api/v1/auth/steam/login');
    expect(window.sessionStorage.getItem('squad:return-to')).toBe('/public/whitelist');
    expect(screen.queryByRole('button', { name: 'Отправить заявку' })).not.toBeInTheDocument();
  });

  it('sends a global request with the typed message and confirms it', async () => {
    const fetchMock = stub();
    await act(async () => render(<PublicWhitelistPage />));
    expect(await screen.findByText(STEAM_ID)).toBeInTheDocument();
    await send('  Играю два года  ');
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ message: 'Играю два года' });
    expect(await screen.findByText('Заявка отправлена.')).toBeInTheDocument();
  });

  it('sends an empty message as null', async () => {
    const fetchMock = stub();
    await act(async () => render(<PublicWhitelistPage />));
    await send('');
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ message: null });
  });

  it('keeps the text and explains the hourly limit on 429', async () => {
    stub({ post: json(envelope('rate_limited'), 429) });
    await act(async () => render(<PublicWhitelistPage />));
    await send('Привет');
    expect(await screen.findByText('Слишком много попыток.')).toBeInTheDocument();
    expect(screen.getByLabelText(/Сообщение/)).toHaveValue('Привет');
  });

  it('says a request is already waiting instead of showing the form', async () => {
    stub({ post: json(envelope('request_pending'), 409) });
    await act(async () => render(<PublicWhitelistPage />));
    await send('Привет');
    expect(await screen.findByText('Ваша заявка уже ждёт решения.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Отправить заявку' })).not.toBeInTheDocument();
  });

  it('turns back into the sign-in invite when the session expired', async () => {
    stub({ post: json(envelope('unauthenticated'), 401) });
    await act(async () => render(<PublicWhitelistPage />));
    await send('Привет');
    expect(await screen.findByText('Сессия истекла — войдите ещё раз.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Войти через Steam' })).toBeInTheDocument();
  });

  it('explains a non-Steam session', async () => {
    stub({ post: json(envelope('steam_session_required'), 403) });
    await act(async () => render(<PublicWhitelistPage />));
    await send('Привет');
    expect(await screen.findByText(/только игроки, вошедшие через Steam/)).toBeInTheDocument();
  });

  it('shows an outage with a retry, not a fake sign-in', async () => {
    stub({ me: json(envelope('internal'), 503) });
    await act(async () => render(<PublicWhitelistPage />));
    expect(await screen.findByText('Не удалось проверить вход.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Войти через Steam' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
  });
});
