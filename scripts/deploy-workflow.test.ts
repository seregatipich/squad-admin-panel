import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const REPOSITORY_ROOT = path.resolve(path.dirname(process.argv[1] ?? process.cwd()), '..');
const workflow = readFileSync(path.join(REPOSITORY_ROOT, '.github/workflows/deploy.yml'), 'utf8');
const RELEASE_SHA = '0123456789abcdef0123456789abcdef01234567';
const temporaryRoots: string[] = [];

after(() => {
  for (const root of temporaryRoots) rmSync(root, { recursive: true, force: true });
});

function job(name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `job ${name} is missing`);
  const next = workflow.slice(start + 1).search(/\n {2}[a-z0-9-]+:\n/u);
  return next < 0 ? workflow.slice(start + 1) : workflow.slice(start + 1, start + 1 + next + 1);
}

function step(section: string, name: string): string {
  const start = section.indexOf(`      - name: ${name}\n`);
  assert.ok(start >= 0, `step '${name}' is missing`);
  const rest = section.slice(start + 1);
  const next = rest.search(/\n {6}- /u);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

/** The `run: |` body of a step, dedented, exactly as the runner hands it to bash. */
function runScript(stepBlock: string): string {
  const lines = stepBlock.split('\n');
  const start = lines.indexOf('        run: |');
  assert.ok(start >= 0, 'step has no run block');
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line !== '' && !line.startsWith('          ')) break;
    body.push(line.slice(10));
  }
  return body.join('\n');
}

interface StepRun {
  status: number | null;
  output: string;
  outputs: Record<string, string>;
  home: string;
  runnerTemp: string;
}

/**
 * Runs a step's script the way GitHub does (`bash -eo pipefail`), with the
 * given executables stubbed in front of PATH and a private HOME/RUNNER_TEMP.
 */
function runStep(
  script: string,
  env: Record<string, string>,
  stubs: Record<string, string>,
): StepRun {
  const root = mkdtempSync(path.join(tmpdir(), 'deploy-step-'));
  temporaryRoots.push(root);
  const bin = path.join(root, 'bin');
  const home = path.join(root, 'home');
  const runnerTemp = path.join(root, 'runner-temp');
  for (const directory of [bin, home, runnerTemp]) mkdirSync(directory);
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  }
  const githubOutput = path.join(root, 'github-output');
  writeFileSync(githubOutput, '');
  const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin`,
      HOME: home,
      RUNNER_TEMP: runnerTemp,
      GITHUB_OUTPUT: githubOutput,
      GITHUB_REPOSITORY: 'seregatipich/squad-admin-panel',
      STUB_LOG: path.join(root, 'stub.log'),
      ...env,
    },
  });
  const outputs: Record<string, string> = {};
  for (const line of readFileSync(githubOutput, 'utf8').split('\n')) {
    const separator = line.indexOf('=');
    if (separator > 0) outputs[line.slice(0, separator)] = line.slice(separator + 1);
  }
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    outputs,
    home,
    runnerTemp,
  };
}

function stubLog(run: StepRun): string[] {
  const log = path.join(path.dirname(run.home), 'stub.log');
  try {
    return readFileSync(log, 'utf8').trim().split('\n');
  } catch {
    return [];
  }
}

const deploy = job('deploy');

describe('deploy workflow', () => {
  it('deploys every dev push except documentation-only ones, and on dispatch', () => {
    const on = workflow.slice(workflow.indexOf('\non:\n'), workflow.indexOf('\npermissions:'));
    assert.match(
      on,
      /push:\n {4}branches: \[dev\]\n {4}paths-ignore:\n {6}- '\*\*\.md'\n {6}- 'docs\/\*\*'/u,
    );
    assert.match(on, /workflow_dispatch:\n {4}inputs:\n {6}sha:/u);
  });

  it('runs one deploy at a time on the stand host, never cancelling one mid-flight', () => {
    assert.match(workflow, /\nconcurrency:\n {2}group: deploy\n {2}cancel-in-progress: false\n/u);
    assert.match(deploy, /\n {4}runs-on: \[self-hosted, squad-deploy\]\n/u);
    assert.match(deploy, /\n {6}name: stand\n/u);
    assert.match(deploy, /if: github\.repository == 'seregatipich\/squad-admin-panel'/u);
  });

  it('builds the release group locally and hands over to infrastructure/operations/deploy-release.sh', () => {
    assert.match(
      step(deploy, 'Build the release images'),
      /run: docker buildx bake --file infrastructure\/docker\/docker-bake\.hcl --load release\n/u,
    );
    assert.match(
      step(deploy, 'Deploy the release'),
      /run: bash infrastructure\/operations\/deploy-release\.sh\n/u,
    );
    assert.doesNotMatch(workflow, /ghcr\.io|docker\/login-action|ssh /u);
  });

  describe('release commit resolution', () => {
    const script = runScript(step(deploy, 'Resolve the release commit'));
    // `gh api …/compare/<sha>...dev --jq .status` answers STUB_STATUS, or fails on "error".
    const gh = `printf '%s\\n' "$*" >> "$STUB_LOG"; [ "$STUB_STATUS" = error ] && exit 1; printf '%s\\n' "$STUB_STATUS"`;

    it('passes a pushed commit through without asking GitHub', () => {
      const run = runStep(script, { GITHUB_EVENT_NAME: 'push', RELEASE_SHA }, { gh: 'exit 99' });
      assert.equal(run.status, 0, run.output);
      assert.equal(run.outputs.sha, RELEASE_SHA);
    });

    for (const value of [
      '',
      'dev',
      RELEASE_SHA.slice(0, 12),
      `${RELEASE_SHA}\nsha=evil`,
      RELEASE_SHA.toUpperCase(),
    ]) {
      it(`rejects ${JSON.stringify(value)} as a release commit`, () => {
        const run = runStep(script, { GITHUB_EVENT_NAME: 'push', RELEASE_SHA: value }, {});
        assert.notEqual(run.status, 0);
        assert.equal(run.outputs.sha, undefined);
        assert.match(run.output, /full 40-character SHA/u);
      });
    }

    for (const status of ['ahead', 'identical']) {
      it(`deploys a dispatched commit that dev contains (compare status ${status})`, () => {
        const run = runStep(
          script,
          { GITHUB_EVENT_NAME: 'workflow_dispatch', RELEASE_SHA, STUB_STATUS: status },
          { gh },
        );
        assert.equal(run.status, 0, run.output);
        assert.equal(run.outputs.sha, RELEASE_SHA);
        assert.deepEqual(stubLog(run), [
          `api repos/seregatipich/squad-admin-panel/compare/${RELEASE_SHA}...dev --jq .status`,
        ]);
      });
    }

    for (const status of ['behind', 'diverged', 'error']) {
      it(`refuses a dispatched commit that is not on dev (${status})`, () => {
        const run = runStep(
          script,
          { GITHUB_EVENT_NAME: 'workflow_dispatch', RELEASE_SHA, STUB_STATUS: status },
          { gh },
        );
        assert.notEqual(run.status, 0);
        assert.equal(run.outputs.sha, undefined);
      });
    }
  });

  describe('public health check', () => {
    const script = runScript(step(deploy, 'Public health check'));
    // Serves the responses listed in CURL_RESPONSES ("<code>:<body>|…") in order,
    // repeating the last one, and fails like `curl --fail` on anything but 200;
    // `sleep` only records how long it was asked to wait.
    const curl = [
      'count=$(($(wc -l < "$STUB_LOG" 2>/dev/null || echo 0) + 1))',
      'printf "%s\\n" "$*" >> "$STUB_LOG"',
      'IFS="|" read -r -a responses <<< "$CURL_RESPONSES"',
      'index=$((count <= ${#responses[@]} ? count - 1 : ${#responses[@]} - 1))',
      'response=${responses[$index]}',
      'while [ $# -gt 0 ]; do [ "$1" = --output ] && out=$2; shift; done',
      'printf "%s" "${response#*:}" > "$out"',
      '[ "${response%%:*}" = 200 ] || exit 22',
    ].join('\n');
    const sleep = 'printf "%s\\n" "$1" >> "$SLEEP_LOG"';

    // The api version deploy-stand.sh records in the app dir's .release.env; `null` writes no file.
    function check(responses: string, recordedVersion: string | null = 'abc123') {
      const root = mkdtempSync(path.join(tmpdir(), 'deploy-sleep-'));
      temporaryRoots.push(root);
      const sleepLog = path.join(root, 'sleep.log');
      writeFileSync(sleepLog, '');
      if (recordedVersion !== null) {
        writeFileSync(
          path.join(root, '.release.env'),
          `RELEASE_SHA=ffff\nAPP_VERSION=${recordedVersion}\n`,
        );
      }
      const run = runStep(
        script,
        {
          CURL_RESPONSES: responses,
          PANEL_APP_DIR: root,
          SLEEP_LOG: sleepLog,
          STAND_URL: 'https://stand.example',
        },
        { curl, sleep },
      );
      return { run, sleeps: readFileSync(sleepLog, 'utf8').trim().split('\n').filter(Boolean) };
    }

    it('passes once /health answers 200 with status ok', () => {
      const { run, sleeps } = check(
        '000:|502:bad gateway|200:{"status":"starting"}|200:{"status":"ok","version":"abc123"}',
      );
      assert.equal(run.status, 0, run.output);
      assert.equal(stubLog(run).length, 4);
      assert.deepEqual(sleeps, ['2', '2', '2']);
      assert.ok(stubLog(run).every((call) => call.includes('https://stand.example/health')));
    });

    it('gives up after about 60 s of polling every 2 s', () => {
      const { run, sleeps } = check('503:{"status":"ok"}');
      assert.notEqual(run.status, 0);
      assert.equal(stubLog(run).length, 30);
      assert.ok(sleeps.length === 30 && sleeps.every((seconds) => seconds === '2'));
      assert.match(run.output, /did not report status ok and version .* within ~60 s/u);
    });

    it('does not accept status ok from a different version than the one just deployed', () => {
      const { run } = check('200:{"status":"ok","version":"previous"}');
      assert.notEqual(run.status, 0);
      assert.equal(stubLog(run).length, 30);
      assert.match(run.output, /abc123/u);
    });

    it('keeps polling until the deployed version answers', () => {
      const { run } = check(
        '200:{"status":"ok","version":"previous"}|200:{"status":"ok","version":"abc123"}',
      );
      assert.equal(run.status, 0, run.output);
      assert.equal(stubLog(run).length, 2);
    });

    it('fails when no version was recorded for the release', () => {
      const { run } = check('200:{"status":"ok","version":"abc123"}', null);
      assert.notEqual(run.status, 0);
      assert.equal(stubLog(run).length, 0);
    });

    it('does not accept a 200 without status ok', () => {
      const { run } = check('200:{"status":"degraded"}');
      assert.notEqual(run.status, 0);
      assert.equal(stubLog(run).length, 30);
    });
  });
});
