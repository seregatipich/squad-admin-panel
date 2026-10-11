import type { BridgeClient } from '@squad/bridge-client';
import { type DatabaseClient, events, notifySeedSubscribers } from '@squad/db';
import { seedSchedule, serverSettings, servers } from '@squad/db/schema';
import { type EventEnvelope, STREAM_NAME, seedCallSentPayload } from '@squad/shared-types';
import { and, eq, isNotNull, isNull, or } from 'drizzle-orm';
import type Redis from 'ioredis';
import { v7 as uuidv7 } from 'uuid';
import type {
  SeedingLiveness,
  SeedScheduleEntry,
  SeedScheduleTickDeps,
} from '../seed-schedule-tick.js';
import { isDepotUpdating, sendRconCommand, writeSystemAuditEntry } from './shared.js';

/**
 * How long one scheduled occurrence stays marked as notified. Longer than any
 * notification lead time the schedule UI offers, so repeated ticks inside the
 * lead-time window publish the call once.
 */
const SCHEDULED_SEED_CALL_CLAIM_SECONDS = 2 * 60 * 60;

/**
 * Redis claim key of one scheduled seed call: per schedule entry and
 * occurrence, deliberately NOT the per-server `seed:call:cooldown:<serverId>`
 * key of the API's manual seed-call. Sharing that key made an hourly schedule
 * notify only every other occurrence and let a scheduled call lock a manual one
 * out for two hours.
 */
export function scheduledSeedCallClaimKey(entryId: string, occurrence: Date): string {
  return `seed:call:scheduled:${entryId}:${occurrence.toISOString()}`;
}

/**
 * Loads the seed-schedule entries the tick can still execute: enabled
 * recurring entries, and enabled one-off entries that have not run yet.
 * Filtering executed one-offs in SQL keeps the per-tick read from growing with
 * the calendar's history; the query matches the partial index
 * `seed_schedule_active_idx`.
 */
export async function loadEnabledSeedScheduleEntries(
  db: DatabaseClient,
): Promise<SeedScheduleEntry[]> {
  const rows = await db
    .select({
      id: seedSchedule.id,
      serverId: seedSchedule.serverId,
      startsAt: seedSchedule.startsAt,
      seedLayer: seedSchedule.seedLayer,
      broadcastText: seedSchedule.broadcastText,
      notifyMinutesBefore: seedSchedule.notifyMinutesBefore,
      recurrence: seedSchedule.recurrence,
      lastExecutedAt: seedSchedule.lastExecutedAt,
      createdAt: seedSchedule.createdAt,
    })
    .from(seedSchedule)
    .innerJoin(servers, eq(servers.id, seedSchedule.serverId))
    .where(
      and(
        eq(seedSchedule.enabled, true),
        isNull(servers.deletedAt),
        or(isNotNull(seedSchedule.recurrence), isNull(seedSchedule.lastExecutedAt)),
      ),
    );
  return rows;
}

/**
 * Reads the SEED-1 (`seeding:state:<serverId>`) redis cache maintained by
 * worker-rcon's seeding state machine (`apps/workers/rcon/src/seeding.ts`).
 * Missing or unparseable state is reported as `'unknown'`, which the tick
 * treats the same as `'seeding'` (i.e. not yet confirmed live) — see
 * `runSeedScheduleTick`.
 */
async function getSeedingLiveness(
  redis: Pick<Redis, 'get'>,
  serverId: string,
): Promise<SeedingLiveness> {
  const raw = await redis.get(`seeding:state:${serverId}`);
  if (!raw) return 'unknown';
  try {
    const parsed = JSON.parse(raw) as { state?: unknown };
    return parsed.state === 'live' ? 'live' : parsed.state === 'seeding' ? 'seeding' : 'unknown';
  } catch {
    return 'unknown';
  }
}

async function setLastExecutedAt(
  db: DatabaseClient,
  entryId: string,
  executedAt: Date,
): Promise<void> {
  await db
    .update(seedSchedule)
    .set({ lastExecutedAt: executedAt, updatedAt: new Date() })
    .where(eq(seedSchedule.id, entryId));
}

/**
 * Resolves the SEED-4 join link through the host bridge exactly like
 * `POST /api/v1/servers/:id/seed-call` does (`loadServerContext` in
 * `apps/api/src/routes/server-seed-notifications.ts`): `host_info`'s
 * `hostname`, falling back to its first `ip_addresses` entry. Returns `null`
 * when the bridge call fails or neither is set, the same "host unavailable"
 * condition the API route surfaces as a 503 rather than a broken
 * `steam://connect/127.0.0.1:...` link.
 */
async function resolveSeedJoinLink(
  bridge: Pick<BridgeClient, 'hostInfo'>,
  gamePort: number,
): Promise<string | null> {
  let host: Awaited<ReturnType<BridgeClient['hostInfo']>>;
  try {
    host = await bridge.hostInfo();
  } catch {
    return null;
  }
  const address = host.hostname || host.ip_addresses[0];
  return address ? `steam://connect/${address}:${gamePort}` : null;
}

/**
 * Publishes the scheduled SEED-4 call once per schedule entry occurrence.
 *
 * Every occurrence is claimed under its own key ({@link scheduledSeedCallClaimKey}),
 * so ticks repeating inside one notification window publish once while the
 * next occurrence of a recurring entry always notifies, and the API's manual
 * per-server cooldown is neither consumed nor checked.
 *
 * Loads the server, its settings, and the join-link host BEFORE claiming the
 * key (#1003): a deleted/misconfigured server or an unreachable bridge returns
 * early without touching Redis, so the occurrence is retried by the next tick
 * rather than marked notified when nobody was. Once claimed, an error before
 * the event reaches the server's stream releases the key again rather than
 * silently burning the occurrence with zero notifications sent. An error after
 * that keeps the key: the stream's subscribers are already being notified, and
 * a released key would let the next tick inside the notification window
 * publish the call a second time.
 */
export async function notifyScheduledSeeders(
  db: DatabaseClient,
  redis: Pick<Redis, 'set' | 'xadd' | 'publish' | 'del'>,
  bridge: Pick<BridgeClient, 'hostInfo'>,
  entry: SeedScheduleEntry,
  occurrence: Date,
): Promise<void> {
  const [server, settings] = await Promise.all([
    db.query.servers.findFirst({
      where: and(eq(servers.id, entry.serverId), isNull(servers.deletedAt)),
    }),
    db.query.serverSettings.findFirst({ where: eq(serverSettings.serverId, entry.serverId) }),
  ]);
  if (!server || !settings) return;

  const joinLink = await resolveSeedJoinLink(bridge, settings.gamePort);
  if (!joinLink) return;

  const key = scheduledSeedCallClaimKey(entry.id, occurrence);
  const claimed = await redis.set(
    key,
    occurrence.toISOString(),
    'EX',
    SCHEDULED_SEED_CALL_CLAIM_SECONDS,
    'NX',
  );
  if (!claimed) return;

  let published = false;
  try {
    const payload = seedCallSentPayload.parse({
      server_name: server.displayName,
      join_link: joinLink,
      seed_layer: entry.seedLayer,
      scheduled_for: occurrence.toISOString(),
      source: 'schedule',
      message: entry.broadcastText ?? 'Нужен сид',
    });
    const eventId = uuidv7();
    const ts = new Date();
    const envelope: EventEnvelope = {
      event_id: eventId,
      version: 1,
      type: 'seed.call_sent',
      server_id: entry.serverId,
      ts: ts.toISOString(),
      actor: { kind: 'system', id: null },
      correlation_id: null,
      payload,
    };
    await db.insert(events).values({
      eventId,
      serverId: entry.serverId,
      occurredAt: ts,
      kind: envelope.type,
      version: envelope.version,
      actorKind: 'system',
      actorId: null,
      correlationId: null,
      payload,
    });
    await redis.xadd(
      STREAM_NAME.eventsServer(entry.serverId),
      'MAXLEN',
      '~',
      '10000',
      '*',
      'envelope',
      JSON.stringify(envelope),
    );
    published = true;
    const notified = await notifySeedSubscribers(db, redis, {
      serverId: entry.serverId,
      eventKind: 'seed.call_sent',
      payload,
    });
    await writeSystemAuditEntry(db, {
      actor: { kind: 'system', label: 'seed-scheduler' },
      actionType: 'seed.call_sent',
      targetType: 'seed_schedule',
      targetId: entry.id,
      context: {
        server_id: entry.serverId,
        event_id: eventId,
        occurrence: occurrence.toISOString(),
        notified,
      },
    });
  } catch (err) {
    // Nothing went out yet — release the claim so the next tick can retry this
    // occurrence instead of skipping it for 2 hours over nothing sent.
    if (!published) await redis.del(key).catch(() => undefined);
    throw err;
  }
}

export function createSeedScheduleDeps(
  db: DatabaseClient,
  redis: Pick<Redis, 'get' | 'set' | 'xadd' | 'publish' | 'del'>,
  bridge: Pick<BridgeClient, 'hostInfo'>,
): Omit<SeedScheduleTickDeps, 'now' | 'diag'> {
  return {
    loadEnabledEntries: () => loadEnabledSeedScheduleEntries(db),
    isDepotUpdating: () => isDepotUpdating(redis),
    getSeedingLiveness: (serverId) => getSeedingLiveness(redis, serverId),
    sendRconCommand: (input, requestId) => sendRconCommand(redis, input, requestId),
    notifySeeders: (entry, occurrence) =>
      notifyScheduledSeeders(db, redis, bridge, entry, occurrence),
    setLastExecutedAt: (entryId, executedAt) => setLastExecutedAt(db, entryId, executedAt),
    writeAuditEntry: (entry) => writeSystemAuditEntry(db, entry),
    auditedDepotSkips: new Set<string>(),
  };
}
