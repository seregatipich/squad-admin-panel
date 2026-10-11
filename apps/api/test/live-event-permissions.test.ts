import Fastify, { type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

import diagPlugin from '../src/lib/diag.js';
import liveBusPlugin, { type LiveEvent } from '../src/plugins/live-bus.js';
import liveRoutes from '../src/routes/live.js';

/**
 * `/api/v1/ws/live` forwards a frame only to a socket holding the permission
 * the REST route serving the same data requires: `server:view` alone (the
 * route's own requirement) no longer receives notes, reports, marks, issues,
 * appeals, chat, votes or rule alerts, live or replayed.
 */
let app: ReturnType<typeof Fastify>;
let port: number;

const SERVER_ID = '019dbac8-ceb0-77ab-859b-bfa9a2826601';
const PLAYER_ID = '019dbac8-ceb0-77ab-859b-bfa9a2826602';
const TS = '2026-10-11T00:00:00.000Z';

const note = {
  id: '019dbac8-ceb0-77ab-859b-bfa9a2826603',
  player_id: PLAYER_ID,
  author: { id: PLAYER_ID, name: 'Moderator', role_color: null },
  body: 'private moderator note',
  created_at: TS,
  updated_at: null,
  edited: false,
};

const report = {
  id: '019dbac8-ceb0-77ab-859b-bfa9a2826604',
  server_id: SERVER_ID,
  reporter_player_id: null,
  target_player_id: PLAYER_ID,
  target_raw: null,
  body: 'report body',
  source: 'ui' as const,
  status: 'pending' as const,
  handler_player_id: null,
  resolution_note: null,
  created_at: TS,
  claimed_at: null,
  resolved_at: null,
};

const issue = {
  id: '019dbac8-ceb0-77ab-859b-bfa9a2826605',
  number: 1,
  title: 'issue',
  body: 'issue body',
  state: 'open' as const,
  author_player_id: PLAYER_ID,
  assignee_player_id: null,
  author: null,
  assignee: null,
  labels: [],
  created_at: TS,
  updated_at: TS,
  closed_at: null,
};

function chat(id: string): LiveEvent {
  return {
    type: 'chat.message',
    ts: TS,
    data: {
      id,
      server_id: SERVER_ID,
      ts: TS,
      channel: 'ChatAdmin',
      player_id: null,
      player_name: 'Alpha',
      steam_id64: '76561198012345678',
      eos_id: null,
      message: `admin chat ${id}`,
      source: 'log',
    },
  };
}

/** One frame of every privileged broadcast type, paired with the permission that unlocks it. */
const PRIVILEGED: Array<{ permission: string; event: LiveEvent }> = [
  {
    permission: 'player:view',
    event: { type: 'note.created', ts: TS, data: { player_id: PLAYER_ID, note } },
  },
  {
    permission: 'player:view',
    event: { type: 'note.updated', ts: TS, data: { player_id: PLAYER_ID, note } },
  },
  {
    permission: 'player:view',
    event: { type: 'note.deleted', ts: TS, data: { player_id: PLAYER_ID, note_id: note.id } },
  },
  { permission: 'player:view', event: { type: 'report.created', ts: TS, data: { report } } },
  { permission: 'player:view', event: { type: 'report.updated', ts: TS, data: { report } } },
  {
    permission: 'player:view',
    event: {
      type: 'mark.changed',
      ts: TS,
      data: { player_id: PLAYER_ID, action: 'cleared', mark: {} },
    } as unknown as LiveEvent,
  },
  { permission: 'issue:view', event: { type: 'issue.created', ts: TS, data: { issue } } },
  { permission: 'issue:view', event: { type: 'issue.updated', ts: TS, data: { issue } } },
  {
    permission: 'issue:view',
    event: {
      type: 'issue.comment.created',
      ts: TS,
      data: {
        issue_id: issue.id,
        comment: {
          id: '019dbac8-ceb0-77ab-859b-bfa9a2826606',
          issue_id: issue.id,
          author_player_id: PLAYER_ID,
          author: null,
          body: 'comment',
          created_at: TS,
        },
      },
    },
  },
  {
    permission: 'mod:unban',
    event: { type: 'appeal.created', ts: TS, data: { appeal_id: 'a', number: 1, status: 'open' } },
  },
  {
    permission: 'events:view',
    event: {
      type: 'vote.ended',
      ts: TS,
      data: {
        vote_id: 'v',
        server_id: SERVER_ID,
        vote_type: 'map',
        initiator_player_id: null,
        map_current: null,
        map_next: null,
        map_target: null,
        votes_collected: 1,
        votes_required: 2,
        result: null,
        started_at: TS,
        ended_at: TS,
      },
    },
  },
  {
    permission: 'trigger:view',
    event: {
      type: 'alert.triggered',
      ts: TS,
      data: { event_kind: 'admin_login_new_ip', rule_id: 'r', server_id: SERVER_ID },
    },
  },
];

beforeAll(async () => {
  app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  // biome-ignore lint/suspicious/noExplicitAny: test fixture
  (app as any).decorate('redis', { xadd: async () => '0-0' });
  // Stand-in for the auth plugin: `?perms=a,b` grants those keys on top of the
  // route's own `server:view`.
  app.addHook('onRequest', async (req: FastifyRequest) => {
    const perms = new URL(req.url, 'http://localhost').searchParams.get('perms') ?? '';
    req.user = {
      playerId: PLAYER_ID,
      permissions: {
        permissions: new Set(['server:view', ...perms.split(',').filter(Boolean)]),
        combatView: false,
        canAssignRoles: false,
      },
    } as unknown as typeof req.user;
  });
  await app.register(await import('@fastify/websocket').then((m) => m.default));
  await app.register(diagPlugin);
  await app.register(liveBusPlugin);
  await app.register(liveRoutes);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address();
  if (!addr || typeof addr === 'string') throw new Error('no port');
  port = addr.port;
});

afterAll(async () => {
  await app.close();
});

interface Socket {
  ws: WebSocket;
  frames: Array<{ type: string; ts?: string; events?: string[] }>;
}

async function connect(perms: string[]): Promise<Socket> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/ws/live?perms=${perms.join(',')}`);
  const frames: Socket['frames'] = [];
  ws.on('message', (raw) => frames.push(JSON.parse(raw.toString()) as Socket['frames'][number]));
  await new Promise<void>((resolve) => ws.on('open', () => resolve()));
  return { ws, frames };
}

async function subscribeToChat(sock: Socket): Promise<void> {
  sock.ws.send(JSON.stringify({ type: 'subscribe', events: ['chat.message'] }));
  await waitFor(() => sock.frames.some((f) => f.type === 'subscribed'));
}

/** Publishes an ungated broadcast marker and waits for it, so every earlier frame has arrived. */
async function flush(sockets: Socket[], marker: string): Promise<void> {
  app.liveBus.publish({
    type: 'bridge.connection',
    ts: marker,
    data: { state: 'up', down_for_s: 0 },
  });
  for (const sock of sockets) {
    await waitFor(() => sock.frames.some((f) => f.type === 'bridge.connection' && f.ts === marker));
  }
}

async function close(ws: WebSocket): Promise<void> {
  ws.close();
  await new Promise<void>((resolve) => ws.on('close', () => resolve()));
}

async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const typesOf = (sock: Socket) => sock.frames.map((f) => f.type);

describe('/api/v1/ws/live per-event permission gate', () => {
  it('sends no note, report, mark, issue, appeal, vote or alert frame to a server:view-only socket', async () => {
    const viewOnly = await connect([]);
    const privileged = await connect([...new Set(PRIVILEGED.map((p) => p.permission))]);

    for (const { event } of PRIVILEGED) app.liveBus.publish(event);
    await flush([viewOnly, privileged], 'gate-broadcast');

    for (const { event } of PRIVILEGED) {
      expect(typesOf(viewOnly)).not.toContain(event.type);
      expect(typesOf(privileged)).toContain(event.type);
    }
    await close(viewOnly.ws);
    await close(privileged.ws);
  });

  it('delivers each privileged type with exactly the permission its REST route requires', async () => {
    for (const { permission, event } of PRIVILEGED) {
      const holder = await connect([permission]);
      app.liveBus.publish(event);
      await flush([holder], `gate-${event.type}`);
      expect(typesOf(holder)).toContain(event.type);
      await close(holder.ws);
    }
  });

  it('neither replays nor forwards chat to a subscribed socket without events:view', async () => {
    app.liveBus.publish(chat('chat-before-subscribe'));
    const viewOnly = await connect([]);
    const chatViewer = await connect(['events:view']);
    await subscribeToChat(viewOnly);
    await subscribeToChat(chatViewer);

    app.liveBus.publish(chat('chat-live'));
    await flush([viewOnly, chatViewer], 'gate-chat');

    expect(typesOf(viewOnly)).not.toContain('chat.message');
    const chatIds = chatViewer.frames
      .filter((f) => f.type === 'chat.message')
      .map((f) => (f as unknown as { data: { id: string } }).data.id);
    expect(chatIds).toEqual(expect.arrayContaining(['chat-before-subscribe', 'chat-live']));
    await close(viewOnly.ws);
    await close(chatViewer.ws);
  });

  it('withholds the speaker ids of live and replayed chat from a socket without player:view (#157)', async () => {
    app.liveBus.publish(chat('ids-before-subscribe'));
    const eventsOnly = await connect(['events:view']);
    const withPlayerView = await connect(['events:view', 'player:view']);
    await subscribeToChat(eventsOnly);
    await subscribeToChat(withPlayerView);

    app.liveBus.publish(chat('ids-live'));
    await flush([eventsOnly, withPlayerView], 'gate-chat-ids');

    const idsOf = (sock: Socket) =>
      sock.frames
        .filter((f) => f.type === 'chat.message')
        .map((f) => (f as unknown as { data: ChatData }).data)
        .filter((data) => data.id.startsWith('ids-'));
    interface ChatData {
      id: string;
      steam_id64: string | null;
      eos_id: string | null;
      message: string;
    }

    const redacted = idsOf(eventsOnly);
    expect(redacted.map((d) => d.id)).toEqual(['ids-before-subscribe', 'ids-live']);
    for (const data of redacted) {
      expect(data.steam_id64).toBeNull();
      expect(data.eos_id).toBeNull();
      expect(data.message).toBe(`admin chat ${data.id}`);
    }

    const full = idsOf(withPlayerView);
    expect(full.map((d) => d.id)).toEqual(['ids-before-subscribe', 'ids-live']);
    for (const data of full) expect(data.steam_id64).toBe('76561198012345678');
    await close(eventsOnly.ws);
    await close(withPlayerView.ws);
  });

  it('keeps unprivileged broadcast types flowing to a server:view-only socket', async () => {
    const viewOnly = await connect([]);
    app.liveBus.publish({
      type: 'server.status',
      ts: TS,
      data: { server_id: SERVER_ID, status: 'running', source: 'reconciler' },
    });
    app.liveBus.publish({
      type: 'rcon.status',
      ts: TS,
      data: { server_id: SERVER_ID, state: 'connected' },
    });
    await flush([viewOnly], 'gate-unprivileged');
    expect(typesOf(viewOnly)).toEqual(
      expect.arrayContaining(['server.status', 'rcon.status', 'bridge.connection']),
    );
    await close(viewOnly.ws);
  });
});
