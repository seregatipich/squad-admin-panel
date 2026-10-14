import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const REPOSITORY_ROOT = path.resolve(path.dirname(process.argv[1] ?? process.cwd()), '..');
const SCRIPT = path.join(REPOSITORY_ROOT, 'scripts/runner-maintenance.sh');
const roots: string[] = [];

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

interface Host {
  /** runner name -> { active, listeners } */
  runners: Record<string, { active: boolean; listeners: number }>;
  diskPercent: number;
}

/**
 * Runs the maintenance script against a fake host: `systemctl`, `pgrep`,
 * `docker`, `logger` and `df` are stubs that read the scenario and record
 * every call in a log.
 */
function run(host: Host) {
  const root = mkdtempSync(path.join(tmpdir(), 'runner-maintenance-'));
  roots.push(root);
  const bin = path.join(root, 'bin');
  const runners = path.join(root, 'runners');
  mkdirSync(bin);
  const log = path.join(root, 'calls.log');
  writeFileSync(log, '');
  const stub = (name: string, body: string) => {
    writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(path.join(bin, name), 0o755);
  };
  for (const name of Object.keys(host.runners)) {
    mkdirSync(path.join(runners, name, '_work/_temp'), { recursive: true });
    mkdirSync(path.join(runners, name, '_diag'), { recursive: true });
  }
  const state = Object.entries(host.runners)
    .map(
      ([name, { active, listeners }]) => `${name}:${active ? 'active' : 'inactive'}:${listeners}`,
    )
    .join(' ');
  stub(
    'systemctl',
    [
      'echo "systemctl $*" >> "$CALLS"',
      'unit="${@: -1}"; name="${unit#actions-runner-}"; name="${name%.service}"',
      'for entry in $STATE; do IFS=: read -r n a l <<<"$entry"; [ "$n" = "$name" ] && found="$a"; done',
      'case "$1" in',
      '  cat) [ -n "${found:-}" ] ;;',
      '  is-active) if [ "$2" = --quiet ]; then [ "${found:-}" = active ]; else echo "${found:-unknown}"; fi ;;',
      'esac',
    ].join('\n'),
  );
  stub(
    'pgrep',
    [
      'pattern="${@: -1}"',
      'for entry in $STATE; do IFS=: read -r n a l <<<"$entry"; [[ "$pattern" == *"/$n/bin/"* ]] && { echo "$l"; exit 0; }; done',
      'echo 0',
    ].join('\n'),
  );
  stub('docker', 'echo "docker $*" >> "$CALLS"');
  stub('logger', 'echo "logger $*" >> "$CALLS"');
  stub('df', `printf 'Use%%\\n %s%%\\n' "${host.diskPercent}"`);

  const staleTemp = path.join(runners, Object.keys(host.runners)[0] ?? 'x', '_work/_temp/old');
  if (Object.keys(host.runners).length > 0) {
    writeFileSync(staleTemp, 'x');
    const longAgo = new Date(Date.now() - 3 * 24 * 3600 * 1000);
    utimesSync(staleTemp, longAgo, longAgo);
  }

  const result = spawnSync('bash', [SCRIPT], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      RUNNER_ROOT: runners,
      TURBO_CACHE_DIR: path.join(root, 'no-turbo'),
      CALLS: log,
      STATE: state,
    },
  });
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    calls: readFileSync(log, 'utf8').split('\n').filter(Boolean),
    staleTempRemoved: !existsSync(staleTemp),
  };
}

describe('runner-maintenance.sh', () => {
  it('leaves healthy runners alone and trims the build cache', () => {
    const result = run({
      runners: { 'stand-ci-1': { active: true, listeners: 1 } },
      diskPercent: 40,
    });
    assert.equal(result.status, 0, result.output);
    assert.ok(!result.calls.some((call) => call.startsWith('systemctl restart')));
    assert.ok(result.calls.includes('docker builder prune --force --keep-storage 30GB'));
    assert.ok(result.calls.includes('docker image prune --force --filter until=24h'));
    assert.ok(result.staleTempRemoved, 'files older than a day in _work/_temp are cleared');
    assert.ok(!result.calls.some((call) => call.startsWith('logger')));
  });

  it('restarts a runner whose service is down', () => {
    const result = run({
      runners: { 'stand-ci-1': { active: false, listeners: 0 } },
      diskPercent: 40,
    });
    assert.ok(result.calls.includes('systemctl restart actions-runner-stand-ci-1.service'));
  });

  it('restarts a runner with a duplicate listener', () => {
    const result = run({
      runners: {
        'stand-ci-1': { active: true, listeners: 2 },
        'stand-ci-2': { active: true, listeners: 1 },
      },
      diskPercent: 40,
    });
    const restarts = result.calls.filter((call) => call.startsWith('systemctl restart'));
    assert.deepEqual(restarts, ['systemctl restart actions-runner-stand-ci-1.service']);
  });

  it('warns in the journal when the disk is nearly full', () => {
    const result = run({ runners: {}, diskPercent: 91 });
    assert.equal(result.status, 0, result.output);
    assert.ok(
      result.calls.some(
        (call) => call.includes('user.warning') && call.includes('91% full (warn at 85%)'),
      ),
    );
  });
});
