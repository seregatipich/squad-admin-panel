import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Coverage by construction for the RCON command journal (#185): every path that can put a command
 * on an RCON socket is listed here, and each listed path reports to the journal. A new call site or
 * a new implementation of the protocol fails this test until it is added on purpose, with a
 * source, so a command cannot reach a game server without a journal row by accident.
 */
const REPO_ROOT = join(import.meta.dirname, '..', '..', '..', '..');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === '.next') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      out.push(...sourceFiles(path));
    } else if (/\.(ts|tsx|mjs|js)$/.test(name) && !/\.test\./.test(name)) {
      out.push(path);
    }
  }
  return out;
}

function rel(path: string): string {
  return relative(REPO_ROOT, path).split(sep).join('/');
}

describe('RCON command journal coverage', () => {
  it('lists every call of RconClient.exec outside tests', () => {
    // `.exec(` of a RconClient: the receivers are `client`, `this.client` and the client's own `this`.
    const call = /\b(?:this\.client|client|this)\.exec\(\s*(['`]?)/g;
    const found: string[] = [];
    for (const file of sourceFiles(join(REPO_ROOT, 'apps/workers/src/rcon'))) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(call)) {
        const line = text.slice(0, match.index).split('\n').length;
        found.push(`${rel(file)}:${text.split('\n')[line - 1]?.trim()}`);
      }
    }

    // The queue executor (journals through the client with the entry's meta), the pollers (tagged
    // `poll`, left out by design) and the keepalive (tagged `keepalive`).
    expect(found.sort()).toEqual(
      [
        "apps/workers/src/rcon/client.ts:this.exec('ShowServerInfo', { source: KEEPALIVE_SOURCE }).catch((err) =>",
        'apps/workers/src/rcon/supervisor/admin-command-queue.ts:return await client.exec(command, meta);',
        "apps/workers/src/rcon/supervisor/server-poller.ts:const rawPlayers = await client.exec('ListPlayers', POLL_META);",
        "apps/workers/src/rcon/supervisor/server-poller.ts:const rawSquads = await client.exec('ListSquads', POLL_META);",
        "apps/workers/src/rcon/supervisor/server-poller.ts:const rawInfo = await client.exec('ShowServerInfo', POLL_META).catch(() => '');",
        "apps/workers/src/rcon/supervisor/server-poller.ts:const rawNextMap = await client.exec('ShowNextMap', POLL_META).catch(() => '');",
        "apps/workers/src/rcon/supervisor/server-poller.ts:const rawPlayers = await this.client.exec('ListPlayers', POLL_META);",
        "apps/workers/src/rcon/supervisor/server-poller.ts:const rawSquads = await this.client.exec('ListSquads', POLL_META);",
        "apps/workers/src/rcon/supervisor/server-poller.ts:const rawInfo = await this.client.exec('ShowServerInfo', POLL_META);",
        "apps/workers/src/rcon/supervisor/server-poller.ts:const rawNextMap = await this.client.exec('ShowNextMap', POLL_META).catch(() => '');",
      ].sort(),
    );
  });

  it('allows no second implementation of the RCON AUTH packet except the journalled direct one', () => {
    // A file that defines the AUTH packet type constant implements the protocol (a comment or an
    // import of it does not).
    const authImplementation = /const\s+SERVERDATA_AUTH\s*=/;
    const implementers: string[] = [];
    for (const root of ['apps', 'packages']) {
      for (const file of sourceFiles(join(REPO_ROOT, root))) {
        if (authImplementation.test(readFileSync(file, 'utf8'))) implementers.push(rel(file));
      }
    }

    expect(implementers.sort()).toEqual([
      // The API's direct connection, journalled through `rconSendOnce`'s `journal` option.
      'apps/api/src/lib/rcon-send.ts',
      // The worker's protocol; its client journals through `RconClientOptions.journal`.
      'apps/workers/src/rcon/protocol.ts',
    ]);
  });

  it('keeps the API direct connection wired to the journal at every call site', () => {
    const callers: string[] = [];
    for (const file of sourceFiles(join(REPO_ROOT, 'apps/api/src'))) {
      const text = readFileSync(file, 'utf8');
      if (file.endsWith('rcon-send.ts')) continue;
      for (const match of text.matchAll(/rconSendOnce\(\{[^}]*\}\)/gs)) {
        callers.push(
          `${rel(file)}:${/journal:\s*directRconJournal\(/.test(match[0]) ? 'journalled' : 'BARE'}`,
        );
      }
    }

    expect(callers.sort()).toEqual([
      'apps/api/src/lib/server-configs/reload.ts:journalled',
      'apps/api/src/routes/servers/stop.ts:journalled',
      'apps/api/src/routes/servers/stop.ts:journalled',
    ]);
  });
});
