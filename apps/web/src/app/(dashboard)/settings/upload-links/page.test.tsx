// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeProvider } from '@/lib/me-context';
import { json, meWith } from '@/test-support';

const flash = vi.hoisted(() => vi.fn());
vi.mock('@/lib/flash-toast', () => ({ flashToast: flash }));

import UploadLinksPage from './page';

const ISSUED = {
  id: '019a-1',
  token: '019a-1.secretvalue',
  entity_type: 'ban',
  entity_id: 7,
  expires_at: '2026-12-10T12:00:00Z',
};

type Call = { url: string; method: string; body: unknown };

function stub(answer: () => Response = () => json(ISSUED, 201)) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return Promise.resolve(answer());
    }),
  );
  return calls;
}

function mount(permissions: string[] = ['media:write']) {
  render(
    <MeProvider initialMe={meWith(permissions)}>
      <UploadLinksPage />
    </MeProvider>,
  );
}

function fill(type: string, id: string) {
  fireEvent.change(screen.getByLabelText('К чему привязать'), { target: { value: type } });
  fireEvent.change(screen.getByRole('textbox'), { target: { value: id } });
  fireEvent.click(screen.getByRole('button', { name: 'Выдать ссылку' }));
}

afterEach(() => {
  cleanup();
  flash.mockClear();
  vi.unstubAllGlobals();
});

describe('upload links page', () => {
  it('says what is missing without media:write and calls nothing', () => {
    const calls = stub();
    mount(['media:read']);
    expect(screen.getByText('Недостаточно прав')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Выдать ссылку' })).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('issues a token with only entity_type and entity_id and shows the full link and expiry', async () => {
    const calls = stub();
    mount();
    fill('ban', '7');

    const link = await screen.findByDisplayValue(
      `${window.location.origin}/upload/019a-1.secretvalue`,
    );
    expect(link).toHaveAttribute('readonly');
    expect(calls).toEqual([
      {
        url: '/api/v1/media/upload-tokens',
        method: 'POST',
        body: { entity_type: 'ban', entity_id: 7 },
      },
    ]);
    expect(screen.getByText(/Действует до/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Скопировать' })).toBeInTheDocument();
  });

  it('copies the link to the clipboard and confirms', async () => {
    stub();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    mount();
    fill('player', '3');
    fireEvent.click(await screen.findByRole('button', { name: 'Скопировать' }));

    await waitFor(() => expect(flash).toHaveBeenCalledWith('Ссылка скопирована'));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/upload/019a-1.secretvalue`);
  });

  it('tells the operator to copy by hand when the clipboard is refused', async () => {
    stub();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error('denied')) },
    });
    mount();
    fill('note', '3');
    fireEvent.click(await screen.findByRole('button', { name: 'Скопировать' }));
    await waitFor(() => expect(flash).toHaveBeenCalledWith(expect.stringContaining('вручную')));
  });

  it('refuses an empty number without a request', async () => {
    const calls = stub();
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Выдать ссылку' }));
    expect(await screen.findByText(/«Номер»/)).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('translates unknown_entity and never shows the backend message', async () => {
    stub(() =>
      json(
        {
          code: 'unknown_entity',
          message: 'the linked entity does not exist',
          details: null,
          request_id: null,
        },
        400,
      ),
    );
    mount();
    fill('report', '999');
    expect(await screen.findByText(/Объекта с таким номером нет/)).toBeInTheDocument();
    expect(screen.queryByText(/does not exist/)).toBeNull();
  });

  it('drops the controls when the API answers 403 forbidden', async () => {
    stub(() => json({ code: 'forbidden', message: 'x', details: null, request_id: null }, 403));
    mount();
    await act(async () => {
      fill('report', '1');
    });
    expect(await screen.findByText('Недостаточно прав для этого действия.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Выдать ссылку' })).toBeDisabled();
  });
});
