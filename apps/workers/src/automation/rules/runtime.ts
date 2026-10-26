import { createHash } from 'node:crypto';
import type {
  AutomationMatch,
  AutomationRuleInput,
  AutomationRunDraft,
  AutomationTriggerInput,
  EventEnvelope,
} from '@squad/shared-types';
import { evaluate } from '@squad/shared-types';
import type Redis from 'ioredis';
import type { Logger } from 'pino';

/**
 * Runtime glue that turns the AUTO-1 (#72) event streams into rule firings.
 *
 * `processAutomationEnvelope` is called once per envelope the automation
 * worker's dispatch loop reads. It maps the envelope to an
 * {@link AutomationTriggerInput}, evaluates the enabled rules with the pure
 * engine, and executes each match through `runMatch` (never a dry-run).
 * `time_of_day` rules are rate-limited by a per-rule cooldown and
 * `player_count` rules are edge-triggered per server (they fire on the
 * false→true transition, not on every roster poll). The
 * `chat_keyword` condition is NOT handled here — chat is not on the event
 * stream, so it is evaluated inline in `worker-log-ingest`.
 */

const DEFAULT_TIME_OF_DAY_COOLDOWN_SECONDS = 3_600;

/**
 * Lifetime of a `player_count` rule's "condition already true" latch. Every
 * roster poll (~2 s) that still matches refreshes it, so it only lapses when
 * polls stop (server down, worker-rcon stalled) — the next matching poll after
 * that fires again.
 */
const PLAYER_COUNT_LATCH_TTL_SECONDS = 600;

/**
 * How long a rule stays silent after a firing failed for a reason a later attempt can fix
 * (worker-rcon not connected, a command dropped as stale, Redis down). Bounded, so a rule whose
 * RCON is down retries about once a minute instead of on every event or roster poll.
 */
const RETRY_BACKOFF_SECONDS = 60;

/**
 * Claim values. A claim (the `time_of_day` cooldown, the `player_count` latch) is `1` while its
 * rule's last firing succeeded or is running. A failed firing rewrites it to `<state>:<fingerprint>`
 * ({@link ruleFingerprint}): `rejected` keeps the claim's lifetime (the failure will repeat),
 * `retry` is the short backoff of a failure a later attempt can fix. A rule edit changes the
 * fingerprint, so {@link CLAIM_SCRIPT} treats a failure marker of an older version as unclaimed:
 * an operator who fixes a rejected rule gets the next firing, not a wait for the claim to expire.
 */
const CLAIM_REJECTED = 'rejected';
const CLAIM_RETRY = 'retry';

/**
 * Atomically claims a rule's key. `KEYS[1]` is the claim, `ARGV[1]` its lifetime in seconds,
 * `ARGV[2]` the rule's current fingerprint, `ARGV[3]` is `1` for a `player_count` latch, which
 * matching polls keep alive (a `retry` backoff excepted, it must run out). Returns `1` when the
 * caller may fire: the key was absent, or holds a failure marker of an older rule version. A bare
 * `retry`, which the previous release wrote without a fingerprint, is a `retry` back-off of an
 * unknown version: it holds and runs out like any other, instead of being refreshed as a latch.
 */
const CLAIM_SCRIPT = `
local value = redis.call('GET', KEYS[1])
if not value then
  redis.call('SET', KEYS[1], '1', 'EX', ARGV[1])
  return 1
end
local state, fingerprint = string.match(value, '^(%a+):(.+)$')
if value == '${CLAIM_RETRY}' then
  state = '${CLAIM_RETRY}'
end
if fingerprint and fingerprint ~= ARGV[2] then
  redis.call('SET', KEYS[1], '1', 'EX', ARGV[1])
  return 1
end
if ARGV[3] == '1' and state ~= '${CLAIM_RETRY}' then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return 0
`;

export interface AutomationRuntimeDeps {
  loadRules: () => Promise<AutomationRuleInput[]>;
  resolvePlayerFlags: (ref: {
    steamId64: string | null;
    eosId: string | null;
  }) => Promise<string[]>;
  /**
   * Executes one match. `eventId` is the envelope that triggered it, from
   * which the worker derives the firing's RCON request id
   * (`automationRconRequestId`), so a redelivered envelope cannot run the
   * same action twice.
   */
  runMatch: (
    match: AutomationMatch,
    opts: { dryRun: boolean },
    eventId: string,
  ) => Promise<AutomationRunDraft>;
  redis: Pick<Redis, 'set' | 'del' | 'eval'>;
  now?: () => Date;
  timeOfDayCooldownSeconds?: number;
  /** Overrides {@link RETRY_BACKOFF_SECONDS} (tests). */
  retryBackoffSeconds?: number;
  log?: Pick<Logger, 'error'>;
  /**
   * Called for a rule whose condition matched but whose action no longer validates, so the
   * engine skipped it. The worker wires it to a rate-limited warning.
   */
  onInvalidAction?: (rule: AutomationRuleInput) => void;
}

function readPlayerCount(payload: unknown): number | null {
  if (!payload || typeof payload !== 'object') return null;
  const { player_count: playerCount, players } = payload as {
    player_count?: unknown;
    players?: unknown;
  };
  if (typeof playerCount === 'number') return playerCount;
  // Events written before worker-rcon sent `player_count` carry the full roster.
  return Array.isArray(players) ? players.length : null;
}

function readConnectedPlayer(
  payload: unknown,
): { steamId64: string | null; eosId: string | null; name: string | null } | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as { steam_id64?: unknown; eos_id?: unknown; name?: unknown };
  return {
    steamId64: typeof p.steam_id64 === 'string' ? p.steam_id64 : null,
    eosId: typeof p.eos_id === 'string' ? p.eos_id : null,
    name: typeof p.name === 'string' ? p.name : null,
  };
}

/**
 * Builds the trigger input for an envelope. Returns `null` for event kinds the
 * automation engine never keys off (there is nothing to evaluate). `now` is
 * always set so `time_of_day` rules evaluate on any kept event.
 */
async function buildTriggerInput(
  deps: AutomationRuntimeDeps,
  envelope: EventEnvelope,
  now: Date,
  rules: readonly AutomationRuleInput[],
): Promise<AutomationTriggerInput | null> {
  const base: AutomationTriggerInput = { serverId: envelope.server_id, now };
  if (envelope.type === 'rcon.players_polled') {
    return { ...base, playerCount: readPlayerCount(envelope.payload) };
  }
  if (envelope.type === 'player.connected') {
    const ref = readConnectedPlayer(envelope.payload);
    if (!ref) return base;
    // The players lookup is only worth a query when some rule can match on flags.
    const flags = rules.some((rule) => rule.conditionType === 'player_flag')
      ? await deps.resolvePlayerFlags({ steamId64: ref.steamId64, eosId: ref.eosId })
      : [];
    return {
      ...base,
      playerFlags: flags,
      player: { playerId: envelope.actor?.id ?? null, ...ref },
    };
  }
  // Any other kind still lets time_of_day rules evaluate off `now`.
  return base;
}

/**
 * Redis key of the `time_of_day` cooldown for one rule on one server. The
 * server is part of the key so a global rule (`serverId = null`) fires once
 * per window on *each* server it matches, instead of only on whichever
 * server's event happened to arrive first (#842). A serverless firing (an
 * `events:global` envelope, only ever reached by `notify_admin`) gets its own
 * `global` slot.
 */
function timeOfDayCooldownKey(match: AutomationMatch): string {
  return `automation:tod:${match.ruleId}:${match.serverId ?? 'global'}`;
}

/**
 * Claims the cooldown for `match` so a `time_of_day` rule fires at most once
 * per cooldown window instead of on every event that arrives inside the
 * window. Returns `true` when the firing is allowed to proceed.
 */
async function claimTimeOfDayCooldown(
  deps: AutomationRuntimeDeps,
  match: AutomationMatch,
  fingerprint: string,
): Promise<boolean> {
  const seconds = deps.timeOfDayCooldownSeconds ?? DEFAULT_TIME_OF_DAY_COOLDOWN_SECONDS;
  const claimed = await deps.redis.eval(
    CLAIM_SCRIPT,
    1,
    timeOfDayCooldownKey(match),
    seconds,
    fingerprint,
    '0',
  );
  return claimed === 1;
}

function playerCountLatchKey(ruleId: string, serverId: string | null): string {
  return `automation:pc:${ruleId}:${serverId ?? 'global'}`;
}

/**
 * Edge-triggers a `player_count` rule: `rcon.players_polled` arrives on every
 * roster poll, so a level-triggered rule would fire every ~2 s while the
 * condition holds. The first matching poll sets a per-(rule, server) latch and
 * fires; later matching polls only refresh the latch. Returns `true` when this
 * poll is the false→true transition and the firing may proceed.
 */
async function claimPlayerCountEdge(
  deps: AutomationRuntimeDeps,
  match: AutomationMatch,
  fingerprint: string,
): Promise<boolean> {
  const claimed = await deps.redis.eval(
    CLAIM_SCRIPT,
    1,
    playerCountLatchKey(match.ruleId, match.serverId),
    PLAYER_COUNT_LATCH_TTL_SECONDS,
    fingerprint,
    '1',
  );
  return claimed === 1;
}

/**
 * Re-arms every in-scope `player_count` rule whose condition is false on this
 * roster poll, so it fires again on the next false→true transition. Only a
 * poll carrying a real count may re-arm: other envelopes have no count and
 * say nothing about the condition.
 */
async function rearmPlayerCountRules(
  deps: AutomationRuntimeDeps,
  input: AutomationTriggerInput,
  rules: readonly AutomationRuleInput[],
  matches: readonly AutomationMatch[],
): Promise<void> {
  if (typeof input.playerCount !== 'number') return;
  const matchedRuleIds = new Set(matches.map((match) => match.ruleId));
  const keys = rules
    .filter(
      (rule) =>
        rule.enabled &&
        rule.conditionType === 'player_count' &&
        (rule.serverId === null || rule.serverId === input.serverId) &&
        !matchedRuleIds.has(rule.id),
    )
    .map((rule) => playerCountLatchKey(rule.id, input.serverId));
  if (keys.length > 0) await deps.redis.del(...keys);
}

/**
 * Every action except `notify_admin` is an RCON command and needs a target
 * server; `runMatch` records such a firing as `skipped` with `no_server`.
 */
function needsServer(match: AutomationMatch): boolean {
  return match.actionType !== 'notify_admin';
}

/**
 * Version of a rule's behaviour for the failure markers of its claims: changes whenever the rule
 * is edited (its condition, its action, or `updated_at`, which every PATCH, enable and disable
 * bumps). A recreated rule has a new id and so new claim keys.
 */
function ruleFingerprint(rule: AutomationRuleInput): string {
  const version = [
    rule.conditionType,
    rule.condition,
    rule.actionType,
    rule.action,
    rule.updatedAt?.getTime() ?? null,
  ];
  return createHash('sha256').update(JSON.stringify(version)).digest('hex').slice(0, 16);
}

/**
 * What a `failed` run does to its claim (the `time_of_day` cooldown, the `player_count` latch);
 * the claim is rewritten with a failure marker that a rule edit invalidates (see
 * {@link CLAIM_SCRIPT}):
 * - a failure that will repeat (`retryable: false`: the game rejected the command, or the
 *   request is invalid) keeps the claim's lifetime, so the rule fires once per window instead of
 *   recording the same failed run on every event or roster poll;
 * - any other failure (worker-rcon not connected, a stale command, Redis down) shortens the
 *   claim to {@link RETRY_BACKOFF_SECONDS}, so the rule retries soon but not on every event.
 */
async function backOffAfterFailure(
  deps: AutomationRuntimeDeps,
  match: AutomationMatch,
  draft: AutomationRunDraft,
  fingerprint: string,
): Promise<void> {
  if (match.conditionType !== 'time_of_day' && match.conditionType !== 'player_count') return;
  const key =
    match.conditionType === 'time_of_day'
      ? timeOfDayCooldownKey(match)
      : playerCountLatchKey(match.ruleId, match.serverId);
  if (draft.actionResult?.retryable === false) {
    // XX: a claim that expired meanwhile must not come back without a lifetime.
    await deps.redis.set(key, `${CLAIM_REJECTED}:${fingerprint}`, 'KEEPTTL', 'XX');
    return;
  }
  const backoff = deps.retryBackoffSeconds ?? RETRY_BACKOFF_SECONDS;
  const cooldown = deps.timeOfDayCooldownSeconds ?? DEFAULT_TIME_OF_DAY_COOLDOWN_SECONDS;
  const seconds = match.conditionType === 'time_of_day' ? Math.min(backoff, cooldown) : backoff;
  // XX: a latch deleted meanwhile (the condition went false) must not come back as a back-off.
  await deps.redis.set(key, `${CLAIM_RETRY}:${fingerprint}`, 'EX', seconds, 'XX');
}

/**
 * Fires one match. A `time_of_day` match first claims its per-server
 * cooldown and a `player_count` match its edge latch. When the firing then
 * records `failed`, {@link backOffAfterFailure} decides how long the claim
 * lasts; if that back-off itself fails (Redis down) the claim stays as it is,
 * because the run is already recorded and deleting the claim would let the rule
 * fire again on the next event. When `runMatch` itself throws (nothing was
 * recorded), the claim is released so the next event retries. A failure here is
 * logged and swallowed: the other matches of the same envelope still fire.
 */
async function fireMatch(
  deps: AutomationRuntimeDeps,
  match: AutomationMatch,
  eventId: string,
  fingerprint: string,
): Promise<AutomationRunDraft | null> {
  const gated = match.conditionType === 'time_of_day';
  if (gated) {
    // A serverless envelope can never execute an RCON action; spending the
    // shared window on it would block the rule everywhere for an hour.
    if (match.serverId === null && needsServer(match)) return null;
    if (!(await claimTimeOfDayCooldown(deps, match, fingerprint))) return null;
  }
  const edgeTriggered = match.conditionType === 'player_count';
  if (edgeTriggered && !(await claimPlayerCountEdge(deps, match, fingerprint))) return null;
  let draft: AutomationRunDraft;
  try {
    draft = await deps.runMatch(match, { dryRun: false }, eventId);
  } catch (err) {
    deps.log?.error(
      { err: (err as Error).message, eventId, ruleId: match.ruleId },
      'automation rule firing failed',
    );
    if (gated) await deps.redis.del(timeOfDayCooldownKey(match)).catch(() => undefined);
    if (edgeTriggered) {
      await deps.redis
        .del(playerCountLatchKey(match.ruleId, match.serverId))
        .catch(() => undefined);
    }
    return null;
  }
  if (draft.status === 'failed') {
    await backOffAfterFailure(deps, match, draft, fingerprint).catch((err: Error) =>
      deps.log?.error(
        { err: err.message, eventId, ruleId: match.ruleId },
        'automation rule back-off after a failed run did not apply',
      ),
    );
  }
  return draft;
}

/**
 * Evaluates the enabled rules against one envelope and fires every match.
 * Returns the drafts recorded (for tests / metrics).
 *
 * Rejects when the trigger input or the rule set cannot be built (e.g. the
 * database is unreachable): nothing has fired yet, so the dispatch loop leaves
 * the stream entry pending and it is retried (#841). Once matches are known,
 * each firing is isolated by {@link fireMatch} and never rejects this call —
 * a retry would re-fire the matches that already succeeded.
 */
export async function processAutomationEnvelope(
  deps: AutomationRuntimeDeps,
  envelope: EventEnvelope,
): Promise<AutomationRunDraft[]> {
  const now = deps.now?.() ?? new Date();
  const drafts: AutomationRunDraft[] = [];
  const rules = await deps.loadRules();
  const input = await buildTriggerInput(deps, envelope, now, rules);
  if (!input) return drafts;
  const matches = evaluate(input, rules, { onInvalidAction: deps.onInvalidAction });
  await rearmPlayerCountRules(deps, input, rules, matches);
  const rulesById = new Map(rules.map((rule) => [rule.id, rule]));
  for (const match of matches) {
    const rule = rulesById.get(match.ruleId);
    if (!rule) continue;
    const draft = await fireMatch(deps, match, envelope.event_id, ruleFingerprint(rule));
    if (draft) drafts.push(draft);
  }
  return drafts;
}
