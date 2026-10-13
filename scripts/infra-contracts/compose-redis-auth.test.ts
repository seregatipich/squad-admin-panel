import { describe, expect, it } from 'vitest';
import {
  BASE_FILE,
  composeService,
  composeServices,
  DEPLOYMENTS,
  environmentOf,
  readRepoFile,
} from './compose-model';

/**
 * Regression test for #32 (findings #1025, #1032, #1263): Redis is published
 * on the host loopback and the bridge runs the game servers and the rnsquadjs
 * sidecar with `--network host`, so an unauthenticated Redis handed every
 * host-network process the session cache, the event streams and the pub/sub
 * bus. Every deployment must require a password for the default user, give
 * the third-party sidecar its own ACL user limited to its keys, and pass the
 * matching credentials in every Redis URL.
 */

/** Splits a shell line into words, honouring single quotes and dropping line continuations. */
function shellWords(line: string): string[] {
  return [...line.replace(/\\\n/g, ' ').matchAll(/'([^']*)'|(\S+)/g)].map(
    (m) => m[1] ?? m[2] ?? '',
  );
}

/**
 * The redis service's `redis-server` arguments as a list of unquoted words:
 * either the exec-form list (an install) or the final `exec
 * docker-entrypoint.sh redis-server ...` statement of the stand's `sh -c`
 * bootstrap script, which first converts an existing RDB into the AOF (#47).
 */
function redisCommand(file: string): string[] {
  const command = (composeService(file, 'redis').command ?? []) as string[];
  if (command[0] !== 'sh') return command;
  const script = command[2] ?? '';
  const statement = script.slice(script.indexOf('exec docker-entrypoint.sh redis-server '));
  // The statement ends at the first line that does not continue with a backslash.
  const end = statement.search(/[^\\]\n/);
  const words = shellWords(end === -1 ? statement : statement.slice(0, end + 1));
  return words.slice(words.indexOf('redis-server'));
}

/** Arguments of the `--user rnsquadjs ...` directive, up to the next `--` flag. */
function sidecarAclRules(args: string[]): string[] {
  const at = args.findIndex((a, i) => a === '--user' && args[i + 1] === 'rnsquadjs');
  if (at === -1) return [];
  const rest = args.slice(at + 2);
  const next = rest.findIndex((a) => a.startsWith('--'));
  return next === -1 ? rest : rest.slice(0, next);
}

describe.each(DEPLOYMENTS)('%s — authenticated Redis', (file) => {
  const command = redisCommand(file);

  it('requires REDIS_PASSWORD for the default user', () => {
    const at = command.indexOf('--requirepass');
    expect(at).toBeGreaterThan(-1);
    expect(command[at + 1]).toMatch(/^\$\{REDIS_PASSWORD:\?[^}]+\}$/);
  });

  it('gives the sidecar a password-protected ACL user limited to its own keys', () => {
    const rules = sidecarAclRules(command);
    expect(rules).toContain('on');
    expect(rules.find((r) => r.startsWith('>'))).toMatch(/^>\$\{REDIS_SIDECAR_PASSWORD:\?[^}]+\}$/);
    expect(rules.filter((r) => r.startsWith('~')).sort()).toEqual([
      '~events:server:*',
      '~rnsquadjs:status:*',
      '~worker:heartbeat:rnsquadjs:*',
    ]);
    expect(rules).toContain('resetchannels');
    for (const broad of ['~*', 'allkeys', '&*', 'allchannels', '+@all', 'allcommands', 'nopass']) {
      expect(rules).not.toContain(broad);
    }
    expect(rules.filter((r) => r.startsWith('+')).sort()).toEqual([
      '+info',
      '+ping',
      '+quit',
      '+set',
      '+xadd',
    ]);
  });

  it('lets redis-cli in the redis container (healthcheck, exec) authenticate', () => {
    expect(environmentOf(composeService(file, 'redis')).REDISCLI_AUTH).toBe('${REDIS_PASSWORD}');
  });

  it('authenticates every panel REDIS_URL with REDIS_PASSWORD', () => {
    const urls = [...composeServices(file).values()]
      .map((service) => environmentOf(service).REDIS_URL)
      .filter((url) => url !== undefined);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url).toMatch(
        /^redis:\/\/:\$\{REDIS_PASSWORD\}@(redis:6379|127\.0\.0\.1:(6379|\$\{REDIS_HOST_PORT:-6379\}))$/,
      );
    }
  });

  it('hands the sidecar only the restricted rnsquadjs credentials', () => {
    expect(environmentOf(composeService(file, 'api')).SIDECAR_REDIS_URL).toMatch(
      /^redis:\/\/rnsquadjs:\$\{REDIS_SIDECAR_PASSWORD\}@127\.0\.0\.1:(6379|\$\{REDIS_HOST_PORT:-6379\})$/,
    );
  });

  it("authenticates the backup service's redis-cli --rdb dump", () => {
    expect(environmentOf(composeService(file, 'backup')).REDISCLI_AUTH).toBe('${REDIS_PASSWORD}');
  });
});

describe('compose files — no unauthenticated Redis URL anywhere', () => {
  it.each([...DEPLOYMENTS, BASE_FILE])(
    '%s gives every redis:// literal credentials, whatever the variable is called',
    (file) => {
      const urls = [...readRepoFile(file).matchAll(/redis:\/\/[^\s'"]+/g)].map((m) => m[0]);
      for (const url of urls) {
        expect(url).toMatch(
          /^redis:\/\/(:\$\{REDIS_PASSWORD\}|rnsquadjs:\$\{REDIS_SIDECAR_PASSWORD\})@/,
        );
      }
    },
  );

  it('finds the Redis URLs the services share in the base file', () => {
    expect(readRepoFile(BASE_FILE).match(/redis:\/\//g)?.length).toBeGreaterThan(0);
  });
});

describe('scripts/test-backup-restore.sh — mirrors the authenticated Redis (#97)', () => {
  const script = readRepoFile('scripts/test-backup-restore.sh');
  const code = script.split('\n').filter((l) => !/^\s*#/.test(l));

  it('starts every long-running redis-server with --requirepass', () => {
    const servers = code.filter((l) => /^\s*("\$RD_IMG" )?redis-server /.test(l));
    expect(servers.length).toBe(2);
    for (const line of servers) expect(line).toContain('--requirepass "$REDIS_PW"');
  });

  it('hands REDISCLI_AUTH to every redis-cli caller', () => {
    const execs = code.filter((l) => /docker exec .*\bredis-cli\b/.test(l));
    expect(execs.length).toBeGreaterThanOrEqual(3);
    for (const line of execs) expect(line).toContain('-e REDISCLI_AUTH="$REDIS_PW"');
    // The toolbox runs the PRE_COMMANDS dump; the one-off container converts the RDB.
    expect(script).toMatch(/-e RESTIC_PASSWORD=citest -e REDISCLI_AUTH="\$REDIS_PW"/);
    expect(script).toMatch(/-e REDISCLI_AUTH="\$REDIS_PW" -e REDIS_READY_ATTEMPTS/);
  });
});
