// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QuickActionsRow } from './QuickActionsRow';

// Separate from QuickActionsRow.test.tsx, which mocks the dialog module for the
// whole file: this one mounts the real QuickModerationDialog and TemplatePicker.

const TEMPLATE = {
  id: 't-1',
  title: 'Правила',
  body: '{player}, правила сервера {server}: без читов',
  category: 'warn',
  locale: 'ru',
  sort_order: 0,
  is_enabled: true,
  created_by: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

/** Routes fetch by URL: presence, message templates and the bulk moderation POST. */
function stubApi(serverName: string | null) {
  const bulkBodies: Array<{ reason: string; server_id: string }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/presence')) {
        const session = { server_id: 'srv-1', server_name: serverName, disconnected_at: null };
        return Promise.resolve(new Response(JSON.stringify({ sessions: [session] })));
      }
      if (url.includes('message-templates')) {
        return Promise.resolve(new Response(JSON.stringify([TEMPLATE])));
      }
      bulkBodies.push(JSON.parse(String(init?.body)));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            applied: 1,
            failed: 0,
            results: [{ player_id: 'p-1', status: 'applied' }],
          }),
        ),
      );
    }),
  );
  return bulkBodies;
}

async function openWarnDialogAndPickTemplate() {
  render(
    <QuickActionsRow
      playerId="p-1"
      name="Alpha"
      permissions={['mod:warn']}
      canBanNick={false}
      onBanNick={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /Предупредить/ }));
  fireEvent.click(await screen.findByRole('button', { name: /Правила/ }));
  return screen.getByLabelText(/причина/i) as HTMLTextAreaElement;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('QuickActionsRow with the real QuickModerationDialog', () => {
  it('fills {server} with the name of the open session server and submits it as the reason', async () => {
    const bulkBodies = stubApi('Deadline Training');
    const reason = await openWarnDialogAndPickTemplate();

    expect(reason.value).toBe('Alpha, правила сервера Deadline Training: без читов');

    const dialog = document.querySelector('dialog') as HTMLDialogElement;
    fireEvent.click(within(dialog).getByRole('button', { name: 'Предупредить' }));
    await waitFor(() => expect(bulkBodies).toHaveLength(1));
    expect(bulkBodies[0]).toMatchObject({
      server_id: 'srv-1',
      reason: 'Alpha, правила сервера Deadline Training: без читов',
    });
  });

  it('keeps {server} literal when the session has no server name', async () => {
    stubApi(null);
    const reason = await openWarnDialogAndPickTemplate();
    expect(reason.value).toContain('{server}');
  });
});
