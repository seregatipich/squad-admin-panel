// @vitest-environment happy-dom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/servers/abc/configs'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));

// Fake Monaco editor/model captured by the `next/dynamic` stub so the test can
// drive the onMount decorations + undo-guard and assert on them.
interface FakeChange {
  range: {
    startLineNumber: number;
    startColumn: number;
    endLineNumber: number;
    endColumn: number;
  };
}
interface CapturedDecoration {
  range: { startLineNumber: number; endLineNumber: number };
  options: { className?: string; hoverMessage?: { value: string } };
}
const editorCapture: {
  onChange?: (v: string | undefined) => void;
  changeListener?: (ev: { changes: FakeChange[] }) => void;
  decorations: CapturedDecoration[];
  undoTriggers: number;
  eol: 'LF' | 'CRLF';
  mounted: boolean;
} = { decorations: [], undoTriggers: 0, eol: 'LF', mounted: false };

function resetCapture() {
  editorCapture.onChange = undefined;
  editorCapture.changeListener = undefined;
  editorCapture.decorations = [];
  editorCapture.undoTriggers = 0;
  editorCapture.eol = 'LF';
  editorCapture.mounted = false;
}

class FakeRange {
  constructor(
    public startLineNumber: number,
    public startColumn: number,
    public endLineNumber: number,
    public endColumn: number,
  ) {}
}

const fakeMonaco = {
  Range: FakeRange,
  editor: {
    EndOfLineSequence: { LF: 0, CRLF: 1 },
    EndOfLinePreference: { TextDefined: 1, LF: 2, CRLF: 3 },
  },
};

function makeFakeEditor(value: string) {
  const model = {
    getValue: (_pref?: number) => value,
    setEOL: (seq: number) => {
      editorCapture.eol = seq === fakeMonaco.editor.EndOfLineSequence.CRLF ? 'CRLF' : 'LF';
    },
  };
  return {
    getModel: () => model,
    createDecorationsCollection: (decs: CapturedDecoration[]) => {
      editorCapture.decorations = decs;
      return {
        clear: () => {
          editorCapture.decorations = [];
        },
        set: (next: CapturedDecoration[]) => {
          editorCapture.decorations = next;
        },
      };
    },
    onDidChangeModelContent: (cb: (ev: { changes: FakeChange[] }) => void) => {
      editorCapture.changeListener = cb;
      return { dispose: () => undefined };
    },
    trigger: (_source: string, handlerId: string) => {
      if (handlerId === 'undo') editorCapture.undoTriggers += 1;
    },
  };
}

vi.mock('next/dynamic', () => ({
  __esModule: true,
  default: () =>
    function MonacoStub(props: {
      value?: string;
      original?: string;
      modified?: string;
      options?: { readOnly?: boolean };
      onChange?: (v: string | undefined) => void;
      onMount?: (editor: unknown, monaco: unknown) => void;
    }) {
      editorCapture.onChange = props.onChange;
      const mountedRef = useRef(false);
      useEffect(() => {
        if (mountedRef.current || !props.onMount) return;
        mountedRef.current = true;
        editorCapture.mounted = true;
        props.onMount(makeFakeEditor(props.value ?? ''), fakeMonaco);
      });
      return (
        <div
          data-testid="monaco-stub"
          data-readonly={String(Boolean(props.options?.readOnly))}
          data-value={props.value ?? ''}
          data-original={props.original}
          data-modified={props.modified}
        />
      );
    },
}));

import { gameWrittenBlockedReason } from './config-model';
import ConfigsPage from './page';

const WRITE_PERMISSIONS = ['config:edit', 'config:rollback'];

/** A LayerRotation.cfg still carrying the markers the removed rotation page wrote (#206). */
const LEGACY_ROTATION_CONTENT = [
  '// operator header',
  '//SQUAD-PANEL BEGIN — не редактировать вручную',
  'Yehorivka RAAS v11',
  '//SQUAD-PANEL END',
].join('\r\n');

const MANAGED_ADMINS_CONTENT = [
  '// operator header',
  '//SQUAD-PANEL BEGIN — не редактировать вручную',
  'Group=Admin:changemap',
  'Admin=76561198000000001:Admin',
  '//SQUAD-PANEL END',
].join('\r\n');

const PLAIN_CONFIG_CONTENT = '[SquadName]\nName=Test Server\n';
const SERVER_CRLF_CONTENT = ['[SquadName]', 'ServerName="X"', 'MaxPlayers=80'].join('\r\n');

function mockFetch(fileName: string, content: string, behavior: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url.endsWith('/configs')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [
                { name: fileName, size: content.length, sha256: 'abc', behavior, exists: true },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      if (url.endsWith(`/configs/${fileName}`)) {
        return Promise.resolve(
          new Response(JSON.stringify({ name: fileName, content, sha256: 'abc', behavior }), {
            status: 200,
          }),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }),
  );
}

interface FetchCall {
  method: string;
  url: string;
  body?: string;
}

interface DriftItemFixture {
  name: string;
  state: 'in_sync' | 'drift' | 'missing' | 'unreachable' | 'unknown';
  disk_sha256: string | null;
  version_sha256: string | null;
  tip_version_id: string | null;
}

/** One row of `GET …/configs/:name/history`, in the shape the API answers with. */
interface VersionFixture {
  id: string;
  sha256: string;
  parent_version_id: string | null;
  author_player_id: string | null;
  author_canonical_name: string;
  author_ip: string | null;
  message: string | null;
  size: number;
  created_at: string;
}

function installFetch(opts: {
  fileName: string;
  content: string;
  behavior: string;
  permissions?: string[];
  drift?: DriftItemFixture[];
  versions?: VersionFixture[];
  putStatus?: number;
}): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({ method, url, body: init?.body as string | undefined });
      if (url.includes('/history')) {
        return Promise.resolve(
          new Response(JSON.stringify({ items: opts.versions ?? [] }), { status: 200 }),
        );
      }
      if (method === 'POST' && url.includes('/restore/')) {
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      }
      if (url.endsWith('/configs/drift')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ items: opts.drift ?? [], checked_at: '2026-07-26T00:00:00Z' }),
            { status: 200 },
          ),
        );
      }
      if (
        method === 'POST' &&
        (url.endsWith('/drift/accept') ||
          url.endsWith('/drift/revert') ||
          url.endsWith('/reset-default'))
      ) {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true, unchanged: false }), { status: 200 }),
        );
      }
      if (url.includes('/versions/')) {
        return Promise.resolve(
          new Response(JSON.stringify({ content: 'tip content\n' }), { status: 200 }),
        );
      }
      if (url.endsWith('/api/v1/me')) {
        return Promise.resolve(
          new Response(JSON.stringify({ permissions: opts.permissions ?? WRITE_PERMISSIONS }), {
            status: 200,
          }),
        );
      }
      if (method === 'POST' && url.endsWith('/restart')) {
        return Promise.resolve(
          new Response(JSON.stringify({ status: 'restarting' }), { status: 200 }),
        );
      }
      if (method === 'PUT' && url.endsWith(`/configs/${opts.fileName}`)) {
        const status = opts.putStatus ?? 200;
        if (status !== 200) {
          return Promise.resolve(new Response('boom', { status }));
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ behavior: opts.behavior, unchanged: false, sha256: 'def' }),
            { status: 200 },
          ),
        );
      }
      if (url.endsWith('/configs')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [
                {
                  name: opts.fileName,
                  size: opts.content.length,
                  sha256: 'abc',
                  behavior: opts.behavior,
                  exists: true,
                },
              ],
            }),
            { status: 200 },
          ),
        );
      }
      if (url.endsWith(`/configs/${opts.fileName}`)) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              name: opts.fileName,
              content: opts.content,
              sha256: 'abc',
              behavior: opts.behavior,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }),
  );
  return calls;
}

beforeEach(() => {
  resetCapture();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function renderPage() {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <ConfigsPage params={Promise.resolve({ id: 'abc' })} />
      </Suspense>,
    );
  });
}

async function openFile(name: string) {
  const fileButton = await screen.findByText(name);
  await act(async () => {
    fileButton.click();
  });
  await screen.findByTestId('monaco-stub');
  await act(async () => {});
}

const BODIES: Record<string, string> = {
  'Server.cfg': '[SquadName]\nServerName="A"\n',
  'MOTD.cfg': 'добро пожаловать\n',
};

function installTwoFiles(): FetchCall[] {
  const calls: FetchCall[] = [];
  const json = (payload: unknown) =>
    Promise.resolve(new Response(JSON.stringify(payload), { status: 200 }));
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({ method, url, body: init?.body as string | undefined });
      if (url.endsWith('/configs/drift')) return json({ items: [] });
      if (url.endsWith('/api/v1/me')) return json({ permissions: WRITE_PERMISSIONS });
      if (url.endsWith('/configs')) {
        return json({
          items: Object.entries(BODIES).map(([name, body]) => ({
            name,
            size: body.length,
            sha256: `sha-${name}`,
            behavior: 'hot_reload',
            exists: true,
          })),
        });
      }
      const hit = Object.keys(BODIES).find((name) => url.endsWith(`/configs/${name}`));
      if (hit) {
        return json({
          name: hit,
          content: BODIES[hit],
          sha256: `sha-${hit}`,
          behavior: 'hot_reload',
        });
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }),
  );
  return calls;
}

/** Снять режим только для чтения: правка включается кнопкой «Изменить». */
async function startEditing() {
  await clickButton('Изменить');
}

async function clickButton(name: string) {
  const button = await screen.findByRole('button', { name });
  await act(async () => {
    button.click();
  });
}

async function confirmDialog(confirmLabel: string) {
  await clickButton(confirmLabel);
}

/**
 * Отказаться от открытого диалога.
 *
 * «Отмена» — имя сразу двух выходов, крестика и кнопки подвала; оператору
 * нужна именно кнопка подвала, она в разметке последняя.
 */
async function cancelDialog() {
  const exits = screen.getAllByRole('button', { name: 'Отмена' });
  const cancel = exits.at(-1);
  if (!cancel) throw new Error('диалог подтверждения не открылся');
  await act(async () => {
    cancel.click();
  });
}

describe('ConfigsPage', () => {
  it('is a valid React component', () => {
    expect(ConfigsPage).toBeDefined();
    expect(typeof ConfigsPage).toBe('function');
  });

  // Map rotation is edited only in this editor (#206): old panel markers no longer lock the file.
  it('edits LayerRotation.cfg like any other file, even with the old panel markers', async () => {
    mockFetch('LayerRotation.cfg', LEGACY_ROTATION_CONTENT, 'rotation');
    await renderPage();
    const fileButton = await screen.findByText('LayerRotation.cfg');
    await act(async () => {
      fileButton.click();
    });
    await screen.findByTestId('monaco-stub');
    expect(screen.queryByText(/управляется панелью/)).not.toBeInTheDocument();

    await startEditing();
    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-readonly', 'false');
  });

  it('opens a plain config file read-only with no banner, and «Изменить» makes it editable', async () => {
    mockFetch('Server.cfg', PLAIN_CONFIG_CONTENT, 'requires_restart');
    await renderPage();
    const fileButton = await screen.findByText('Server.cfg');
    await act(async () => {
      fileButton.click();
    });
    await screen.findByTestId('monaco-stub');
    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-readonly', 'true');
    expect(screen.queryByText(/управляется панелью/)).not.toBeInTheDocument();

    await startEditing();
    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-readonly', 'false');
  });
});

describe('ConfigsPage — Admins.cfg managed segment', () => {
  it('shows the managed banner and stays segment-level editable (not whole-file read-only)', async () => {
    installFetch({
      fileName: 'Admins.cfg',
      content: MANAGED_ADMINS_CONTENT,
      behavior: 'hot_reload',
      permissions: [...WRITE_PERMISSIONS, 'user:manage_roles'],
    });
    await renderPage();
    await openFile('Admins.cfg');
    expect(screen.getByTestId('managed-admins-banner')).toBeInTheDocument();
    expect(screen.getByText(/управляется панелью/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '«Группы»' })).toHaveAttribute(
      'href',
      '/settings/groups',
    );
    // segment-level protection: the file itself remains editable once the
    // operator arms editing — the banner is not whole-file read-only.
    await startEditing();
    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-readonly', 'false');
  });

  it('decorates exactly the managed-segment line range', async () => {
    installFetch({
      fileName: 'Admins.cfg',
      content: MANAGED_ADMINS_CONTENT,
      behavior: 'hot_reload',
    });
    await renderPage();
    await openFile('Admins.cfg');
    expect(editorCapture.decorations).toHaveLength(1);
    expect(editorCapture.decorations[0]?.range.startLineNumber).toBe(2);
    expect(editorCapture.decorations[0]?.range.endLineNumber).toBe(5);
    expect(editorCapture.decorations[0]?.options.className).toBe('squad-managed-segment');
  });

  it('undoes an edit that intersects the segment but lets an outside edit through', async () => {
    installFetch({
      fileName: 'Admins.cfg',
      content: MANAGED_ADMINS_CONTENT,
      behavior: 'hot_reload',
    });
    await renderPage();
    await openFile('Admins.cfg');
    expect(editorCapture.changeListener).toBeTypeOf('function');

    const before = editorCapture.undoTriggers;
    await act(async () => {
      editorCapture.changeListener?.({
        changes: [
          { range: { startLineNumber: 3, startColumn: 1, endLineNumber: 3, endColumn: 5 } },
        ],
      });
    });
    expect(editorCapture.undoTriggers).toBe(before + 1);

    await act(async () => {
      editorCapture.changeListener?.({
        changes: [
          { range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 3 } },
        ],
      });
    });
    expect(editorCapture.undoTriggers).toBe(before + 1);
  });

  it('shows neither banner nor decorations when Admins.cfg has no markers', async () => {
    installFetch({
      fileName: 'Admins.cfg',
      content: '// just a comment, no managed markers\n',
      behavior: 'hot_reload',
    });
    await renderPage();
    await openFile('Admins.cfg');
    expect(screen.queryByTestId('managed-admins-banner')).not.toBeInTheDocument();
    expect(screen.queryByText(/управляется панелью/)).not.toBeInTheDocument();
    expect(editorCapture.decorations).toHaveLength(0);
  });
});

describe('ConfigsPage — restart button', () => {
  it('renders the restart button for a requires_restart file when /me grants server:restart', async () => {
    installFetch({
      fileName: 'Server.cfg',
      content: SERVER_CRLF_CONTENT,
      behavior: 'requires_restart',
      permissions: ['server:restart'],
    });
    await renderPage();
    await openFile('Server.cfg');
    expect(await screen.findByRole('button', { name: 'Рестарт сервера' })).toBeInTheDocument();
  });

  it('hides the restart button when the caller lacks server:restart', async () => {
    installFetch({
      fileName: 'Server.cfg',
      content: SERVER_CRLF_CONTENT,
      behavior: 'requires_restart',
      permissions: [],
    });
    await renderPage();
    await openFile('Server.cfg');
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Рестарт сервера' })).not.toBeInTheDocument();
  });

  it('hides the restart button for a non-requires_restart file even with the permission', async () => {
    installFetch({
      fileName: 'Admins.cfg',
      content: MANAGED_ADMINS_CONTENT,
      behavior: 'hot_reload',
      permissions: ['server:restart'],
    });
    await renderPage();
    await openFile('Admins.cfg');
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Рестарт сервера' })).not.toBeInTheDocument();
  });

  it('offers no restart for ServerMessages.cfg, which the game reads at every match start (#264)', async () => {
    installFetch({
      fileName: 'ServerMessages.cfg',
      content: 'Welcome\n',
      behavior: 'rotation',
      permissions: [...WRITE_PERMISSIONS, 'server:restart'],
    });
    await renderPage();
    await openFile('ServerMessages.cfg');
    await startEditing();
    await act(async () => {
      editorCapture.onChange?.('Welcome back\n');
    });
    await clickButton('Сохранить');

    expect(screen.getByText('Сохранено — применится со следующего матча')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Рестарт сервера' })).not.toBeInTheDocument();
  });

  it('POSTs to /servers/:id/restart after confirmation', async () => {
    const calls = installFetch({
      fileName: 'Server.cfg',
      content: SERVER_CRLF_CONTENT,
      behavior: 'requires_restart',
      permissions: ['server:restart'],
    });
    await renderPage();
    await openFile('Server.cfg');
    await clickButton('Рестарт сервера');

    expect(screen.getByRole('heading', { name: 'Перезапустить сервер?' })).toBeInTheDocument();
    await confirmDialog('Перезапустить сервер');

    expect(
      calls.some((c) => c.method === 'POST' && c.url.endsWith('/api/v1/servers/abc/restart')),
    ).toBe(true);
  });

  it('не перезапускает сервер, если оператор отказался в диалоге', async () => {
    const calls = installFetch({
      fileName: 'Server.cfg',
      content: SERVER_CRLF_CONTENT,
      behavior: 'requires_restart',
      permissions: ['server:restart'],
    });
    await renderPage();
    await openFile('Server.cfg');
    await clickButton('Рестарт сервера');
    await cancelDialog();

    expect(
      screen.queryByRole('heading', { name: 'Перезапустить сервер?' }),
    ).not.toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });
});

describe('ConfigsPage — режим просмотра и правки', () => {
  const SAVE = 'Сохранить';
  const EDIT = 'Изменить';
  const CANCEL = 'Отмена';

  it('открывает файл на просмотр: редактор только для чтения, панели сохранения нет', async () => {
    installFetch({
      fileName: 'Server.cfg',
      content: SERVER_CRLF_CONTENT,
      behavior: 'requires_restart',
    });
    await renderPage();
    await openFile('Server.cfg');

    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-readonly', 'true');
    expect(screen.getByRole('button', { name: EDIT })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: SAVE })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Комментарий к изменению')).not.toBeInTheDocument();
  });

  it('«Изменить» открывает правку: кнопка уходит, появляется панель сохранения', async () => {
    installFetch({
      fileName: 'Server.cfg',
      content: SERVER_CRLF_CONTENT,
      behavior: 'requires_restart',
    });
    await renderPage();
    await openFile('Server.cfg');
    await startEditing();

    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-readonly', 'false');
    expect(screen.queryByRole('button', { name: EDIT })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: SAVE })).toBeInTheDocument();
    expect(screen.getByLabelText('Комментарий к изменению')).toBeInTheDocument();
  });

  it('после успешного сохранения возвращается в просмотр', async () => {
    installFetch({
      fileName: 'Server.cfg',
      content: SERVER_CRLF_CONTENT,
      behavior: 'requires_restart',
    });
    await renderPage();
    await openFile('Server.cfg');
    await startEditing();
    await act(async () => {
      editorCapture.onChange?.(`${SERVER_CRLF_CONTENT}\r\nExtra=1`);
    });
    await clickButton(SAVE);

    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-readonly', 'true');
    expect(screen.getByRole('button', { name: EDIT })).toBeInTheDocument();
  });

  // Без этого оператор, нажавший «Изменить» по ошибке, остался бы в режиме
  // правки навсегда: «Отмена» раньше блокировалась, пока нет правок.
  it('«Отмена» возвращает в просмотр даже когда ничего не поменяли', async () => {
    installFetch({
      fileName: 'Server.cfg',
      content: SERVER_CRLF_CONTENT,
      behavior: 'requires_restart',
    });
    await renderPage();
    await openFile('Server.cfg');
    await startEditing();
    await clickButton(CANCEL);

    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-readonly', 'true');
    expect(screen.getByRole('button', { name: EDIT })).toBeInTheDocument();
  });

  it('«Отмена» откатывает несохранённые правки и не шлёт PUT', async () => {
    const calls = installFetch({
      fileName: 'Server.cfg',
      content: SERVER_CRLF_CONTENT,
      behavior: 'requires_restart',
    });
    await renderPage();
    await openFile('Server.cfg');
    await startEditing();
    await act(async () => {
      editorCapture.onChange?.(`${SERVER_CRLF_CONTENT}\r\nExtra=1`);
    });
    await clickButton(CANCEL);

    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    expect(screen.queryByText('изменено')).not.toBeInTheDocument();
  });

  it('файл под управлением панели не получает кнопку «Изменить» вовсе', async () => {
    mockFetch('License.cfg', PLAIN_CONFIG_CONTENT, 'requires_restart');
    await renderPage();
    await openFile('License.cfg');

    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-readonly', 'true');
    expect(screen.queryByRole('button', { name: EDIT })).not.toBeInTheDocument();
  });

  it('открытие другого файла снова начинается с просмотра', async () => {
    installTwoFiles();
    await renderPage();
    await openFile('Server.cfg');
    await startEditing();
    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-readonly', 'false');

    await openFile('MOTD.cfg');

    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-readonly', 'true');
    expect(screen.getByRole('button', { name: EDIT })).toBeInTheDocument();
  });
});

describe('ConfigsPage — CRLF round-trip', () => {
  it('submits CRLF content back to PUT with \\r\\n intact', async () => {
    const calls = installFetch({
      fileName: 'Server.cfg',
      content: SERVER_CRLF_CONTENT,
      behavior: 'requires_restart',
    });
    await renderPage();
    await openFile('Server.cfg');
    await startEditing();

    const edited = `${SERVER_CRLF_CONTENT}\r\nExtra=1`;
    await act(async () => {
      editorCapture.onChange?.(edited);
    });
    const saveButton = await screen.findByRole('button', { name: 'Сохранить' });
    await act(async () => {
      saveButton.click();
    });

    const put = calls.find(
      (c) => c.method === 'PUT' && c.url.endsWith('/api/v1/servers/abc/configs/Server.cfg'),
    );
    expect(put).toBeDefined();
    const sent = JSON.parse(put?.body ?? '{}') as { content: string };
    expect(sent.content).toContain('\r\n');
    expect(sent.content).toBe(edited);
  });
});

describe('ConfigsPage — BOM и переводы строк при сохранении', () => {
  const BOM = '﻿';
  const BOM_CRLF_CONTENT = `${BOM}[SquadName]\r\nServerName="X"\r\nMaxPlayers=80\r\n`;
  const EDITOR_TEXT = '[SquadName]\r\nServerName="X"\r\nMaxPlayers=80\r\n';

  function sentBody(calls: FetchCall[]): { content: string; base_sha256?: string } {
    const put = calls.find((c) => c.method === 'PUT');
    expect(put).toBeDefined();
    return JSON.parse(put?.body ?? '{}') as { content: string; base_sha256?: string };
  }

  it('отдаёт редактору текст без BOM и выравнивает EOL модели по файлу', async () => {
    installFetch({ fileName: 'Server.cfg', content: BOM_CRLF_CONTENT, behavior: 'hot_reload' });
    await renderPage();
    await openFile('Server.cfg');

    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-value', EDITOR_TEXT);
    expect(editorCapture.eol).toBe('CRLF');
  });

  it('правка одной строки сохраняет BOM и CRLF, остальные байты не меняются', async () => {
    const calls = installFetch({
      fileName: 'Server.cfg',
      content: BOM_CRLF_CONTENT,
      behavior: 'hot_reload',
    });
    await renderPage();
    await openFile('Server.cfg');
    await startEditing();
    await act(async () => {
      editorCapture.onChange?.(EDITOR_TEXT.replace('80', '100'));
    });
    await clickButton('Сохранить');

    expect(sentBody(calls).content).toBe(BOM_CRLF_CONTENT.replace('80', '100'));
  });

  it('не считает файл изменённым, пока Monaco возвращает прежний текст', async () => {
    const calls = installFetch({
      fileName: 'Server.cfg',
      content: BOM_CRLF_CONTENT,
      behavior: 'hot_reload',
    });
    await renderPage();
    await openFile('Server.cfg');
    await startEditing();
    await act(async () => {
      editorCapture.onChange?.(`${EDITOR_TEXT}x`);
    });
    expect(screen.getByText('изменено')).toBeInTheDocument();
    await act(async () => {
      editorCapture.onChange?.(EDITOR_TEXT);
    });

    expect(screen.queryByText('изменено')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('отправляет базовый sha файла с диска вместе с сохранёнными байтами', async () => {
    const calls = installFetch({
      fileName: 'Server.cfg',
      content: BOM_CRLF_CONTENT,
      behavior: 'hot_reload',
    });
    await renderPage();
    await openFile('Server.cfg');
    await startEditing();
    await act(async () => {
      editorCapture.onChange?.(`${EDITOR_TEXT}Extra=1\r\n`);
    });
    await clickButton('Сохранить');

    const sent = sentBody(calls);
    expect(sent.base_sha256).toBe('abc');
    expect(sent.content).toBe(`${BOM_CRLF_CONTENT}Extra=1\r\n`);
  });

  it('LF-файл без BOM остаётся LF, а модель получает EOL = LF', async () => {
    const calls = installFetch({
      fileName: 'Server.cfg',
      content: PLAIN_CONFIG_CONTENT,
      behavior: 'hot_reload',
    });
    await renderPage();
    await openFile('Server.cfg');
    await startEditing();
    await act(async () => {
      editorCapture.onChange?.(`${PLAIN_CONFIG_CONTENT}Extra=1\n`);
    });
    await clickButton('Сохранить');

    expect(editorCapture.eol).toBe('LF');
    expect(sentBody(calls).content).toBe(`${PLAIN_CONFIG_CONTENT}Extra=1\n`);
  });

  describe('смешанные переводы строк', () => {
    const MIXED = 'a=1\r\nb=2\r\nc=3\nd=4\r\n';
    const MIXED_EDITOR_TEXT = 'a=1\r\nb=2\r\nc=3\r\nd=4\r\n';

    it('предупреждает о приведении и не даёт сохранить без подтверждения', async () => {
      const calls = installFetch({
        fileName: 'Server.cfg',
        content: MIXED,
        behavior: 'hot_reload',
      });
      await renderPage();
      await openFile('Server.cfg');
      await startEditing();

      expect(screen.getByText('В файле смешанные переводы строк')).toBeInTheDocument();
      expect(screen.getByText(/при сохранении они будут приведены к CRLF/i)).toBeInTheDocument();
      expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-value', MIXED_EDITOR_TEXT);

      await act(async () => {
        editorCapture.onChange?.(`${MIXED_EDITOR_TEXT}e=5\r\n`);
      });
      expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled();
      expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    });

    it('после подтверждения сохраняет файл с доминирующим CRLF', async () => {
      const calls = installFetch({
        fileName: 'Server.cfg',
        content: MIXED,
        behavior: 'hot_reload',
      });
      await renderPage();
      await openFile('Server.cfg');
      await startEditing();
      await act(async () => {
        editorCapture.onChange?.(`${MIXED_EDITOR_TEXT}e=5\r\n`);
      });
      await clickButton('Привести к CRLF');
      await clickButton('Сохранить');

      expect(sentBody(calls).content).toBe(`${MIXED_EDITOR_TEXT}e=5\r\n`);
      expect(screen.queryByText('В файле смешанные переводы строк')).not.toBeInTheDocument();
    });

    it('не показывает предупреждение для файла с единым EOL', async () => {
      installFetch({ fileName: 'Server.cfg', content: BOM_CRLF_CONTENT, behavior: 'hot_reload' });
      await renderPage();
      await openFile('Server.cfg');
      await startEditing();

      expect(screen.queryByText('В файле смешанные переводы строк')).not.toBeInTheDocument();
    });
  });
});

describe('ConfigsPage — config drift (CFG-2 #64)', () => {
  const DRIFT_ITEM: DriftItemFixture = {
    name: 'MOTD.cfg',
    state: 'drift',
    disk_sha256: 'd15c0000',
    version_sha256: 'aaaa0000',
    tip_version_id: 'tip-0001',
  };

  it('renders config-drift-banner when drift reported', async () => {
    installFetch({
      fileName: 'MOTD.cfg',
      content: 'panel text\n',
      behavior: 'hot_reload',
      drift: [DRIFT_ITEM],
    });
    await renderPage();
    const banner = await screen.findByTestId('config-drift-banner');
    expect(within(banner).getByText('MOTD.cfg')).toBeInTheDocument();
    expect(within(banner).getByRole('button', { name: 'Принять' })).toBeInTheDocument();
    expect(within(banner).getByRole('button', { name: 'Откатить' })).toBeInTheDocument();
    expect(await screen.findByTestId('file-drift-marker')).toBeInTheDocument();
  });

  it('does not render the banner when every file is in sync', async () => {
    installFetch({
      fileName: 'MOTD.cfg',
      content: 'panel text\n',
      behavior: 'hot_reload',
      drift: [{ ...DRIFT_ITEM, state: 'in_sync', disk_sha256: 'aaaa0000' }],
    });
    await renderPage();
    await act(async () => {});
    expect(screen.queryByTestId('config-drift-banner')).not.toBeInTheDocument();
    expect(screen.queryByTestId('file-drift-marker')).not.toBeInTheDocument();
  });

  it('accept and revert buttons call their endpoints after confirm', async () => {
    const calls = installFetch({
      fileName: 'MOTD.cfg',
      content: 'panel text\n',
      behavior: 'hot_reload',
      drift: [DRIFT_ITEM],
    });
    await renderPage();

    await act(async () => {
      within(await screen.findByTestId('config-drift-banner'))
        .getByRole('button', { name: 'Принять' })
        .click();
    });
    await confirmDialog('Принять правку с диска');
    expect(
      calls.some(
        (c) =>
          c.method === 'POST' &&
          c.url.endsWith('/api/v1/servers/abc/configs/MOTD.cfg/drift/accept'),
      ),
    ).toBe(true);

    await act(async () => {
      within(await screen.findByTestId('config-drift-banner'))
        .getByRole('button', { name: 'Откатить' })
        .click();
    });
    await confirmDialog('Откатить к версии панели');
    expect(
      calls.some(
        (c) =>
          c.method === 'POST' &&
          c.url.endsWith('/api/v1/servers/abc/configs/MOTD.cfg/drift/revert'),
      ),
    ).toBe(true);
  });

  it('does not call accept/revert when the confirmation is declined', async () => {
    const calls = installFetch({
      fileName: 'MOTD.cfg',
      content: 'panel text\n',
      behavior: 'hot_reload',
      drift: [DRIFT_ITEM],
    });
    await renderPage();

    await act(async () => {
      within(await screen.findByTestId('config-drift-banner'))
        .getByRole('button', { name: 'Принять' })
        .click();
    });
    await cancelDialog();

    await act(async () => {
      within(await screen.findByTestId('config-drift-banner'))
        .getByRole('button', { name: 'Откатить' })
        .click();
    });
    await cancelDialog();

    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('diff button opens the drift diff view (panel tip vs disk)', async () => {
    const calls = installFetch({
      fileName: 'MOTD.cfg',
      content: 'disk content\n',
      behavior: 'hot_reload',
      drift: [DRIFT_ITEM],
    });
    await renderPage();
    const banner = await screen.findByTestId('config-drift-banner');
    await act(async () => {
      within(banner).getByRole('button', { name: 'Diff' }).click();
    });
    expect(await screen.findByTestId('config-drift-diff')).toBeInTheDocument();
    expect(
      calls.some(
        (c) =>
          c.method === 'GET' &&
          c.url.endsWith('/api/v1/servers/abc/configs/MOTD.cfg/versions/tip-0001'),
      ),
    ).toBe(true);
  });

  it('reset-default calls its endpoint', async () => {
    const calls = installFetch({
      fileName: 'Server.cfg',
      content: SERVER_CRLF_CONTENT,
      behavior: 'requires_restart',
    });
    await renderPage();
    await openFile('Server.cfg');
    await clickButton('Сброс к дефолту');

    expect(
      screen.getByRole('heading', { name: 'Сбросить Server.cfg к депо-дефолту?' }),
    ).toBeInTheDocument();
    await confirmDialog('Сбросить к дефолту');

    expect(
      calls.some(
        (c) =>
          c.method === 'POST' &&
          c.url.endsWith('/api/v1/servers/abc/configs/Server.cfg/reset-default'),
      ),
    ).toBe(true);
  });

  it('hides the reset-default button for panel-managed and managed-segment files', async () => {
    installFetch({
      fileName: 'Admins.cfg',
      content: MANAGED_ADMINS_CONTENT,
      behavior: 'hot_reload',
    });
    await renderPage();
    await openFile('Admins.cfg');
    expect(screen.queryByRole('button', { name: 'Сброс к дефолту' })).not.toBeInTheDocument();
  });
});

describe('ConfigsPage — вкладки и история версий', () => {
  const VERSION: VersionFixture = {
    id: 'ver-0001',
    sha256: 'abcdef0123456789',
    parent_version_id: null,
    author_player_id: 'player-1',
    author_canonical_name: 'Ivan_Admin',
    author_ip: null,
    message: 'поднял лимит игроков',
    size: 42,
    created_at: '2026-07-26T10:00:00.000Z',
  };

  it('переключатель разделов открывает историю версий таблицей', async () => {
    installFetch({
      fileName: 'Server.cfg',
      content: SERVER_CRLF_CONTENT,
      behavior: 'requires_restart',
      versions: [VERSION],
    });
    await renderPage();
    await openFile('Server.cfg');

    await act(async () => {
      screen.getByRole('tab', { name: 'История' }).click();
    });

    expect(screen.getByRole('table', { name: 'История версий файла' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Автор' })).toBeInTheDocument();
    // Regression: the column read `author_email`, a field the API never sends, so every row
    // showed «—» instead of who made the change.
    expect(screen.getByText('Ivan_Admin')).toBeInTheDocument();
  });

  it('пустая история объявляется отдельным состоянием, а не пустой таблицей', async () => {
    installFetch({
      fileName: 'Server.cfg',
      content: SERVER_CRLF_CONTENT,
      behavior: 'requires_restart',
      versions: [],
    });
    await renderPage();
    await openFile('Server.cfg');

    await act(async () => {
      screen.getByRole('tab', { name: 'История' }).click();
    });

    expect(screen.getByText('История пуста')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'История версий файла' })).not.toBeInTheDocument();
  });

  it('восстановление версии проходит только через подтверждение', async () => {
    const calls = installFetch({
      fileName: 'Server.cfg',
      content: SERVER_CRLF_CONTENT,
      behavior: 'requires_restart',
      versions: [VERSION],
    });
    await renderPage();
    await openFile('Server.cfg');
    await act(async () => {
      screen.getByRole('tab', { name: 'История' }).click();
    });

    await clickButton('Восстановить');
    await cancelDialog();
    expect(calls.some((c) => c.method === 'POST' && c.url.includes('/restore/'))).toBe(false);

    await clickButton('Восстановить');
    await confirmDialog('Восстановить как новую версию');
    expect(
      calls.some(
        (c) =>
          c.method === 'POST' &&
          c.url.endsWith('/api/v1/servers/abc/configs/Server.cfg/restore/ver-0001'),
      ),
    ).toBe(true);
  });
});

describe('ConfigsPage — несохранённые правки при переключении файла', () => {
  it('спрашивает подтверждение и открывает соседний файл только после согласия', async () => {
    const calls = installTwoFiles();
    await renderPage();
    await openFile('Server.cfg');

    await act(async () => {
      editorCapture.onChange?.('[SquadName]\nServerName="B"\n');
    });
    expect(screen.getByText('изменено')).toBeInTheDocument();

    await act(async () => {
      screen.getByText('MOTD.cfg').click();
    });
    expect(screen.getByRole('heading', { name: 'Открыть другой файл?' })).toBeInTheDocument();

    await cancelDialog();
    expect(calls.some((c) => c.url.endsWith('/configs/MOTD.cfg'))).toBe(false);
    expect(screen.getByText('изменено')).toBeInTheDocument();

    await act(async () => {
      screen.getByText('MOTD.cfg').click();
    });
    await confirmDialog('Открыть без сохранения');
    expect(calls.some((c) => c.url.endsWith('/api/v1/servers/abc/configs/MOTD.cfg'))).toBe(true);
    expect(screen.queryByText('изменено')).not.toBeInTheDocument();
  });

  it('открывает файл сразу, когда несохранённых правок нет', async () => {
    const calls = installTwoFiles();
    await renderPage();
    await openFile('Server.cfg');

    await act(async () => {
      screen.getByText('MOTD.cfg').click();
    });

    expect(screen.queryByRole('heading', { name: 'Открыть другой файл?' })).not.toBeInTheDocument();
    expect(calls.some((c) => c.url.endsWith('/api/v1/servers/abc/configs/MOTD.cfg'))).toBe(true);
  });
});

describe('ConfigsPage — полоса ошибки', () => {
  it('«Повторить» не стирает несохранённые правки открытого файла', async () => {
    const calls = installFetch({
      fileName: 'Server.cfg',
      content: SERVER_CRLF_CONTENT,
      behavior: 'requires_restart',
      putStatus: 500,
    });
    await renderPage();
    await openFile('Server.cfg');
    await startEditing();

    await act(async () => {
      editorCapture.onChange?.(`${SERVER_CRLF_CONTENT}\r\nExtra=1`);
    });
    await clickButton('Сохранить');

    expect(screen.getByRole('alert')).toHaveTextContent('Запрос к серверу не прошёл');
    const getsBefore = calls.filter(
      (c) => c.method === 'GET' && c.url.endsWith('/api/v1/servers/abc/configs/Server.cfg'),
    ).length;

    await clickButton('Повторить');

    // Файл не перечитан, правка на месте: список файлов обновился, редактор — нет.
    expect(
      calls.filter(
        (c) => c.method === 'GET' && c.url.endsWith('/api/v1/servers/abc/configs/Server.cfg'),
      ).length,
    ).toBe(getsBefore);
    expect(screen.getByText('изменено')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('ConfigsPage — blame', () => {
  function installBlame(truncated: boolean) {
    installTwoFiles();
    const inner = globalThis.fetch as Mock<typeof fetch>;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (url.endsWith('/configs/Server.cfg/blame')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                lines: [
                  {
                    text: '[SquadName]',
                    version_id: 'aaaaaaaa-0000',
                    author_player_id: null,
                    created_at: '2026-09-01T00:00:00.000Z',
                  },
                ],
                authors: {},
                truncated,
              }),
              { status: 200 },
            ),
          );
        }
        return inner(url, init);
      }),
    );
  }

  it('warns that older history was folded into the oldest shown version (#36)', async () => {
    installBlame(true);
    await renderPage();
    await openFile('Server.cfg');
    const tab = await screen.findByRole('tab', { name: 'Blame' });
    await act(async () => {
      tab.click();
    });
    expect(await screen.findByText('Показаны только последние версии файла')).toBeInTheDocument();
  });

  it('shows no such note for a complete history', async () => {
    installBlame(false);
    await renderPage();
    await openFile('Server.cfg');
    const tab = await screen.findByRole('tab', { name: 'Blame' });
    await act(async () => {
      tab.click();
    });
    expect(await screen.findByText('[SquadName]')).toBeInTheDocument();
    expect(screen.queryByText('Показаны только последние версии файла')).not.toBeInTheDocument();
  });
});

describe('ConfigsPage — опрос сервера (#1335)', () => {
  function setVisibility(state: 'visible' | 'hidden') {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  }

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('не опрашивает список файлов по таймеру и молчит на скрытой вкладке', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const calls = installTwoFiles();
    await renderPage();
    await screen.findByText('MOTD.cfg');
    const count = (suffix: string) => calls.filter((c) => c.url.endsWith(suffix)).length;
    const listBefore = count('/configs');
    const driftBefore = count('/configs/drift');

    // Каждый ответ успевает разобраться между тиками: опрос дрейфа пропускает
    // тик, пока предыдущий запрос ещё в полёте, а не наслаивает на него новый.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000 * 3);
    });
    expect(count('/configs')).toBe(listBefore);
    expect(count('/configs/drift')).toBe(driftBefore + 3);

    setVisibility('hidden');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000 * 3);
    });
    expect(count('/configs/drift')).toBe(driftBefore + 3);

    setVisibility('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(count('/configs')).toBe(listBefore + 1);
  });
});

describe('ConfigsPage — гонка ответов при переключении файлов (#607)', () => {
  it('не подставляет содержимое первого файла под редактор второго, если его ответ пришёл позже', async () => {
    let resolveServerCfg!: (r: Response) => void;
    const serverCfgResponse = new Promise<Response>((resolve) => {
      resolveServerCfg = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.endsWith('/configs/drift')) {
          return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
        }
        if (url.endsWith('/api/v1/me')) {
          return Promise.resolve(
            new Response(JSON.stringify({ permissions: [] }), { status: 200 }),
          );
        }
        if (url.endsWith('/configs')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                items: Object.entries(BODIES).map(([name, body]) => ({
                  name,
                  size: body.length,
                  sha256: `sha-${name}`,
                  behavior: 'hot_reload',
                  exists: true,
                })),
              }),
              { status: 200 },
            ),
          );
        }
        if (url.endsWith('/configs/Server.cfg')) return serverCfgResponse;
        if (url.endsWith('/configs/MOTD.cfg')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                name: 'MOTD.cfg',
                content: BODIES['MOTD.cfg'],
                sha256: 'sha-MOTD.cfg',
                behavior: 'hot_reload',
              }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(new Response('not found', { status: 404 }));
      }),
    );

    await renderPage();

    await act(async () => {
      screen.getByText('Server.cfg').click();
    });
    await act(async () => {
      screen.getByText('MOTD.cfg').click();
    });
    await screen.findByTestId('monaco-stub');
    await act(async () => {});

    await act(async () => {
      resolveServerCfg(
        new Response(
          JSON.stringify({
            name: 'Server.cfg',
            content: BODIES['Server.cfg'],
            sha256: 'sha-Server.cfg',
            behavior: 'hot_reload',
          }),
          { status: 200 },
        ),
      );
    });
    await act(async () => {});

    // The editor content must be MOTD's, never Server.cfg's stale payload (which would be PUT back
    // to /configs/MOTD.cfg on save).
    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-value', BODIES['MOTD.cfg']);
  });
});

describe('ConfigsPage — состояние файла и защита правок (#610-#612)', () => {
  const VERSION: VersionFixture = {
    id: 'ver-0001',
    sha256: 'abcdef0123456789',
    parent_version_id: null,
    author_player_id: 'player-1',
    author_canonical_name: 'Ivan_Admin',
    author_ip: null,
    message: 'правка',
    size: 42,
    created_at: '2026-07-26T10:00:00.000Z',
  };

  function installFilesWithHistory(names: string[]): FetchCall[] {
    const calls: FetchCall[] = [];
    const json = (payload: unknown) =>
      Promise.resolve(new Response(JSON.stringify(payload), { status: 200 }));
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        const method = (init?.method ?? 'GET').toUpperCase();
        calls.push({ method, url, body: init?.body as string | undefined });
        if (url.endsWith('/configs/drift')) return json({ items: [] });
        if (url.endsWith('/api/v1/me')) return json({ permissions: WRITE_PERMISSIONS });
        if (url.includes('/history')) return json({ items: [VERSION] });
        if (method === 'POST') return json({ ok: true });
        if (url.includes('/versions/')) return json({ content: 'старое\n' });
        if (url.endsWith('/configs')) {
          return json({
            items: names.map((name) => ({
              name,
              size: 5,
              sha256: `sha-${name}`,
              behavior: 'hot_reload',
              exists: true,
            })),
          });
        }
        const hit = names.find((name) => url.endsWith(`/configs/${name}`));
        if (hit) {
          return json({
            name: hit,
            content: `${hit}\n`,
            sha256: `sha-${hit}`,
            behavior: 'hot_reload',
          });
        }
        return Promise.resolve(new Response('not found', { status: 404 }));
      }),
    );
    return calls;
  }

  it('сбрасывает открытое сравнение версий при переходе на другой файл', async () => {
    installFilesWithHistory(['Server.cfg', 'MOTD.cfg']);
    await renderPage();
    await openFile('Server.cfg');
    await act(async () => {
      screen.getByRole('tab', { name: 'История' }).click();
    });
    await clickButton('Сравнить с текущей');
    expect(await screen.findByText(/Сравнение: версия/)).toBeInTheDocument();

    await act(async () => {
      screen.getByText('MOTD.cfg').click();
    });
    await act(async () => {
      screen.getByRole('tab', { name: 'История' }).click();
    });

    expect(screen.queryByText(/Сравнение: версия/)).not.toBeInTheDocument();
  });

  it('предупреждает о потере правок при восстановлении версии', async () => {
    installFilesWithHistory(['Server.cfg']);
    await renderPage();
    await openFile('Server.cfg');
    await startEditing();
    await act(async () => {
      editorCapture.onChange?.('изменено вручную\n');
    });
    await act(async () => {
      screen.getByRole('tab', { name: 'История' }).click();
    });

    await clickButton('Восстановить');

    expect(screen.getByText(/Несохранённые правки в редакторе будут потеряны/)).toBeInTheDocument();
  });

  it('не предлагает править и восстанавливать License.cfg', async () => {
    installFilesWithHistory(['License.cfg']);
    await renderPage();
    await openFile('License.cfg');

    expect(screen.queryByRole('button', { name: 'Изменить' })).not.toBeInTheDocument();
    expect(screen.getByText('Файл управляется панелью')).toBeInTheDocument();

    await act(async () => {
      screen.getByRole('tab', { name: 'История' }).click();
    });
    expect(screen.queryByRole('button', { name: 'Восстановить' })).not.toBeInTheDocument();
  });
});

/**
 * Стенд с изменяемым «диском»: тест правит `disk` между запросами, как это
 * делает чужая запись, а `onPut`/`onPost` решают, чем ответить на изменение.
 */
interface ScriptedDisk {
  /** `null` — the file is not on disk (404); `'unreadable'` — the bridge read fails (502). */
  [name: string]: { content: string; sha256: string } | null | 'unreadable';
}

const VERSION_FIXTURE: VersionFixture = {
  id: 'ver-0001',
  sha256: 'abcdef0123456789',
  parent_version_id: null,
  author_player_id: 'player-1',
  author_canonical_name: 'Ivan_Admin',
  author_ip: null,
  message: 'правка',
  size: 42,
  created_at: '2026-07-26T10:00:00.000Z',
};

function installScriptedFetch(opts: {
  disk: ScriptedDisk;
  permissions?: string[];
  onPut?: (name: string, body: Record<string, unknown>) => Response | Promise<Response>;
  onPost?: (url: string) => Response | Promise<Response>;
  drift?: DriftItemFixture[];
  meStatus?: number;
}): FetchCall[] {
  const calls: FetchCall[] = [];
  const json = (payload: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(payload), { status }));
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({ method, url, body: init?.body as string | undefined });
      if (url.endsWith('/configs/drift')) return json({ items: opts.drift ?? [] });
      if (url.endsWith('/api/v1/me')) {
        if (opts.meStatus) return json({ error: 'boom' }, opts.meStatus);
        return json({ permissions: opts.permissions ?? WRITE_PERMISSIONS });
      }
      if (url.includes('/history')) return json({ items: [VERSION_FIXTURE] });
      if (method === 'POST') {
        return opts.onPost ? opts.onPost(url) : json({ ok: true, unchanged: false });
      }
      if (url.endsWith('/configs')) {
        return json({
          items: Object.entries(opts.disk).map(([name, file]) => ({
            name,
            size: typeof file === 'object' ? (file?.content.length ?? 0) : 0,
            sha256: typeof file === 'object' ? (file?.sha256 ?? null) : null,
            behavior: 'hot_reload',
            exists: typeof file === 'object' && file !== null,
            unreadable: file === 'unreadable',
          })),
        });
      }
      const name = Object.keys(opts.disk).find((candidate) =>
        url.endsWith(`/configs/${candidate}`),
      );
      if (!name) return Promise.resolve(new Response('not found', { status: 404 }));
      if (method === 'PUT') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return opts.onPut ? opts.onPut(name, body) : json({ unchanged: false, sha256: 'saved' });
      }
      const file = opts.disk[name];
      if (file === 'unreadable') return json({ error: 'bridge_read_failed' }, 502);
      if (!file) return json({ error: 'file_not_found' }, 404);
      return json({ name, ...file, behavior: 'hot_reload' });
    }),
  );
  return calls;
}

function putBodies(calls: FetchCall[]): Array<Record<string, unknown>> {
  return calls.filter((c) => c.method === 'PUT').map((c) => JSON.parse(c.body ?? '{}'));
}

describe('ConfigsPage — конфликт сохранения (stale_base)', () => {
  const STALE = { error: 'stale_base', current_sha256: 'disk-sha' };

  async function editAndSave(text: string) {
    await openFile('Server.cfg');
    await startEditing();
    await act(async () => {
      editorCapture.onChange?.(text);
    });
    await clickButton('Сохранить');
  }

  function conflictingDisk(): { disk: ScriptedDisk; calls: () => FetchCall[] } {
    const disk: ScriptedDisk = { 'Server.cfg': { content: 'my base\n', sha256: 'base-sha' } };
    let attempt = 0;
    let recorded: FetchCall[] = [];
    recorded = installScriptedFetch({
      disk,
      onPut: () => {
        attempt += 1;
        if (attempt === 1) {
          disk['Server.cfg'] = { content: 'someone else\n', sha256: 'disk-sha' };
          return Promise.resolve(new Response(JSON.stringify(STALE), { status: 409 }));
        }
        return Promise.resolve(
          new Response(JSON.stringify({ unchanged: false, sha256: 'saved' }), { status: 200 }),
        );
      },
    });
    return { disk, calls: () => recorded };
  }

  it('оставляет правки оператора и старую основу, а версию с диска предлагает отдельно', async () => {
    const { calls } = conflictingDisk();
    await renderPage();
    await editAndSave('my edit\n');

    const banner = await screen.findByTestId('external-change-banner');
    expect(banner).toHaveTextContent('Сохранение отклонено');
    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-value', 'my edit\n');
    expect(screen.getByText('изменено')).toBeInTheDocument();
    expect(screen.queryByText('Запрос к серверу не прошёл')).not.toBeInTheDocument();

    // Повторное сохранение идёт от прежней основы, а не от sha чужой правки.
    await clickButton('Сохранить');
    expect(putBodies(calls()).map((b) => b.base_sha256)).toEqual(['base-sha', 'base-sha']);
  });

  it('«Загрузить версию с диска» при правках спрашивает подтверждение и подставляет диск', async () => {
    conflictingDisk();
    await renderPage();
    await editAndSave('my edit\n');
    await screen.findByTestId('external-change-banner');

    await clickButton('Загрузить версию с диска');
    expect(screen.getByText('Загрузить версию с диска?')).toBeInTheDocument();
    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-value', 'my edit\n');

    await confirmDialog('Заменить мои правки версией с диска');
    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-value', 'someone else\n');
    expect(screen.queryByText('изменено')).not.toBeInTheDocument();
  });

  it('«Перезаписать своими правками» меняет основу только после подтверждения; правки остаются', async () => {
    const { calls } = conflictingDisk();
    await renderPage();
    await editAndSave('my edit\n');
    await screen.findByTestId('external-change-banner');

    await clickButton('Перезаписать своими правками');
    await cancelDialog();
    expect(screen.getByTestId('external-change-banner')).toBeInTheDocument();

    await clickButton('Перезаписать своими правками');
    await confirmDialog('Перезаписать осознанно');
    expect(screen.queryByTestId('external-change-banner')).not.toBeInTheDocument();
    expect(screen.getByText('изменено')).toBeInTheDocument();

    await clickButton('Сохранить');
    expect(putBodies(calls()).map((b) => b.base_sha256)).toEqual(['base-sha', 'disk-sha']);
    expect(putBodies(calls())[1]?.content).toBe('my edit\n');
  });

  it('перезапись версии с диска, у которой BOM и CRLF, сохраняет и BOM, и CRLF', async () => {
    const disk: ScriptedDisk = { 'Server.cfg': { content: 'my base\n', sha256: 'base-sha' } };
    let attempt = 0;
    const calls = installScriptedFetch({
      disk,
      onPut: () => {
        attempt += 1;
        if (attempt === 1) {
          disk['Server.cfg'] = { content: '﻿a=1\r\nb=2\r\n', sha256: 'disk-sha' };
          return Promise.resolve(new Response(JSON.stringify(STALE), { status: 409 }));
        }
        return Promise.resolve(
          new Response(JSON.stringify({ unchanged: false, sha256: 'saved' }), { status: 200 }),
        );
      },
    });
    await renderPage();
    await editAndSave('my edit\n');
    await screen.findByTestId('external-change-banner');

    await clickButton('Перезаписать своими правками');
    await confirmDialog('Перезаписать осознанно');
    await clickButton('Сохранить');

    expect(putBodies(calls)[1]?.content).toBe('﻿my edit\r\n');
  });
});

describe('ConfigsPage — сохранение и закрытие страницы', () => {
  it('запирает редактор на время запроса и не считает набранное за это время сохранённым', async () => {
    let finishPut!: (r: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finishPut = resolve;
    });
    installScriptedFetch({
      disk: { 'Server.cfg': { content: 'base\n', sha256: 'base-sha' } },
      onPut: () => pending,
    });
    await renderPage();
    await openFile('Server.cfg');
    await startEditing();
    await act(async () => {
      editorCapture.onChange?.('saved text\n');
    });
    const saveButton = await screen.findByRole('button', { name: 'Сохранить' });
    await act(async () => {
      saveButton.click();
    });

    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-readonly', 'true');

    await act(async () => {
      editorCapture.onChange?.('saved text\nand more\n');
    });
    await act(async () => {
      finishPut(
        new Response(JSON.stringify({ unchanged: false, sha256: 'saved' }), { status: 200 }),
      );
    });

    expect(screen.getByText('изменено')).toBeInTheDocument();
    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-readonly', 'false');
    expect(screen.getByTestId('monaco-stub')).toHaveAttribute(
      'data-value',
      'saved text\nand more\n',
    );
  });

  it('просит подтверждения при закрытии вкладки, пока есть несохранённые правки', async () => {
    installScriptedFetch({ disk: { 'Server.cfg': { content: 'base\n', sha256: 'base-sha' } } });
    await renderPage();
    await openFile('Server.cfg');

    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    await startEditing();
    await act(async () => {
      editorCapture.onChange?.('edited\n');
    });
    const dirty = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);

    await clickButton('Отмена');
    const discarded = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(discarded);
    expect(discarded.defaultPrevented).toBe(false);
  });
});

describe('ConfigsPage — файл, который не удалось прочитать', () => {
  it('не показывает и не даёт править текст прежнего файла под именем нового', async () => {
    installScriptedFetch({
      disk: {
        'Server.cfg': { content: 'server text\n', sha256: 'a' },
        'MOTD.cfg': 'unreadable',
      },
    });
    await renderPage();
    await openFile('Server.cfg');
    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-value', 'server text\n');

    await act(async () => {
      screen.getByText('MOTD.cfg').click();
    });
    await act(async () => {});

    expect(screen.queryByTestId('monaco-stub')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Изменить' })).not.toBeInTheDocument();
    expect(screen.getByText('Не удалось открыть файл')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Панель не смогла прочитать файл');
    expect(screen.getByText('не читается')).toBeInTheDocument();
  });
});

describe('ConfigsPage — файла нет на диске', () => {
  it('открывает пустой редактор, а сохранение создаёт файл без базового sha', async () => {
    const calls = installScriptedFetch({
      disk: {
        'Server.cfg': { content: 'server text\n', sha256: 'a' },
        'MOTD.cfg': null,
      },
    });
    await renderPage();
    await openFile('Server.cfg');
    expect(screen.getByText('нет файла')).toBeInTheDocument();

    await act(async () => {
      screen.getByText('MOTD.cfg').click();
    });
    await act(async () => {});

    // Regression: a missing file was a dead end («Не удалось открыть файл»), although
    // saving it is how an operator creates it.
    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-value', '');
    expect(screen.getByTestId('missing-file-notice')).toHaveTextContent('сохранение создаст файл');
    expect(screen.queryByText('Не удалось открыть файл')).not.toBeInTheDocument();

    await startEditing();
    await act(async () => {
      editorCapture.onChange?.('Welcome\n');
    });
    await clickButton('Сохранить');

    const [put] = putBodies(calls);
    expect(put).toEqual({ content: 'Welcome\n' });
    expect(screen.queryByTestId('missing-file-notice')).not.toBeInTheDocument();
  });
});

describe('ConfigsPage — сообщения об успехе и устаревшие ответы', () => {
  it('сохраняет сообщение «сброшен к депо-дефолту» после перечитывания файла', async () => {
    installScriptedFetch({ disk: { 'Server.cfg': { content: 'base\n', sha256: 'a' } } });
    await renderPage();
    await openFile('Server.cfg');
    await clickButton('Сброс к дефолту');
    await confirmDialog('Сбросить к дефолту');
    await act(async () => {});

    expect(screen.getByText('Server.cfg: сброшен к депо-дефолту')).toBeInTheDocument();
  });

  it('сохраняет сообщение «Восстановлено» после перечитывания файла', async () => {
    installScriptedFetch({ disk: { 'Server.cfg': { content: 'base\n', sha256: 'a' } } });
    await renderPage();
    await openFile('Server.cfg');
    await act(async () => {
      screen.getByRole('tab', { name: 'История' }).click();
    });
    await clickButton('Восстановить');
    await confirmDialog('Восстановить как новую версию');
    await act(async () => {});

    expect(screen.getByText('Восстановлено как новая версия')).toBeInTheDocument();
  });

  it('сохраняет сообщение о принятии дрейфа после перечитывания файла', async () => {
    installScriptedFetch({
      disk: { 'Server.cfg': { content: 'base\n', sha256: 'a' } },
      drift: [
        {
          name: 'Server.cfg',
          state: 'drift',
          disk_sha256: 'a',
          version_sha256: 'b',
          tip_version_id: 'v1',
        },
      ],
    });
    await renderPage();
    // Имя файла есть и в баннере дрейфа, и в списке: нужна запись списка.
    const matches = await screen.findAllByText('Server.cfg');
    await act(async () => {
      matches.at(-1)?.click();
    });
    await screen.findByTestId('monaco-stub');
    await clickButton('Принять');
    await confirmDialog('Принять правку с диска');
    await act(async () => {});

    expect(
      screen.getByText('Server.cfg: правка с диска принята как новая версия'),
    ).toBeInTheDocument();
  });

  it('не открывает заново файл A поверх B, если восстановление A закончилось позже переключения', async () => {
    let finishRestore!: (r: Response) => void;
    const restoreDone = new Promise<Response>((resolve) => {
      finishRestore = resolve;
    });
    const calls = installScriptedFetch({
      disk: {
        'Server.cfg': { content: 'server text\n', sha256: 'a' },
        'MOTD.cfg': { content: 'motd text\n', sha256: 'b' },
      },
      onPost: () => restoreDone,
    });
    await renderPage();
    await openFile('Server.cfg');
    await act(async () => {
      screen.getByRole('tab', { name: 'История' }).click();
    });
    await clickButton('Восстановить');
    await clickButton('Восстановить как новую версию');

    await act(async () => {
      screen.getByText('MOTD.cfg').click();
    });
    await act(async () => {});
    const serverReadsBefore = calls.filter(
      (c) => c.method === 'GET' && c.url.endsWith('/configs/Server.cfg'),
    ).length;

    await act(async () => {
      finishRestore(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });
    await act(async () => {});

    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-value', 'motd text\n');
    expect(
      calls.filter((c) => c.method === 'GET' && c.url.endsWith('/configs/Server.cfg')).length,
    ).toBe(serverReadsBefore);
  });
});

describe('ConfigsPage — тексты ошибок', () => {
  it('переводит 403 на запись в понятное сообщение вместо сырого JSON', async () => {
    installScriptedFetch({
      disk: { 'Server.cfg': { content: 'base\n', sha256: 'a' } },
      onPut: () =>
        Promise.resolve(
          new Response(JSON.stringify({ error: 'forbidden', required_permission: 'config:edit' }), {
            status: 403,
          }),
        ),
    });
    await renderPage();
    await openFile('Server.cfg');
    await startEditing();
    await act(async () => {
      editorCapture.onChange?.('edited\n');
    });
    await clickButton('Сохранить');

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Недостаточно прав: нужно право config:edit.');
    expect(alert).not.toHaveTextContent('HTTP 403');
  });
});

describe('ConfigsPage — права на запись', () => {
  it('блокирует «Изменить» и «Сброс к дефолту» и объясняет причину, если нет config:edit', async () => {
    installScriptedFetch({
      disk: { 'Server.cfg': { content: 'base\n', sha256: 'a' } },
      permissions: ['config:view'],
    });
    await renderPage();
    await openFile('Server.cfg');
    await act(async () => {});

    expect(screen.getByRole('button', { name: 'Изменить' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Сброс к дефолту' })).toBeDisabled();
    expect(screen.getByText(/нужно право config:edit/)).toBeInTheDocument();
  });

  it('прячет «Восстановить» без config:rollback и называет нужное право', async () => {
    installScriptedFetch({
      disk: { 'Server.cfg': { content: 'base\n', sha256: 'a' } },
      permissions: ['config:edit'],
    });
    await renderPage();
    await openFile('Server.cfg');
    await act(async () => {});
    await act(async () => {
      screen.getByRole('tab', { name: 'История' }).click();
    });

    expect(screen.queryByRole('button', { name: 'Восстановить' })).not.toBeInTheDocument();
    expect(screen.getByText(/нужно право config:rollback/)).toBeInTheDocument();
  });

  it('для Admins.cfg требует ещё и user:manage_roles', async () => {
    installScriptedFetch({
      disk: { 'Admins.cfg': { content: 'Group=A:b\n', sha256: 'a' } },
      permissions: ['config:edit'],
    });
    await renderPage();
    await openFile('Admins.cfg');
    await act(async () => {});

    expect(screen.getByRole('button', { name: 'Изменить' })).toBeDisabled();
    expect(screen.getByText(/нужно право user:manage_roles/)).toBeInTheDocument();
  });

  it('для Bans.cfg убирает сброс и восстановление версий: файл дописывает игра (#200)', async () => {
    installScriptedFetch({
      disk: { 'Bans.cfg': { content: 'Banned:76561198000000001:0\n', sha256: 'a' } },
      permissions: [...WRITE_PERMISSIONS, 'mod:ban_perm'],
    });
    await renderPage();
    await openFile('Bans.cfg');
    await act(async () => {});

    expect(screen.queryByRole('button', { name: 'Сброс к дефолту' })).not.toBeInTheDocument();

    await act(async () => {
      screen.getByRole('tab', { name: 'История' }).click();
    });

    expect(screen.queryByRole('button', { name: 'Восстановить' })).not.toBeInTheDocument();
    expect(screen.getByText(/Файл дописывает сама игра/)).toBeInTheDocument();
  });

  it('для Bans.cfg блокирует откат дрейфа к версии панели, а принять правку с диска оставляет (#200)', async () => {
    const calls = installScriptedFetch({
      disk: { 'Bans.cfg': { content: 'Banned:76561198000000001:0\n', sha256: 'a' } },
      permissions: [...WRITE_PERMISSIONS, 'mod:ban_perm'],
      drift: [
        {
          name: 'Bans.cfg',
          state: 'drift',
          disk_sha256: 'a',
          version_sha256: 'b',
          tip_version_id: 'v1',
        },
      ],
    });
    await renderPage();

    const banner = await screen.findByTestId('config-drift-banner');
    const revert = within(banner).getByRole('button', { name: 'Откатить' });
    expect(revert).toBeDisabled();
    expect(revert).toHaveAttribute('title', gameWrittenBlockedReason('Bans.cfg'));
    expect(within(banner).getByRole('button', { name: 'Принять' })).toBeEnabled();

    await act(async () => {
      revert.click();
    });

    expect(screen.queryByText('Откатить Bans.cfg к версии панели?')).not.toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('оставляет правку доступной, если права не удалось прочитать: решает API', async () => {
    installScriptedFetch({
      disk: { 'Server.cfg': { content: 'base\n', sha256: 'a' } },
      meStatus: 500,
    });
    await renderPage();
    await openFile('Server.cfg');
    await act(async () => {});

    expect(screen.getByRole('button', { name: 'Изменить' })).toBeEnabled();
  });
});

describe('ConfigsPage — подсветка managed-сегмента после возврата в редактор', () => {
  it('накладывает декорации заново, когда редактор перемонтируется после вкладки «История»', async () => {
    installFetch({
      fileName: 'Admins.cfg',
      content: MANAGED_ADMINS_CONTENT,
      behavior: 'hot_reload',
    });
    await renderPage();
    await openFile('Admins.cfg');
    expect(editorCapture.decorations).toHaveLength(1);

    await act(async () => {
      screen.getByRole('tab', { name: 'История' }).click();
    });
    editorCapture.decorations = [];
    await act(async () => {
      screen.getByRole('tab', { name: 'Редактор' }).click();
    });
    await act(async () => {});

    expect(editorCapture.decorations).toHaveLength(1);
    expect(editorCapture.decorations[0]?.options.className).toBe('squad-managed-segment');
  });
});

describe('ConfigsPage — итог записи в живой сервер', () => {
  async function saveWith(reload: unknown, permissions = WRITE_PERMISSIONS) {
    installScriptedFetch({
      disk: { 'Server.cfg': { content: 'base\n', sha256: 'a' } },
      permissions,
      onPut: () =>
        new Response(
          JSON.stringify({ behavior: 'hot_reload', unchanged: false, sha256: 'b', reload }),
          { status: 200 },
        ),
    });
    await renderPage();
    await openFile('Server.cfg');
    await startEditing();
    await act(async () => {
      editorCapture.onChange?.('base\nMaxPlayers=100\n');
    });
    await clickButton('Сохранить');
  }

  it('говорит «применено» только когда сервер подтвердил перечитывание', async () => {
    await saveWith({ applied: true, via: 'worker-rcon', command: 'AdminReloadServerConfig' });

    expect(screen.getByText('Сохранено и применено: сервер перечитал конфиги')).toBeInTheDocument();
    expect(screen.queryByTestId('write-warning')).not.toBeInTheDocument();
  });

  it('предупреждает, что правка не дошла до игры, если RCON не ответил, и предлагает рестарт', async () => {
    // Regression: the page said «Squad перечитает в течение ~60 секунд» whatever the API
    // reported, so a failed reload looked like a success.
    await saveWith({ applied: false, reason: 'rcon_failed', detail: 'timeout' }, [
      ...WRITE_PERMISSIONS,
      'server:restart',
    ]);

    const warning = screen.getByTestId('write-warning');
    expect(warning).toHaveTextContent('сервер не подтвердил перечитывание конфигов (timeout)');
    expect(within(warning).getByRole('button', { name: 'Рестарт сервера' })).toBeInTheDocument();
  });

  it('для остановленного сервера говорит, что файл прочитается при запуске', async () => {
    await saveWith({ applied: false, reason: 'not_running', detail: 'stopped' });

    expect(
      screen.getByText('Сохранено — сервер не запущен, файл прочитается при запуске'),
    ).toBeInTheDocument();
  });
});

describe('ConfigsPage — внешний сервер и нет права на чтение', () => {
  function installListAnswer(status: number, body: unknown) {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.endsWith('/api/v1/me')) {
          return Promise.resolve(
            new Response(JSON.stringify({ permissions: [] }), { status: 200 }),
          );
        }
        return Promise.resolve(new Response(JSON.stringify(body), { status }));
      }),
    );
  }

  it('объясняет, почему у внешнего сервера нет файлов, без «Повторить» и пустого списка', async () => {
    installListAnswer(409, { error: 'external_server', message: 'hosted outside the panel' });
    await renderPage();
    await act(async () => {});

    expect(await screen.findByText('Файлы этого сервера панели недоступны')).toBeInTheDocument();
    expect(screen.getByText(/Сервер внешний/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Повторить' })).not.toBeInTheDocument();
    expect(screen.queryByText('Файл не выбран')).not.toBeInTheDocument();
    expect(screen.queryByText('Файлы')).not.toBeInTheDocument();
  });

  it('называет недостающее право config:view вместо ошибки запроса', async () => {
    installListAnswer(403, { error: 'forbidden' });
    await renderPage();
    await act(async () => {});

    expect(await screen.findByText('Нет доступа к конфигам')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('ConfigsPage — изменение файла на диске', () => {
  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  async function openWithChangingDisk() {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    const disk: ScriptedDisk = { 'Server.cfg': { content: 'one\n', sha256: 'sha-1' } };
    installScriptedFetch({ disk });
    await renderPage();
    await openFile('Server.cfg');
    disk['Server.cfg'] = { content: 'two\n', sha256: 'sha-2' };
  }

  async function nextPoll() {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
    });
  }

  it('без правок просто показывает новую версию, не задавая вопросов', async () => {
    await openWithChangingDisk();

    await nextPoll();

    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-value', 'two\n');
    expect(screen.queryByTestId('external-change-banner')).not.toBeInTheDocument();
    expect(screen.getByText('Файл обновлён: на диске появилась новая версия')).toBeInTheDocument();
  });

  it('с правками оставляет их и спрашивает, что делать с версией с диска', async () => {
    await openWithChangingDisk();
    await startEditing();
    await act(async () => {
      editorCapture.onChange?.('one\nmine\n');
    });

    await nextPoll();

    expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-value', 'one\nmine\n');
    expect(screen.getByTestId('external-change-banner')).toBeInTheDocument();
  });
});

describe('ConfigsPage — уход со страницы с несохранёнными правками', () => {
  afterEach(() => {
    document.querySelectorAll('[data-testid="outside-link"]').forEach((node) => {
      node.remove();
    });
  });

  function addLink(href: string): HTMLAnchorElement {
    const link = document.createElement('a');
    link.href = href;
    link.textContent = 'Обзор';
    link.dataset.testid = 'outside-link';
    document.body.append(link);
    return link;
  }

  async function editServerCfg() {
    installScriptedFetch({ disk: { 'Server.cfg': { content: 'base\n', sha256: 'a' } } });
    await renderPage();
    await openFile('Server.cfg');
    await startEditing();
    await act(async () => {
      editorCapture.onChange?.('base\nmine\n');
    });
  }

  it('перехватывает переход по ссылке внутри панели и уходит только после согласия', async () => {
    const push = vi.fn();
    vi.mocked(useRouter).mockReturnValue({ push, refresh: vi.fn() } as never);
    await editServerCfg();
    const link = addLink('/servers/abc');
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });

    await act(async () => {
      link.dispatchEvent(click);
    });

    expect(click.defaultPrevented).toBe(true);
    expect(screen.getByText('Уйти со страницы?')).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
    await confirmDialog('Уйти без сохранения');
    expect(push).toHaveBeenCalledWith('/servers/abc');
  });

  it('не мешает переходу, когда правок нет', async () => {
    installScriptedFetch({ disk: { 'Server.cfg': { content: 'base\n', sha256: 'a' } } });
    await renderPage();
    await openFile('Server.cfg');
    const link = addLink('/servers/abc');
    let defaultPrevented = true;
    link.addEventListener('click', (event) => {
      defaultPrevented = event.defaultPrevented;
      event.preventDefault();
    });

    await act(async () => {
      link.click();
    });

    expect(defaultPrevented).toBe(false);
    expect(screen.queryByText('Уйти со страницы?')).not.toBeInTheDocument();
  });
});

describe('ConfigsPage — просмотр правок перед сохранением', () => {
  it('«Показать изменения» сравнивает сохранённый текст с правками, «К правке» возвращает редактор', async () => {
    installScriptedFetch({ disk: { 'Server.cfg': { content: 'base\n', sha256: 'a' } } });
    await renderPage();
    await openFile('Server.cfg');
    await startEditing();
    expect(screen.getByRole('button', { name: 'Показать изменения' })).toBeDisabled();

    await act(async () => {
      editorCapture.onChange?.('base\nmine\n');
    });
    await clickButton('Показать изменения');

    const diff = within(screen.getByTestId('pending-changes-diff')).getByTestId('monaco-stub');
    expect(diff).toHaveAttribute('data-original', 'base\n');
    expect(diff).toHaveAttribute('data-modified', 'base\nmine\n');

    await clickButton('К правке');
    expect(screen.queryByTestId('pending-changes-diff')).not.toBeInTheDocument();
  });
});

describe('ConfigsPage — восстановление версии не оставляет мнимых правок', () => {
  it('после восстановления соседний файл открывается без вопроса о несохранённых правках', async () => {
    const restored = '[SquadName]\nServerName="restored"\n';
    let afterRestore = false;
    const json = (payload: unknown) =>
      Promise.resolve(new Response(JSON.stringify(payload), { status: 200 }));
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.endsWith('/configs/drift')) return json({ items: [] });
        if (url.endsWith('/api/v1/me')) return json({ permissions: WRITE_PERMISSIONS });
        if (url.includes('/history')) {
          return json({
            items: [
              {
                id: 'ver-0001',
                sha256: 'abcdef0123456789',
                parent_version_id: null,
                author_player_id: 'player-1',
                author_canonical_name: 'Ivan_Admin',
                author_ip: null,
                message: 'старая версия',
                size: restored.length,
                created_at: '2026-07-26T10:00:00.000Z',
              },
            ],
          });
        }
        if (method === 'POST' && url.includes('/restore/')) {
          afterRestore = true;
          return json({ ok: true });
        }
        if (url.endsWith('/configs')) {
          return json({
            items: Object.entries(BODIES).map(([name, body]) => ({
              name,
              size: body.length,
              sha256: `sha-${name}`,
              behavior: 'hot_reload',
              exists: true,
            })),
          });
        }
        const hit = Object.keys(BODIES).find((name) => url.endsWith(`/configs/${name}`));
        if (hit) {
          const content = hit === 'Server.cfg' && afterRestore ? restored : BODIES[hit];
          return json({
            name: hit,
            content,
            sha256: `sha-${hit}-${afterRestore}`,
            behavior: 'hot_reload',
          });
        }
        return Promise.resolve(new Response('not found', { status: 404 }));
      }),
    );
    await renderPage();
    await openFile('Server.cfg');
    // @monaco-editor/react applies a new value to a read-only editor with setValue, which fires
    // the change listener it subscribed with the previous render's onChange.
    const staleOnChange = editorCapture.onChange;
    await act(async () => {
      screen.getByRole('tab', { name: 'История' }).click();
    });
    await clickButton('Восстановить');
    await confirmDialog('Восстановить как новую версию');
    await act(async () => {
      staleOnChange?.(restored);
    });

    await act(async () => {
      screen.getByText('MOTD.cfg').click();
    });

    expect(screen.queryByText('Открыть другой файл?')).not.toBeInTheDocument();
    await vi.waitFor(() =>
      expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-value', BODIES['MOTD.cfg']),
    );
  });
});

describe('ConfigsPage — открытый файл в адресе страницы и кнопка «Изменить»', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
    vi.mocked(useSearchParams).mockImplementation(
      () => new URLSearchParams() as unknown as ReturnType<typeof useSearchParams>,
    );
  });

  it('открывает файл, названный в ?file=, без клика', async () => {
    vi.mocked(useSearchParams).mockImplementation(
      () => new URLSearchParams('file=MOTD.cfg') as unknown as ReturnType<typeof useSearchParams>,
    );
    installTwoFiles();
    await renderPage();

    await vi.waitFor(() =>
      expect(screen.getByTestId('monaco-stub')).toHaveAttribute('data-value', BODIES['MOTD.cfg']),
    );
  });

  it('пропускает ?file= с именем, которого нет в списке', async () => {
    vi.mocked(useSearchParams).mockImplementation(
      () => new URLSearchParams('file=Nope.cfg') as unknown as ReturnType<typeof useSearchParams>,
    );
    installTwoFiles();
    await renderPage();
    await screen.findByText('MOTD.cfg');

    expect(screen.queryByTestId('monaco-stub')).not.toBeInTheDocument();
  });

  it('записывает открытый файл в адрес, чтобы его открыла перезагрузка или ссылка', async () => {
    installTwoFiles();
    await renderPage();
    await openFile('Server.cfg');

    expect(new URLSearchParams(window.location.search).get('file')).toBe('Server.cfg');
  });

  it('держит «Изменить» в полосе над редактором, а не в углу поверх текста', async () => {
    installTwoFiles();
    await renderPage();
    await openFile('Server.cfg');

    const edit = await screen.findByRole('button', { name: 'Изменить' });
    const editor = screen.getByTestId('monaco-stub');
    expect(screen.getByText('Файл открыт только для чтения.')).toBeInTheDocument();
    expect(edit.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(edit.closest('.absolute')).toBeNull();
  });
});
