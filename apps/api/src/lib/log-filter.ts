import {
  LOG_LEVELS,
  LOG_SOURCES,
  type LogEntry,
  type LogLevel,
  sourceCode,
} from '@squad/shared-config';
import { z } from 'zod';

// Derived from the shared source table so a new source (config-sync -> C, #781)
// can never be silently dropped from `src=` filtering again.
const SOURCE_CODES: ReadonlySet<string> = new Set(LOG_SOURCES.map(sourceCode));
const LEVEL_RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
/** Longest `src` filter: every source code once, comma-separated. */
const SRC_FILTER_MAX = SOURCE_CODES.size * 2 - 1;

/**
 * Query parameters shared by `GET /api/v1/logs` and `GET /api/v1/logs/export`:
 * `src` (comma-separated source codes), `lvl` (minimum level), `srv` (server
 * id) and `q` (case-insensitive substring of the message).
 */
export const logFilterQuery = {
  src: z.string().max(SRC_FILTER_MAX).optional(),
  lvl: z.enum(LOG_LEVELS).optional(),
  srv: z.guid().optional(),
  q: z.string().max(120).optional(),
};

/** Parsed {@link logFilterQuery}. */
export interface LogFilter {
  src?: string;
  lvl?: LogLevel;
  srv?: string;
  q?: string;
}

/**
 * Builds the predicate a decoded `panel:logs` entry must satisfy to match
 * `filter`. Unknown source codes in `src` are ignored; an empty filter
 * matches every entry.
 */
export function buildLogFilter(filter: LogFilter): (entry: LogEntry) => boolean {
  const codes = filter.src
    ? new Set(filter.src.split(',').filter((code) => SOURCE_CODES.has(code)))
    : null;
  const minRank = filter.lvl ? LEVEL_RANK[filter.lvl] : 0;
  const needle = filter.q?.toLowerCase();
  return (entry) => {
    if (codes && !codes.has(sourceCode(entry.source))) return false;
    if (LEVEL_RANK[entry.level] < minRank) return false;
    if (filter.srv && entry.serverId !== filter.srv) return false;
    if (needle && !entry.msg.toLowerCase().includes(needle)) return false;
    return true;
  };
}
