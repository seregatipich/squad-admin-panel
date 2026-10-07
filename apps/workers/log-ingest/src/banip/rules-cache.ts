import { bannedIpRules, type DatabaseClient } from '@squad/db';
import {
  ipMatchesPattern,
  type ParsedIpPattern,
  parseIpPattern,
} from '@squad/shared-config/banned-ips';
import { asc, eq } from 'drizzle-orm';

const DEFAULT_TTL_MS = 30_000;

/** One active `banned_ip_rules` row compiled for in-process matching. */
export interface CompiledIpRule {
  id: string;
  pattern: string;
  reason: string | null;
  parsed: ParsedIpPattern;
}

/**
 * In-memory, TTL-refreshed cache of active `banned_ip_rules`, mirroring
 * {@link BannedNameRuleCache}: reloading is lazy (on the next `match` call
 * after the TTL elapses), so an idle worker never polls the database.
 * Rules that no longer parse are skipped rather than crashing ingestion.
 */
export class BannedIpRuleCache {
  private compiled: CompiledIpRule[] = [];
  private loadedAt = 0;
  private loading: Promise<void> | null = null;

  constructor(
    private readonly db: DatabaseClient,
    private readonly ttlMs: number = DEFAULT_TTL_MS,
    private readonly onInvalidPattern?: (ruleId: string) => void,
  ) {}

  /** Forces the next `match` call to reload from the database. */
  invalidate(): void {
    this.loadedAt = 0;
  }

  /**
   * Concurrent callers share one in-flight load. A failed reload keeps the
   * previously compiled rules and is retried after the TTL; only a failure
   * before any successful load propagates.
   */
  private async ensureLoaded(): Promise<void> {
    if (this.loadedAt !== 0 && Date.now() - this.loadedAt < this.ttlMs) return;
    this.loading ??= this.reload().finally(() => {
      this.loading = null;
    });
    await this.loading;
  }

  private async reload(): Promise<void> {
    try {
      await this.loadRules();
    } catch (err) {
      if (this.loadedAt === 0) throw err;
      this.loadedAt = Date.now();
    }
  }

  private async loadRules(): Promise<void> {
    const rows = await this.db
      .select({
        id: bannedIpRules.id,
        pattern: bannedIpRules.pattern,
        reason: bannedIpRules.reason,
      })
      .from(bannedIpRules)
      .where(eq(bannedIpRules.isActive, true))
      .orderBy(asc(bannedIpRules.createdAt), asc(bannedIpRules.id));
    const compiled: CompiledIpRule[] = [];
    for (const row of rows) {
      const parsed = parseIpPattern(row.pattern);
      if (!parsed) {
        this.onInvalidPattern?.(row.id);
        continue;
      }
      compiled.push({ id: row.id, pattern: row.pattern, reason: row.reason, parsed });
    }
    this.compiled = compiled;
    this.loadedAt = Date.now();
  }

  /** First matching rule, in `created_at, id` order, or null. */
  async match(ip: string): Promise<CompiledIpRule | null> {
    await this.ensureLoaded();
    for (const rule of this.compiled) {
      if (ipMatchesPattern(ip, rule.parsed)) return rule;
    }
    return null;
  }
}
