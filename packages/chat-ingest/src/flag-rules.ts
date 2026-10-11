import { chatFlagRules, type DatabaseClient } from '@squad/db';
import {
  type ChatFlagRuleInput,
  type CompiledChatFlagRule,
  compileChatFlagRules,
  detectChatFlag,
  isChatFlagPatternType,
} from '@squad/shared-config';
import { asc, eq } from 'drizzle-orm';

const DEFAULT_TTL_MS = 5_000;

/**
 * Matches chat lines against the enabled `chat_flag_rules` (CHATLOG-5).
 *
 * The compiled rule set is cached for `ttlMs` and reloaded lazily on the next
 * `detect()`. Concurrent callers that find the cache stale share one in-flight
 * reload, so a chat burst right after expiry issues a single SELECT. A failed
 * reload rejects every waiter and is not cached: the next call retries.
 */
export class ChatFlagDetector {
  private compiled: CompiledChatFlagRule[] = [];
  private loadedAt = 0;
  private loading: Promise<void> | null = null;

  /**
   * @param db - Database the enabled rules are loaded from.
   * @param ttlMs - How long a loaded rule set is reused before reloading.
   * @param onInvalidRule - Called with the rule id and the reason for each row
   *   skipped because its `pattern_type` is not a known value.
   */
  constructor(
    private readonly db: DatabaseClient,
    private readonly ttlMs: number = DEFAULT_TTL_MS,
    private readonly onInvalidRule?: (ruleId: string, reason: string) => void,
  ) {}

  private ensureLoaded(): Promise<void> {
    if (this.loadedAt !== 0 && Date.now() - this.loadedAt < this.ttlMs) return Promise.resolve();
    if (!this.loading) {
      this.loading = this.reload().finally(() => {
        this.loading = null;
      });
    }
    return this.loading;
  }

  private async reload(): Promise<void> {
    const rows = await this.db
      .select({
        id: chatFlagRules.id,
        pattern: chatFlagRules.pattern,
        patternType: chatFlagRules.patternType,
      })
      .from(chatFlagRules)
      .where(eq(chatFlagRules.enabled, true))
      .orderBy(asc(chatFlagRules.createdAt), asc(chatFlagRules.id));
    // The column is CHECK-constrained, so an unknown value means a row written
    // around the API. Guessing 'word' would flag chat by a pattern the author
    // meant as something else; the rule is skipped and reported instead.
    const rules: ChatFlagRuleInput[] = [];
    for (const row of rows) {
      if (!isChatFlagPatternType(row.patternType)) {
        this.onInvalidRule?.(row.id, `unknown pattern_type "${row.patternType}"`);
        continue;
      }
      rules.push({ id: row.id, pattern: row.pattern, patternType: row.patternType });
    }
    this.compiled = compileChatFlagRules(rules);
    this.loadedAt = Date.now();
  }

  /**
   * @returns The id of the first enabled rule matching `message`, or null.
   * @throws When the rule set cannot be (re)loaded from the database.
   */
  async detect(message: string): Promise<string | null> {
    await this.ensureLoaded();
    return detectChatFlag(message, this.compiled);
  }
}
