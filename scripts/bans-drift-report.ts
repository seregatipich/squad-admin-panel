#!/usr/bin/env tsx
/**
 * bans-drift-report.ts
 *
 * Read-only dry run: lists the ledger bans (`moderation_actions`, `action_type = 'ban'`) that
 * disagree with a server's `Bans.cfg`.
 *
 * - `reverted_but_line_present`: marked reverted, but the file still holds an unexpired line of
 *   the player ("unbanned on paper", the defect of #197).
 * - `active_but_line_missing`: still active and in force, but the file has no line of the player.
 *   A ban held by the panel's remote list is exempt only while the server is seen pulling the list
 *   (a bound ban-list token fetched within `BAN_LIST_PULL_WINDOW_MS`).
 *
 * The script writes nothing: the database is read in a READ ONLY transaction, and `Bans.cfg` is
 * read from COPIES the operator placed in `BANS_CFG_DIR` as `<server-id>.cfg`. It never contacts
 * a game host, the bridge or RCON. Servers without a copy are listed and skipped. The ids in the
 * output identify real players: keep the output out of issues and chat.
 *
 * Usage: DATABASE_URL=postgres://... BANS_CFG_DIR=/path/to/copies pnpm bans:drift-report
 * Exit codes: 0 report printed (findings or not), 2 missing/invalid configuration.
 * Procedure and interpretation: docs/operations/bans-drift-report.md.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import postgres from 'postgres';
import { findBanDrift, type LedgerBan } from '../apps/api/src/lib/bans-drift-report.js';
import { BAN_LIST_PULL_WINDOW_MS } from '../packages/db/src/remote-lists.js';

interface BanRow {
  id: string;
  player_id: string;
  server_id: string;
  server_name: string;
  runtime: string;
  created_at: Date;
  reverted_at: Date | null;
  context: Record<string, unknown> | null;
  steam_id64: string | null;
  eos_id: string | null;
}

/** Reads `<dir>/<serverId>.cfg`; null when the operator supplied no copy for that server. */
async function readCopy(dir: string, serverId: string): Promise<string | null> {
  try {
    return await readFile(path.join(dir, `${serverId}.cfg`), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function main() {
  const url = process.env.DATABASE_URL;
  const dir = process.env.BANS_CFG_DIR;
  if (!url || !dir) {
    console.error(
      'DATABASE_URL and BANS_CFG_DIR (a directory of <server-id>.cfg copies) are required',
    );
    process.exit(2);
  }

  const sql = postgres(url, { max: 1, prepare: false });
  try {
    // One snapshot for the ledger and for the pull evidence of `loadRemoteListPullState`: the
    // newest fetch of an active, server-bound ban-list token.
    const { rows, fetches } = await sql.begin('read only', async (tx) => ({
      rows: await tx<BanRow[]>`
        SELECT ma.id, ma.player_id, ma.server_id, s.display_name AS server_name, s.runtime,
               ma.created_at, ma.reverted_at, ma.context,
               p.steam_id64::text AS steam_id64, p.eos_id
        FROM moderation_actions ma
        JOIN players p ON p.id = ma.player_id
        JOIN servers s ON s.id = ma.server_id
        WHERE ma.action_type = 'ban'
        ORDER BY ma.server_id, ma.created_at, ma.id`,
      fetches: await tx<{ server_id: string; last_fetched_at: Date | null }[]>`
        SELECT server_id, max(last_fetched_at) AS last_fetched_at
        FROM remote_list_tokens
        WHERE kind = 'bans' AND revoked_at IS NULL AND server_id IS NOT NULL
        GROUP BY server_id`,
    }));
    const lastBanListFetch = new Map(fetches.map((row) => [row.server_id, row.last_fetched_at]));

    const byServer = new Map<string, BanRow[]>();
    for (const row of rows)
      byServer.set(row.server_id, [...(byServer.get(row.server_id) ?? []), row]);

    const now = new Date();
    let findingCount = 0;
    for (const [serverId, serverRows] of byServer) {
      const first = serverRows[0] as BanRow;
      const label = `${first.server_name} (${serverId}, ${first.runtime})`;
      const content = await readCopy(dir, serverId);
      if (content === null) {
        console.log(
          `SKIPPED ${label}: ${serverRows.length} ban rows, no ${serverId}.cfg in BANS_CFG_DIR`,
        );
        continue;
      }
      const bans: LedgerBan[] = serverRows.map((row) => ({
        id: row.id,
        playerId: row.player_id,
        createdAt: row.created_at,
        revertedAt: row.reverted_at,
        context: row.context ?? {},
        steamId64: row.steam_id64,
        eosId: row.eos_id,
      }));
      const lastFetch = lastBanListFetch.get(serverId) ?? null;
      const pullsBanList =
        lastFetch !== null && now.getTime() - lastFetch.getTime() <= BAN_LIST_PULL_WINDOW_MS;
      const findings = findBanDrift(bans, content, now, pullsBanList);
      console.log(
        `${label}: ${serverRows.length} ban rows, ${findings.length} disagree with the file`,
      );
      for (const finding of findings) {
        console.log(`  ${finding.kind} ban=${finding.banId} player=${finding.playerId}`);
        for (const line of finding.lines) console.log(`    ${line}`);
      }
      findingCount += findings.length;
    }
    console.log(`total findings: ${findingCount} (read-only; nothing was changed)`);
  } finally {
    await sql.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
