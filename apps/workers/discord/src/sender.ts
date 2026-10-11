import type { DatabaseClient } from '@squad/db';
import { discordMessageTemplates, discordWebhooks, servers } from '@squad/db/schema';
import {
  type DiscordEmbedTemplate,
  defaultDiscordTemplate,
  isDiscordEmbedTemplate,
  renderDiscordTemplate,
} from '@squad/shared-config';
import type { EventEnvelope } from '@squad/shared-types';
import { eq } from 'drizzle-orm';
import type { Logger } from 'pino';
import { decryptString, deserialize } from './crypto.js';
import { readRetryAfterMs } from './discord-rest.js';
import { buildTemplateContext, mapEventToDiscordType } from './mapping.js';

/** Hard ceiling on non-429 delivery attempts (network error or non-2xx status) per webhook. */
const MAX_SEND_ATTEMPTS = 5;
/** Hard ceiling on consecutive 429 retries per webhook, so a permanently-throttled webhook still gives up. */
const MAX_RATE_LIMIT_RETRIES = 5;
const BASE_BACKOFF_MS = 500;
/**
 * Longest `Retry-After` the sender is willing to sleep through. Delivery is
 * sequential, so sleeping out a global ban or a Cloudflare block (hundreds or
 * thousands of seconds) would stall every other event; a longer wait counts
 * as a failed delivery and the consumer's retry takes it from there.
 */
export const MAX_RETRY_AFTER_MS = 60_000;
/**
 * Longest a single webhook POST may spend sleeping across all of its retries
 * (rate-limit waits and backoff together). Delivery is sequential, so one
 * webhook that keeps answering 429 with a long `Retry-After` must not hold up
 * every other delivery for minutes; past the budget it counts as failed and the
 * consumer's retry takes it from there.
 */
export const MAX_TOTAL_RETRY_WAIT_MS = 60_000;
/**
 * Error codes (on the error or its `cause`, as undici reports them) of a
 * connection that failed before any request byte was sent. Only these are
 * safe to retry: Discord webhooks have no idempotency key, so retrying a POST
 * that may already have been accepted would post the embed twice.
 */
const PRE_SEND_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);
/** Default per-request timeout for one webhook POST (headers and body). */
const DEFAULT_WEBHOOK_TIMEOUT_MS = 10_000;

export interface SenderDeps {
  db: DatabaseClient;
  encryptionKey: Buffer;
  /** Injected so tests can substitute a fake without touching the network. */
  fetchImpl: typeof fetch;
  /** Injected so retry-delay tests don't have to wait in real time. */
  sleep: (ms: number) => Promise<void>;
  log: Logger;
  /** Used to build `{player_url}` links; `null` disables them. */
  panelBaseUrl: string | null;
  /** Per-request timeout for one webhook POST; defaults to `DEFAULT_WEBHOOK_TIMEOUT_MS`. */
  requestTimeoutMs?: number;
}

/**
 * Remembers which webhooks already received a given event, so a retried
 * delivery (see `apps/workers/discord/src/consume.ts`) re-posts only to the
 * webhooks that failed last time.
 */
export interface WebhookDeliveryLedger {
  /** Resolves `true` when `webhookId` already received this event's embed. */
  isDelivered(webhookId: string): Promise<boolean>;
  /** Records a successful POST of this event's embed to `webhookId`. */
  markDelivered(webhookId: string): Promise<void>;
}

export interface DeliveryResult {
  /** Webhooks the embed was successfully POSTed to (2xx, after any retries). */
  sent: number;
  /** Webhooks that never got the embed after exhausting all retries. */
  failed: number;
  /**
   * Webhooks whose POST may or may not have reached Discord (timed out, or the
   * connection broke after the request was sent). They are not re-posted —
   * that could duplicate the embed — and are recorded in the ledger as
   * delivered.
   */
  unconfirmed: number;
  /** Webhooks that hit at least one 429 while being delivered (whether or not they eventually succeeded). */
  rateLimited: number;
}

function backoffMs(attempt: number): number {
  return BASE_BACKOFF_MS * 2 ** (attempt - 1);
}

/** True when `err` is a connection failure that happened before the request was sent. */
function failedBeforeSend(err: unknown): boolean {
  const code = (value: unknown): unknown =>
    value && typeof value === 'object' ? (value as { code?: unknown }).code : undefined;
  const ownCode = code(err);
  const causeCode = code(
    err && typeof err === 'object' ? (err as { cause?: unknown }).cause : null,
  );
  return [ownCode, causeCode].some(
    (candidate) => typeof candidate === 'string' && PRE_SEND_ERROR_CODES.has(candidate),
  );
}

type PostOutcome = 'sent' | 'failed' | 'unconfirmed';

interface WebhookPayload {
  content?: string;
  embeds: [DiscordEmbedTemplate];
  allowed_mentions?: { parse: string[] };
}

function buildPayload(embed: DiscordEmbedTemplate, mentionEveryone: boolean): WebhookPayload {
  const payload: WebhookPayload = { embeds: [embed] };
  if (mentionEveryone) {
    payload.content = '@everyone';
    payload.allowed_mentions = { parse: ['everyone'] };
  }
  return payload;
}

/**
 * POSTs one rendered embed to one webhook URL. 429 responses wait for
 * Discord's advertised retry delay and are retried without counting against
 * `MAX_SEND_ATTEMPTS` (capped separately by `MAX_RATE_LIMIT_RETRIES` so a
 * webhook stuck in a 429 loop still eventually gives up); an advertised delay
 * above `MAX_RETRY_AFTER_MS` gives up at once instead of sleeping, and so does
 * a wait that would take the POST past `MAX_TOTAL_RETRY_WAIT_MS` of sleeping
 * in total. A 5xx response and a connection that failed before the request
 * was sent count as normal attempts with exponential backoff. A timeout or a
 * connection that broke after the request was sent is `unconfirmed` and never
 * retried: Discord may have accepted the POST, and a webhook has no
 * idempotency key. Never throws.
 */
async function postWebhook(
  deps: SenderDeps,
  url: string,
  payload: WebhookPayload,
): Promise<{ outcome: PostOutcome; rateLimited: boolean }> {
  let attempt = 0;
  let rateLimitRetries = 0;
  let rateLimited = false;
  let waitedMs = 0;

  /** Sleeps `ms` unless that would exceed the POST's total wait budget; returns false then. */
  const waitWithinBudget = async (ms: number): Promise<boolean> => {
    if (waitedMs + ms > MAX_TOTAL_RETRY_WAIT_MS) {
      deps.log.error(
        { waitedMs, nextWaitMs: ms },
        'discord webhook post exceeded its retry wait budget; giving up',
      );
      return false;
    }
    waitedMs += ms;
    await deps.sleep(ms);
    return true;
  };

  for (;;) {
    let res: Response;
    try {
      res = await deps.fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(deps.requestTimeoutMs ?? DEFAULT_WEBHOOK_TIMEOUT_MS),
      });
    } catch (err) {
      if (!failedBeforeSend(err)) {
        deps.log.warn(
          { err: (err as Error).message },
          'discord webhook post unconfirmed (timed out or broke after sending); not retried',
        );
        return { outcome: 'unconfirmed', rateLimited };
      }
      attempt++;
      if (attempt >= MAX_SEND_ATTEMPTS) {
        deps.log.error(
          { err: (err as Error).message },
          'discord webhook post failed (network, giving up)',
        );
        return { outcome: 'failed', rateLimited };
      }
      if (!(await waitWithinBudget(backoffMs(attempt)))) return { outcome: 'failed', rateLimited };
      continue;
    }

    if (res.status === 429) {
      rateLimited = true;
      rateLimitRetries++;
      if (rateLimitRetries > MAX_RATE_LIMIT_RETRIES) {
        deps.log.error('discord webhook post gave up after repeated 429 rate limiting');
        return { outcome: 'failed', rateLimited };
      }
      const waitMs = await readRetryAfterMs(res);
      if (waitMs > MAX_RETRY_AFTER_MS) {
        deps.log.error({ waitMs }, 'discord webhook rate limit wait exceeds the cap; giving up');
        return { outcome: 'failed', rateLimited };
      }
      if (!(await waitWithinBudget(waitMs))) return { outcome: 'failed', rateLimited };
      continue;
    }

    if (res.ok) return { outcome: 'sent', rateLimited };

    if (res.status >= 400 && res.status < 500) {
      deps.log.error(
        { status: res.status },
        'discord webhook post rejected (permanent, not retried)',
      );
      return { outcome: 'failed', rateLimited };
    }

    attempt++;
    if (attempt >= MAX_SEND_ATTEMPTS) {
      deps.log.error({ status: res.status }, 'discord webhook post failed (status, giving up)');
      return { outcome: 'failed', rateLimited };
    }
    if (!(await waitWithinBudget(backoffMs(attempt)))) return { outcome: 'failed', rateLimited };
  }
}

async function resolveServerName(
  deps: SenderDeps,
  serverId: string | null,
): Promise<string | null> {
  if (!serverId) return null;
  const rows = await deps.db
    .select({ displayName: servers.displayName })
    .from(servers)
    .where(eq(servers.id, serverId))
    .limit(1);
  return rows[0]?.displayName ?? null;
}

async function resolveTemplate(
  deps: SenderDeps,
  discordType: string,
): Promise<DiscordEmbedTemplate | null> {
  const rows = await deps.db
    .select()
    .from(discordMessageTemplates)
    .where(eq(discordMessageTemplates.eventType, discordType))
    .limit(1);
  const row = rows[0];
  if (row && isDiscordEmbedTemplate(row.template)) return row.template;
  const fallback = defaultDiscordTemplate(discordType);
  return fallback?.template ?? null;
}

/**
 * Delivers one event-bus envelope to every enabled Discord webhook
 * subscribed to its mapped event type. A webhook whose `server_id` is set
 * only fires for that exact server; a `server_id IS NULL` webhook fires for
 * every server (and for server-less envelopes). Each webhook is delivered
 * independently — one webhook's failure (after retries) never blocks
 * delivery to another. Returns per-webhook counters; never throws for a
 * per-webhook delivery failure (only a DB error propagates, so the caller's
 * dedup/ack bookkeeping can tell "no webhooks matched" apart from "the DB
 * lookup itself failed").
 *
 * With a `ledger`, webhooks it already marks delivered are skipped (counted
 * in none of the counters) and every successful or unconfirmed POST is
 * recorded, so a retry after a partial failure re-posts only to the webhooks
 * that failed. An unconfirmed POST only counts in `unconfirmed`, so it does
 * not make the consumer retry the entry.
 */
export async function deliverEnvelope(
  deps: SenderDeps,
  envelope: EventEnvelope,
  ledger?: WebhookDeliveryLedger,
): Promise<DeliveryResult> {
  const result: DeliveryResult = { sent: 0, failed: 0, unconfirmed: 0, rateLimited: 0 };
  const discordType = mapEventToDiscordType(envelope.type);
  if (!discordType) return result;

  // Filtered entirely in JS rather than in the WHERE clause: discord_webhooks
  // is a small operator-configured table (dozens of rows at most), and doing
  // the eventType/enabled/server_id match here keeps the query trivial to
  // unit-test without a real database.
  const rows = await deps.db.select().from(discordWebhooks);
  const candidates = rows.filter(
    (row) =>
      row.eventType === discordType &&
      row.enabled &&
      (row.serverId === null || row.serverId === envelope.server_id),
  );
  if (candidates.length === 0) return result;

  const [serverName, template] = await Promise.all([
    resolveServerName(deps, envelope.server_id),
    resolveTemplate(deps, discordType),
  ]);
  if (!template) {
    deps.log.error({ discordType }, 'no template (stored or default) for discord event type');
    result.failed = candidates.length;
    return result;
  }

  const missing: string[] = [];
  const context = buildTemplateContext({ envelope, serverName, panelBaseUrl: deps.panelBaseUrl });
  const embed = renderDiscordTemplate(template, context, {
    onMissingPlaceholder: (placeholder) => {
      if (!missing.includes(placeholder)) missing.push(placeholder);
    },
  });
  if (missing.length > 0) {
    deps.log.warn({ discordType, missing }, 'discord template referenced unfilled placeholders');
  }

  for (const row of candidates) {
    try {
      if (await ledger?.isDelivered(row.id)) continue;
      const url = decryptString(
        deps.encryptionKey,
        deserialize(Buffer.from(row.webhookUrlEncrypted)),
      );
      const post = await postWebhook(deps, url, buildPayload(embed, row.mentionEveryone));
      if (post.rateLimited) result.rateLimited++;
      if (post.outcome === 'failed') {
        result.failed++;
        continue;
      }
      if (post.outcome === 'sent') result.sent++;
      else result.unconfirmed++;
      await ledger?.markDelivered(row.id);
    } catch (err) {
      result.failed++;
      deps.log.error(
        { webhookId: row.id, err: (err as Error).message },
        'discord webhook delivery threw',
      );
    }
  }

  return result;
}
