import type { DatabaseClient } from '@squad/db';
import type { EventEnvelope } from '@squad/shared-types';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import { handleAltBanConnect } from './alt-ban/store.js';
import { handleBanObserved } from './ban-observation/store.js';
import type { BannedIpRuleCache } from './banip/rules-cache.js';
import { handleBannedIpConnect } from './banip/store.js';
import type { BannedNameRuleCache } from './banname/rules-cache.js';
import { handleBannedNameEvent } from './banname/store.js';
import type { ExternalBanCache } from './external-ban/cache.js';
import { handleExternalBanConnect } from './external-ban/store.js';
import { handleLedgerBanConnect } from './ledger-ban/store.js';
import { handleVipExpiryWarnConnect } from './vip-expiry/warn.js';

export interface EnforcementDeps {
  db: DatabaseClient;
  redis: Redis;
  log: Pick<Logger, 'error'>;
  bannedNameCache: BannedNameRuleCache;
  bannedIpCache: BannedIpRuleCache;
  externalBanCache: ExternalBanCache;
  /**
   * Registers each handler's promise (the worker's `WorkTracker.track`) so shutdown can wait for
   * work that kicks players and writes ledger rows before it closes the connections.
   */
  track?: <T>(work: Promise<T>) => Promise<T>;
}

/**
 * Runs the moderation handlers that react to a log event: alt-ban evasion,
 * banned name, banned IP, external ban, a panel ban held only by the published
 * ban list and the VIP expiry warning for a `player.connected`, and the ledger
 * link of a `ban.observed`.
 *
 * The handlers act on the live server (kicks, warnings) and write ledger rows,
 * so they run only for an event seen for the first time. A replayed log line
 * (the tail re-reads its last lines after a restart or reconnect) is skipped
 * entirely. The handlers run concurrently and their failures are logged, never
 * thrown.
 *
 * @param deps - database, Redis, logger and the rule caches
 * @param serverId - server the event came from
 * @param event - the parsed event
 * @param isNew - resolves `false` when the event was already stored (see `persistIsNewEvent`)
 */
export async function enforceOnNewEvent(
  deps: EnforcementDeps,
  serverId: string,
  event: EventEnvelope,
  isNew: Promise<boolean>,
): Promise<void> {
  if (!(await isNew)) return;
  const { db, redis, log, bannedNameCache, bannedIpCache, externalBanCache } = deps;
  const track = deps.track ?? (<T>(work: Promise<T>) => work);
  const failed = (what: string) => (err: Error) => log.error({ err: err.message }, what);

  if (event.type === 'ban.observed') {
    void track(
      handleBanObserved(db, { serverId, event }).catch(failed('ban observation handling failed')),
    );
    return;
  }
  if (event.type !== 'player.connected') return;

  void track(handleAltBanConnect(db, redis, event).catch(failed('alt-ban handling failed')));
  void track(
    handleBannedNameEvent(db, redis, { serverId, event }, bannedNameCache).catch(
      failed('banname handling failed'),
    ),
  );
  void track(
    handleBannedIpConnect(db, redis, { serverId, event }, bannedIpCache).catch(
      failed('banip handling failed'),
    ),
  );
  void track(
    handleExternalBanConnect(db, redis, externalBanCache, { serverId, event }).catch(
      failed('external-ban handling failed'),
    ),
  );
  void track(
    handleLedgerBanConnect(db, redis, { serverId, event }).catch(
      failed('ledger-ban handling failed'),
    ),
  );
  void track(
    handleVipExpiryWarnConnect(db, redis, { serverId, event }).catch(
      failed('vip-expiry warn handling failed'),
    ),
  );
}
