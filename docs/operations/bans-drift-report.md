# Bans drift report

A read-only dry run that compares the panel's ban ledger (`moderation_actions`, `action_type = 'ban'`) with a **copy** of a server's `Bans.cfg` and lists the rows that disagree. It is the measuring step of the repair described in issue #197; the repair itself (removing lines; the game drops the ban only at its next match start or server start, because `AdminReloadServerConfig` does not read `Bans.cfg`, [remote-lists.md](remote-lists.md)) is a separate step that needs the owner's approval and is not automated.

It writes nothing and touches no game host: the database is read in a `READ ONLY` transaction, `Bans.cfg` is read from files you placed in a directory, and neither the bridge nor RCON is contacted.

## What it reports

| Finding | Meaning |
|---|---|
| `reverted_but_line_present` | The ledger marks the ban reverted, but the file still holds a line of the player (matched on SteamID64, EOS id, or the id recorded as `context.target`; case-insensitive) that is permanent or not yet expired: "unbanned on paper". Reported once per player, and not when the player also has an active ban row on the server, because that row owns the line. |
| `active_but_line_missing` | The ban is active and in force (`isBanInForce`: `context.expires_at`, else `ban_length` plus the creation time) but the file has no line of the player. A ban recorded as held by the panel's remote list (`context.enforced_via = 'remote_list'`, [remote-lists.md](./remote-lists.md)) has no line by design and is not reported **while the server is seen pulling the ban list** (a bound `bans` token fetched within `BAN_LIST_PULL_WINDOW_MS`, 3 hours; the script reads the tokens in the same read-only transaction). Once the server stops pulling, nothing enforces the ban and it is reported like any other. The ban may be held by another tool, the line may have been removed by hand, or the ban never reached the file. Not necessarily a defect. |

An expired line, an expired ban and a correctly reverted ban are not findings. The line grammar is `parseBanLine` (`packages/shared-config/src/bans-cfg.ts`), so EOS lines, the `N/A` prefix and the bare `<id>:<unix>` form are understood.

## Procedure

1. Copy each server's `Bans.cfg` to a directory on the machine that runs the script, named `<server-id>.cfg` (the server id is the uuid of the `servers` row). Copy it by the usual means for that host (`scp`, the config page's download); the script never reads a game host itself. For a container server on the panel host the file is `PANEL_CONFIGS_ROOT/<server-id>/ServerConfig/Bans.cfg`.
2. Run it from a checkout with Node 26 and the dependencies installed, with `DATABASE_URL` pointing at the panel database (for the host-published port see "Applying migrations manually" in [migrations.md](./migrations.md)):

   ```bash
   DATABASE_URL=postgres://... BANS_CFG_DIR=/path/to/copies pnpm bans:drift-report
   ```

   The workspace packages the script imports must be built once (`pnpm turbo run build --filter=@squad/shared-config...`).

3. Read the output. Each server with ban rows prints a summary line; a server without a copy is listed as `SKIPPED` and not evaluated. Findings print the ban and player ids, and for `reverted_but_line_present` the file line verbatim. These identify real players: keep the output out of issues and chat. The run ends with `total findings: N (read-only; nothing was changed)`.

Exit code `0` means the report was printed (with or without findings); `2` means `DATABASE_URL` or `BANS_CFG_DIR` is missing.

## Acting on a finding

A `reverted_but_line_present` line is a ban the game still enforces until the file is edited and the game next reads it, which is at server start or at the next match start (`AdminReloadServerConfig` does not read `Bans.cfg`, [remote-lists.md](remote-lists.md)). Removing it is a change on a game host: follow the host change protocol (back up `Bans.cfg`, remove the line, check the player count before any restart or match restart on a production server, verify, record the rollback). On a panel-hosted server the unban in the web UI does exactly that with a recorded `config_versions` entry once the line is found; append an audit note to the existing `unban` row instead of rewriting history.

Implementation: `scripts/bans-drift-report.ts` (queries and output), `apps/api/src/lib/bans-drift-report.ts` (`findBanDrift`, the comparison). Tests: `apps/api/test/bans-drift-report.test.ts` and `scripts/bans-drift-report.test.ts`.
