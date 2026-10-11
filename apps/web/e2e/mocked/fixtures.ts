import { readFileSync } from 'node:fs';
import { test as base, expect, type Page, type Route } from '@playwright/test';

/** The operator `GET /api/v1/me` answers with, on the server (stub API) and in the browser. */
export const ME = JSON.parse(readFileSync(new URL('./me.json', import.meta.url), 'utf8')) as {
  player_id: string;
  permissions: string[];
};

/** The server every mocked spec works with. */
export const SERVER_ID = '019dc169-5555-7000-a000-000000000555';
export const SERVER_NAME = 'Mocked Squad #1';

/**
 * `GET /api/v1/servers/:id` for {@link SERVER_ID}: the fields the overview,
 * the settings page and the section layout read.
 */
export function serverDetail(status: string, players = 0) {
  return {
    server: {
      id: SERVER_ID,
      display_name: SERVER_NAME,
      slug: 'mocked-1',
      status,
      runtime: 'container',
      tags: [],
      license: null,
      created_at: '2026-04-20T10:00:00.000Z',
      updated_at: '2026-04-20T10:00:00.000Z',
    },
    settings: {
      server_id: SERVER_ID,
      game_port: 7787,
      query_port: 27165,
      beacon_port: 15000,
      rcon_port: 21114,
      max_players: 80,
      tickrate: 60,
      multihome: '0.0.0.0',
      install_path: '/squad',
      seed_live_at: 40,
      seed_hysteresis: 5,
      chat_commands_enabled: false,
      rules_text: null,
      archive_logs_to_backup: false,
    },
    rcon_status: { state: 'connected', player_count: players },
    a2s_status: null,
    container: {
      state: status,
      running: status === 'running',
      started_at: null,
      finished_at: null,
      image: null,
      pid: null,
      restart_count: 0,
      exit_code: 0,
    },
    host: null,
  };
}

/** A request the page sent to a mocked endpoint. */
export interface RecordedCall {
  method: string;
  path: string;
  body: unknown;
}

/** What a mocked endpoint answers: a JSON body (default `{}`) and a status (default 200). */
export interface MockReply {
  status?: number;
  json?: unknown;
}

type Responder = MockReply | ((call: RecordedCall) => MockReply);

/**
 * Per-test API double for the browser side of the panel.
 *
 * Every `/api/v1/**` call that no test mocked is answered with 404
 * `{"error":"not_mocked"}` and noted in {@link PanelApi.unmocked}, so a missing
 * mock shows up as a named path instead of a hung page. A later
 * {@link PanelApi.respond} for the same method and path replaces an earlier one,
 * which is how a test flips an endpoint from success to failure.
 */
export class PanelApi {
  /** Every request to a mocked endpoint, in order. */
  readonly calls: RecordedCall[] = [];
  /** Paths of requests nobody mocked. */
  readonly unmocked: string[] = [];
  private liveBusSocket: { send: (frame: string) => void } | null = null;

  constructor(private readonly page: Page) {}

  /** Registers the catch-all, the operator identity and the silent live-bus socket. */
  async install(): Promise<void> {
    await this.page.route('**/api/v1/**', async (route) => {
      const { pathname } = new URL(route.request().url());
      this.unmocked.push(`${route.request().method()} ${pathname}`);
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'not_mocked', path: pathname }),
      });
    });
    await this.respond('GET', '/api/v1/me', { json: ME });
    // Calls the dashboard shell makes on every page: the server chips and the pending-reports badge.
    await this.respond('GET', '/api/v1/servers', { json: { items: [] } });
    await this.respond('GET', '/api/v1/reports', { json: { items: [], total: 0 } });
    await this.page.routeWebSocket(/\/api\/v1\/ws\/live(\?.*)?$/, (socket) => {
      this.liveBusSocket = socket;
    });
    await this.page.routeWebSocket(/\/api\/v1\/.*\/ws(\?.*)?$/, () => {});
  }

  /** Answers `method` requests to the exact `path` (query string ignored). */
  async respond(method: string, path: string, responder: Responder): Promise<void> {
    await this.page.route(
      (url) => url.pathname === path,
      async (route: Route) => {
        const request = route.request();
        if (request.method() !== method) return route.fallback();
        const call: RecordedCall = {
          method,
          path,
          body: request.postData() ? JSON.parse(request.postData() ?? 'null') : undefined,
        };
        this.calls.push(call);
        const reply = typeof responder === 'function' ? responder(call) : responder;
        await route.fulfill({
          status: reply.status ?? 200,
          contentType: 'application/json',
          body: JSON.stringify(reply.json ?? {}),
        });
      },
    );
  }

  /** Requests that reached the mocked `method` + `path`. */
  callsTo(method: string, path: string): RecordedCall[] {
    return this.calls.filter((call) => call.method === method && call.path === path);
  }

  /** Pushes one event to the page over the mocked live bus (`/api/v1/ws/live`). */
  pushLiveEvent(type: string, data: Record<string, unknown>): void {
    if (!this.liveBusSocket) throw new Error('the page has not opened the live bus yet');
    this.liveBusSocket.send(JSON.stringify({ type, ts: new Date().toISOString(), data }));
  }
}

interface Fixtures {
  /** A page signed in as an operator with every permission, plus its API double. */
  panel: { page: Page; api: PanelApi };
}

export const test = base.extend<Fixtures>({
  panel: async ({ context, page, baseURL }, use) => {
    await context.addCookies([
      {
        name: '__Host-sid',
        value: 'mocked-session',
        // `__Host-` requires Secure + Path=/ + no Domain; Chromium accepts a Secure cookie on
        // plain-http localhost, which is what the mocked config serves.
        domain: new URL(baseURL ?? 'http://localhost:3107').hostname,
        path: '/',
        secure: true,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ]);
    const api = new PanelApi(page);
    await api.install();
    await use({ page, api });
  },
});

export { expect };
