import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { ALLOWED_CONFIG_FILES } from '../packages/shared-config/src/bridge-methods.ts';
import {
  executable,
  REPOSITORY_ROOT,
  run,
  shimDirectory,
  temporaryRoot,
} from './test-helpers/ops.ts';

const SCRIPT = path.join(
  REPOSITORY_ROOT,
  'infrastructure/operations/squad-config-push/squad-config-push.sh',
);
const TOKEN = 'sqcs_TestTokenTestTokenTestTokenTestTokenTes';

interface Setup {
  configDir: string;
  tokenFile: string;
  shims: string;
  captured: string;
}

/**
 * A stand-in `curl` that records its argv, the config it reads from stdin and
 * the request body, writes `CURL_RESPONSE` to `--output`, prints
 * `CURL_HTTP_CODE` for `--write-out` and exits with `CURL_EXIT`.
 */
function setup(): Setup {
  const root = temporaryRoot('squad-config-push');
  const configDir = path.join(root, 'ServerConfig');
  mkdirSync(configDir);
  const tokenFile = path.join(root, 'push.token');
  writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
  const captured = path.join(root, 'captured');
  mkdirSync(captured);
  const shims = shimDirectory();
  executable(
    path.join(shims, 'curl'),
    [
      `out=${JSON.stringify(captured)}`,
      'printf "%s\\n" "$@" > "$out/argv"',
      'cat > "$out/config"',
      'while [ "$#" -gt 0 ]; do',
      '  case "$1" in',
      '    --data-binary) cp "${2#@}" "$out/payload.json"; shift ;;',
      '    --output) printf "%s" "${CURL_RESPONSE:-}" > "$2"; shift ;;',
      '  esac',
      '  shift',
      'done',
      'if [ "${CURL_EXIT:-0}" != 0 ]; then echo "curl: (22) The requested URL returned error: 401" >&2; fi',
      'printf "%s" "${CURL_HTTP_CODE:-200}"',
      'exit "${CURL_EXIT:-0}"',
    ].join('\n'),
  );
  return { configDir, tokenFile, shims, captured };
}

const OK_RESPONSE = JSON.stringify({
  received: 2,
  stored_versions: ['Server.cfg'],
  unchanged: ['Admins.cfg'],
  ignored: [],
});

function push(s: Setup, env: Record<string, string> = {}) {
  return run('bash', [SCRIPT], {
    env: {
      PATH: `${s.shims}:${process.env.PATH}`,
      CONFIG_DIR: s.configDir,
      PANEL_URL: 'https://panel.test/',
      TOKEN_FILE: s.tokenFile,
      CURL_RESPONSE: OK_RESPONSE,
      ...env,
    },
  });
}

function payload(s: Setup): { files: Array<{ name: string; content: string }> } {
  return JSON.parse(readFileSync(path.join(s.captured, 'payload.json'), 'utf8'));
}

describe('squad-config-push host script', () => {
  it('reads exactly the panel allowlist without License.cfg', () => {
    const source = readFileSync(SCRIPT, 'utf8');
    const block = source.match(/readonly FILES=\(\n([\s\S]*?)\n\)/)?.[1] ?? '';
    const listed = block
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    assert.deepEqual(
      listed,
      ALLOWED_CONFIG_FILES.filter((name) => name !== 'License.cfg'),
    );
  });

  it('sends only allowlisted regular files: no License.cfg, backups, strangers or symlinks', () => {
    const s = setup();
    writeFileSync(path.join(s.configDir, 'Server.cfg'), 'ServerName="Host"\r\n');
    writeFileSync(path.join(s.configDir, 'Admins.cfg'), 'Group=Admin:kick\n');
    writeFileSync(path.join(s.configDir, 'License.cfg'), 'LicenseKey=plaintext\n');
    writeFileSync(path.join(s.configDir, 'Server.cfg.bak'), 'old');
    writeFileSync(path.join(s.configDir, 'Server.cfg.bak.2026-10-13'), 'older');
    writeFileSync(path.join(s.configDir, 'Notes.txt'), 'notes');
    const outside = path.join(path.dirname(s.configDir), 'outside.txt');
    writeFileSync(outside, 'not a config');
    symlinkSync(outside, path.join(s.configDir, 'Bans.cfg'));

    const result = push(s);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(payload(s), {
      files: [
        { name: 'Admins.cfg', content: 'Group=Admin:kick\n' },
        { name: 'Server.cfg', content: 'ServerName="Host"\r\n' },
      ],
    });
    assert.equal(
      result.stdout.trim(),
      'squad-config-push: pushed 2 files to https://panel.test/api/v1/public/config-snapshots: stored 1 (Server.cfg), unchanged 1, ignored 0',
    );
    assert.equal(result.stdout.trim().split('\n').length, 1);
  });

  it('masks the RCON password and remote-list credentials before sending', () => {
    const s = setup();
    writeFileSync(
      path.join(s.configDir, 'Rcon.cfg'),
      'Port=21114\r\npassword = hunter2 secret\r\nPassword=\r\nMaxConnections=4\r\n',
    );
    writeFileSync(
      path.join(s.configDir, 'RemoteBanListHosts.cfg'),
      'https://panel.example/api/v1/public/remote-lists/bans.cfg?token=raw-ban-token&v=1\n' +
        'https://user:url-password@lists.example/bans.cfg?APIKEY=raw-api-key\n',
    );
    writeFileSync(
      path.join(s.configDir, 'RemoteAdminListHosts.cfg'),
      'https://panel.example/admins.cfg?token=raw-admin-token\n',
    );

    const result = push(s);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const sent = readFileSync(path.join(s.captured, 'payload.json'), 'utf8');
    for (const secret of [
      'hunter2',
      'raw-ban-token',
      'url-password',
      'raw-api-key',
      'raw-admin-token',
    ]) {
      assert.ok(!sent.includes(secret), `${secret} left the host`);
    }
    const byName = new Map(payload(s).files.map((f) => [f.name, f.content]));
    assert.equal(
      byName.get('Rcon.cfg'),
      'Port=21114\r\npassword = ********\r\nPassword=\r\nMaxConnections=4\r\n',
    );
    assert.equal(
      byName.get('RemoteBanListHosts.cfg'),
      'https://panel.example/api/v1/public/remote-lists/bans.cfg?token=********&v=1\n' +
        'https://user:********@lists.example/bans.cfg?APIKEY=********\n',
    );
    assert.equal(
      byName.get('RemoteAdminListHosts.cfg'),
      'https://panel.example/admins.cfg?token=********\n',
    );
  });

  it('PUTs JSON over https with the token in a header read from stdin, never in argv', () => {
    const s = setup();
    writeFileSync(path.join(s.configDir, 'MOTD.cfg'), 'Привет\n');
    const result = push(s);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const argv = readFileSync(path.join(s.captured, 'argv'), 'utf8').split('\n');
    for (const flag of ['--fail', '--config', '--proto', '=https']) assert.ok(argv.includes(flag));
    assert.deepEqual(argv.slice(argv.indexOf('--max-time'), argv.indexOf('--max-time') + 2), [
      '--max-time',
      '30',
    ]);
    assert.deepEqual(argv.slice(argv.indexOf('--request'), argv.indexOf('--request') + 2), [
      '--request',
      'PUT',
    ]);
    assert.ok(argv.includes('Content-Type: application/json'));
    assert.ok(argv.includes('https://panel.test/api/v1/public/config-snapshots'));
    assert.ok(!argv.join(' ').includes(TOKEN));
    assert.equal(
      readFileSync(path.join(s.captured, 'config'), 'utf8'),
      `header = "Authorization: Bearer ${TOKEN}"\n`,
    );
    assert.deepEqual(payload(s), { files: [{ name: 'MOTD.cfg', content: 'Привет\n' }] });
  });

  it('exits non-zero with one log line when the panel refuses the push', () => {
    const s = setup();
    writeFileSync(path.join(s.configDir, 'MOTD.cfg'), 'x\n');
    const result = push(s, { CURL_EXIT: '22', CURL_HTTP_CODE: '401', CURL_RESPONSE: '' });
    assert.notEqual(result.status, 0);
    const line = result.stdout.trim();
    assert.equal(line.split('\n').length, 1);
    assert.match(line, /failed \(curl exit 22, HTTP 401\)/);
    assert.ok(!line.includes(TOKEN));
  });

  it('refuses to run without its settings, over plain http or with nothing to send', () => {
    const s = setup();
    writeFileSync(path.join(s.configDir, 'MOTD.cfg'), 'x\n');
    const cases: Array<[Record<string, string>, RegExp]> = [
      [{ PANEL_URL: 'http://panel.test' }, /must start with https/],
      [{ CONFIG_DIR: path.join(s.configDir, 'missing') }, /is not a directory/],
      [{ TOKEN_FILE: path.join(s.configDir, 'missing.token') }, /is not readable/],
    ];
    for (const [env, message] of cases) {
      const result = push(s, env);
      assert.notEqual(result.status, 0);
      assert.match(result.stdout + result.stderr, message);
    }
    const unset = run('bash', [SCRIPT], {
      env: {
        PATH: `${s.shims}:${process.env.PATH}`,
        CONFIG_DIR: '',
        PANEL_URL: '',
        TOKEN_FILE: '',
      },
    });
    assert.notEqual(unset.status, 0);

    const empty = setup();
    const nothing = push(empty);
    assert.notEqual(nothing.status, 0);
    assert.match(nothing.stdout, /no config files found/);
    assert.throws(() => readFileSync(path.join(empty.captured, 'argv')));
  });

  it('ships template units that run the script every two minutes from the instance env file', () => {
    const service = readFileSync(
      path.join(
        REPOSITORY_ROOT,
        'infrastructure/operations/squad-config-push/squad-config-push@.service',
      ),
      'utf8',
    );
    const timer = readFileSync(
      path.join(
        REPOSITORY_ROOT,
        'infrastructure/operations/squad-config-push/squad-config-push@.timer',
      ),
      'utf8',
    );
    assert.match(service, /^Type=oneshot$/m);
    assert.match(service, /^EnvironmentFile=\/etc\/squad-config-push\/%i\.env$/m);
    assert.match(service, /^ExecStart=\/usr\/local\/bin\/squad-config-push$/m);
    assert.match(timer, /^OnBootSec=\S+$/m);
    assert.match(timer, /^OnUnitActiveSec=2min$/m);
    assert.match(timer, /^RandomizedDelaySec=\S+$/m);
    assert.match(timer, /^Unit=squad-config-push@%i\.service$/m);
    assert.match(timer, /^WantedBy=timers\.target$/m);
  });
});
