import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  copyScript,
  executable,
  loggingShim,
  plainTemporaryRoot,
  run,
  shimDirectory,
} from './test-helpers/ops.ts';

const OWNER_UID = '1000';

/**
 * Runs install-ci-runner.sh start to finish in a sandbox. The script's
 * absolute host paths are rewritten into a throw-away filesystem root
 * (without spaces, as the script writes some of them unquoted), `sudo`
 * runs its command as the test user, and every command that would touch the
 * host or the network is a shim. Returns the unit files the script wrote.
 */
function install(args: string[], env: NodeJS.ProcessEnv = {}) {
  const { root: repository, script } = copyScript('infrastructure/operations/install-ci-runner.sh');
  const maintenance = path.join(repository, 'infrastructure/operations/runner-maintenance.sh');
  executable(maintenance, 'exit 0');
  const filesystem = plainTemporaryRoot('squad-runner-fs');
  const systemd = path.join(filesystem, 'etc/systemd/system');
  mkdirSync(systemd, { recursive: true });
  mkdirSync(path.join(filesystem, 'usr/local/sbin'), { recursive: true });
  writeFileSync(
    script,
    readFileSync(script, 'utf8')
      .replaceAll('/etc/systemd/system', systemd)
      .replaceAll('/usr/local/sbin', path.join(filesystem, 'usr/local/sbin'))
      .replaceAll(
        '/etc/runner-maintenance.env',
        path.join(filesystem, 'etc/runner-maintenance.env'),
      ),
    { mode: 0o755 },
  );

  const shims = shimDirectory();
  // `sudo -u <user> -H <command>` and `sudo <command>` both run the command
  // as the test user, so tee, mkdir and install really write below the root.
  executable(path.join(shims, 'sudo'), 'if [[ "$1" == -u ]]; then shift 3; fi\nexec "$@"');
  loggingShim(
    shims,
    'id',
    [
      'case "$*" in',
      `  '-u') printf '${OWNER_UID}\\n' ;;`,
      "  '-un') printf 'owner\\n' ;;",
      '  *) exit 0 ;;',
      'esac',
    ].join('\n'),
  );
  loggingShim(shims, 'gh', "printf 'registration-token\\n'");
  loggingShim(shims, 'curl', 'while [[ "$1" != -o ]]; do shift; done; : > "$2"');
  // The runner tarball holds config.sh, which the script runs to register.
  loggingShim(
    shims,
    'tar',
    'printf \'#!/usr/bin/env bash\\nexit 0\\n\' > "$4/config.sh"; chmod +x "$4/config.sh"',
  );
  // Like the real sha256sum, it consumes the checksum line the script pipes in.
  // A shim that exits without reading it makes `echo` die of SIGPIPE, which
  // `pipefail` turns into a bogus "checksum mismatch" whenever the shim wins
  // the race against the writer.
  loggingShim(shims, 'sha256sum', 'cat > /dev/null');
  for (const command of ['chown', 'systemctl', 'docker', 'useradd', 'usermod']) {
    loggingShim(shims, command);
  }

  const result = run('bash', [script, ...args], {
    env: {
      PATH: `${shims}:${process.env.PATH}`,
      OPS_LOG: path.join(filesystem, 'ops.log'),
      HOME: path.join(filesystem, 'home/owner'),
      XDG_CONFIG_HOME: '',
      RUNNER_ROOT: path.join(filesystem, 'opt/actions-runner'),
      ...env,
    },
  });
  const read = (relative: string) => readFileSync(path.join(systemd, relative), 'utf8');
  const agents = (file: string) =>
    readFileSync(
      path.join(filesystem, 'home/owner/.config/systemd/user/app-t3code-agents.slice.d', file),
      'utf8',
    );
  return { ...result, read, agents, filesystem };
}

describe('install-ci-runner.sh memory isolation (#244)', () => {
  it('protects the runners slice with MemoryLow next to its caps', () => {
    const result = install(['ci', '1']);
    assert.equal(result.status, 0, result.stderr);
    const slice = result.read('actions-runners.slice');
    assert.match(slice, /^MemoryLow=1G$/m);
    assert.match(slice, /^MemoryHigh=5G$/m);
    assert.match(slice, /^MemoryMax=7G$/m);
    assert.match(slice, /^CPUQuota=500%$/m);
  });

  it("bounds the owner's T3 agent slice, not user-<uid>.slice (which holds the T3 server)", () => {
    const result = install(['ci', '2']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.agents('50-cpu.conf'), /^CPUQuota=400%$/m);
    const memory = result.agents('60-memory.conf');
    assert.match(memory, /^\[Slice\]$/m);
    assert.match(memory, /^MemoryHigh=7G$/m);
    assert.match(memory, /^MemoryMax=8G$/m);
    assert.match(memory, /^MemorySwapMax=2G$/m);
    assert.equal(
      existsSync(path.join(result.filesystem, `etc/systemd/system/user-${OWNER_UID}.slice.d`)),
      false,
    );
  });

  it('does not depend on the checksum shim winning a race against the pipe writer', () => {
    // A line longer than the pipe buffer (64 KiB) cannot be written before the
    // reader exits, so a reader that ignores stdin fails every time.
    const result = install(['ci', '1'], { RUNNER_SHA256: 'a'.repeat(100_000) });
    assert.equal(result.status, 0, result.stderr);
  });

  it('writes the same owner limits for the deploy runner', () => {
    const result = install(['deploy']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.agents('60-memory.conf'), /^MemoryMax=8G$/m);
  });

  it('takes every limit from the environment', () => {
    const result = install(['ci', '1'], {
      RUNNER_MEMORY_LOW: '512M',
      OWNER_CPU_QUOTA: '200%',
      OWNER_MEMORY_HIGH: '3G',
      OWNER_MEMORY_MAX: '4G',
      OWNER_SWAP_MAX: '0',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.read('actions-runners.slice'), /^MemoryLow=512M$/m);
    assert.match(result.agents('50-cpu.conf'), /^CPUQuota=200%$/m);
    const cap = result.agents('60-memory.conf');
    assert.match(cap, /^MemoryHigh=3G$/m);
    assert.match(cap, /^MemoryMax=4G$/m);
    assert.match(cap, /^MemorySwapMax=0$/m);
  });
});
