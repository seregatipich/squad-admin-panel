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
const SCRIPT = path.join(REPOSITORY_ROOT, 'infrastructure/operations/runner-maintenance.sh');
const roots: string[] = [];

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

interface GithubState {
  /** What `GET /actions/runners` reports for each runner. */
  runners: { name: string; status: string; busy: boolean; labels: string[] }[];
  /**
   * Queued jobs, each belonging to the run `runId`, created `minutesAgo` minutes ago.
   * `createdAt` and `reportedRunId` replace what the API reports for the job (`null` leaves the field empty).
   */
  queuedJobs: {
    runId: number;
    minutesAgo: number;
    labels: string[];
    createdAt?: string | null;
    reportedRunId?: string | null;
  }[];
  /**
   * Makes every `gh api` call whose URL contains this text fail the way gh does on an HTTP error:
   * the error body on stdout and a non-zero exit status.
   */
  failingEndpoint?: string;
}

interface Host {
  /** runner name -> { active, listeners, workers (running Runner.Worker processes, default 0) } */
  runners: Record<string, { active: boolean; listeners: number; workers?: number }>;
  diskPercent: number;
  /** Set to give the script a GH_TOKEN and a fake GitHub API; unset leaves the queue check off. */
  github?: GithubState;
  /** How long ago every runner unit started (default: 7 days). */
  startedMinutesAgo?: number;
  /** Runner directories that exist on disk but have no systemd unit installed. */
  runnersWithoutUnit?: string[];
  /** Value of RUNNER_STALL_MINUTES (default: unset). */
  stallMinutes?: string;
  /** Running containers as `docker ps` reports them (default: none). */
  containers?: Container[];
  /** Idle markers already in RUNNER_STATE_DIR: container id -> hours since a connection was last seen. */
  markers?: Record<string, number>;
}

interface Container {
  id: string;
  name: string;
  image: string;
  /** Compose project label (default: none). */
  project?: string;
  /** Comma-separated network names (default: bridge). */
  networks?: string;
  startedHoursAgo: number;
  /** HostConfig.Memory in bytes (default: 0, no limit). */
  memory?: number;
  /** Established TCP connections inside; null makes `docker exec` fail (default: 0). */
  connections?: number | null;
}

const isoSecondsAgo = (seconds: number) =>
  new Date(Date.now() - seconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

function writeJson(file: string, value: unknown) {
  writeFileSync(file, JSON.stringify(value));
}

/**
 * Runs the maintenance script against a fake host: `systemctl`, `pgrep`,
 * `docker`, `logger`, `df` and `gh` are stubs that read the scenario and
 * record every call in a log. The `gh` stub serves GitHub-API-shaped JSON
 * fixtures through the real `jq`, so the script's `--jq` filters are exercised.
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
  for (const name of [...Object.keys(host.runners), ...(host.runnersWithoutUnit ?? [])]) {
    mkdirSync(path.join(runners, name, '_work/_temp'), { recursive: true });
    mkdirSync(path.join(runners, name, '_diag'), { recursive: true });
  }
  const state = Object.entries(host.runners)
    .map(
      ([name, { active, listeners, workers = 0 }]) =>
        `${name}:${active ? 'active' : 'inactive'}:${listeners}:${workers}`,
    )
    .join(' ');
  stub(
    'systemctl',
    [
      'echo "systemctl $*" >> "$CALLS"',
      'unit="${@: -1}"; name="${unit#actions-runner-}"; name="${name%.service}"',
      'for entry in $STATE; do IFS=: read -r n a l w <<<"$entry"; [ "$n" = "$name" ] && found="$a"; done',
      'case "$1" in',
      '  cat) [ -n "${found:-}" ] ;;',
      '  is-active) if [ "$2" = --quiet ]; then [ "${found:-}" = active ]; else echo "${found:-unknown}"; fi ;;',
      '  show) echo "$STARTED_AT" ;;',
      'esac',
    ].join('\n'),
  );
  stub(
    'pgrep',
    [
      'pattern="${@: -1}"',
      'for entry in $STATE; do',
      '  IFS=: read -r n a l w <<<"$entry"',
      '  [[ "$pattern" == *"/$n/bin/"* ]] || continue',
      '  count="$l"; [[ "$pattern" == *Runner.Worker* ]] && count="$w"',
      '  echo "$count"; [ "$count" != 0 ]; exit',
      'done',
      'echo 0; exit 1',
    ].join('\n'),
  );
  const containers = path.join(root, 'containers.tsv');
  writeFileSync(
    containers,
    (host.containers ?? [])
      .map((c) =>
        [
          c.id,
          c.name,
          c.image,
          c.project ?? '',
          c.networks ?? 'bridge',
          isoSecondsAgo(c.startedHoursAgo * 3600),
          c.memory ?? 0,
          c.connections === null ? 'fail' : (c.connections ?? 0),
        ].join('\t'),
      )
      .map((line) => `${line}\n`)
      .join(''),
  );
  const stateDir = path.join(root, 'state');
  mkdirSync(stateDir);
  for (const [id, hoursAgo] of Object.entries(host.markers ?? {})) {
    const marker = path.join(stateDir, `test-db-${id}`);
    writeFileSync(marker, '');
    const seen = new Date(Date.now() - hoursAgo * 3600 * 1000);
    utimesSync(marker, seen, seen);
  }
  stub(
    'docker',
    [
      'field() { awk -F"\t" -v id="$1" -v f="$2" \'$1 == id { print $f }\' "$CONTAINERS"; }',
      'case "$1 $2" in',
      '  "ps --format") cut -f1-5 "$CONTAINERS" | tr "\\t" "|"; exit ;;',
      '  "inspect -f")',
      '    case "$3" in',
      '      *StartedAt*) field "$4" 6 ;;',
      '      *Memory*) field "$4" 7 ;;',
      '    esac',
      '    exit ;;',
      'esac',
      'if [ "$1" = exec ]; then',
      '  n="$(field "$2" 8)"; [ "$n" = fail ] && exit 1',
      '  echo "  sl  local_address rem_address   st"',
      '  for _ in $(seq 1 "$n"); do echo "   0: 0100007F:1538 0100007F:9C40 01"; done',
      '  echo "   9: 00000000:1538 00000000:0000 0A"',
      '  exit',
      'fi',
      'echo "docker $*" >> "$CALLS"',
    ].join('\n'),
  );
  stub('logger', 'echo "logger $*" >> "$CALLS"');
  const api = path.join(root, 'api');
  mkdirSync(api);
  writeJson(path.join(api, 'runners.json'), {
    runners: (host.github?.runners ?? []).map(({ labels, ...runner }) => ({
      ...runner,
      labels: labels.map((label) => ({ name: label })),
    })),
  });
  const queuedRunIds = [...new Set((host.github?.queuedJobs ?? []).map((job) => job.runId))];
  writeJson(path.join(api, 'runs-queued.json'), {
    workflow_runs: queuedRunIds.map((id) => ({ id })),
  });
  writeJson(path.join(api, 'runs-in_progress.json'), { workflow_runs: [] });
  for (const runId of queuedRunIds) {
    writeJson(path.join(api, `jobs-${runId}.json`), {
      jobs: (host.github?.queuedJobs ?? [])
        .filter((job) => job.runId === runId)
        .map((job) => ({
          run_id: job.reportedRunId === undefined ? job.runId : job.reportedRunId,
          status: 'queued',
          created_at:
            job.createdAt === undefined ? isoSecondsAgo(job.minutesAgo * 60) : job.createdAt,
          labels: job.labels,
        })),
    });
  }
  stub(
    'gh',
    [
      'echo "gh $*" >> "$CALLS"',
      'url=""; expr=""',
      'while [ $# -gt 0 ]; do',
      '  case "$1" in',
      '    api|--paginate) ;;',
      '    --jq) expr="$2"; shift ;;',
      '    *) url="$1" ;;',
      '  esac',
      '  shift',
      'done',
      'if [ -n "${FAIL_URL:-}" ] && [[ "$url" == *"$FAIL_URL"* ]]; then',
      '  echo \'{"message":"Server Error","status":"500"}\'; exit 1',
      'fi',
      'case "$url" in',
      '  */actions/runners) file=runners.json ;;',
      '  */actions/runs\\?status=*) status="${url#*status=}"; file="runs-${status%%&*}.json" ;;',
      '  */actions/runs/*/jobs) id="${url%/jobs}"; file="jobs-${id##*/}.json" ;;',
      '  *) echo "unexpected gh url: $url" >&2; exit 1 ;;',
      'esac',
      'jq -r "$expr" "$API/$file"',
    ].join('\n'),
  );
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
      CONTAINERS: containers,
      RUNNER_STATE_DIR: stateDir,
      STATE: state,
      API: api,
      STARTED_AT: isoSecondsAgo((host.startedMinutesAgo ?? 7 * 24 * 60) * 60),
      ...(host.github ? { GH_TOKEN: 'test', RUNNER_REPO: 'owner/repo' } : {}),
      ...(host.github?.failingEndpoint ? { FAIL_URL: host.github.failingEndpoint } : {}),
      ...(host.stallMinutes === undefined ? {} : { RUNNER_STALL_MINUTES: host.stallMinutes }),
    },
  });
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    calls: readFileSync(log, 'utf8').split('\n').filter(Boolean),
    staleTempRemoved: !existsSync(staleTemp),
    markerExists: (id: string) => existsSync(path.join(stateDir, `test-db-${id}`)),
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

  describe('queue check (GH_TOKEN set)', () => {
    const deployRunner = (overrides: Partial<GithubState['runners'][number]> = {}) => ({
      name: 'stand-deploy',
      status: 'online',
      busy: false,
      labels: ['self-hosted', 'Linux', 'X64', 'squad-deploy'],
      ...overrides,
    });
    const restarts = (calls: string[]) =>
      calls.filter((call) => call.startsWith('systemctl restart'));
    const warningsMentioning = (calls: string[], runId: number) =>
      calls.filter((call) => call.includes('user.warning') && call.includes(String(runId)));

    it('restarts an idle runner while a job for its labels has been queued too long, and names the run', () => {
      const result = run({
        runners: { 'stand-deploy': { active: true, listeners: 1 } },
        diskPercent: 40,
        github: {
          runners: [deployRunner()],
          queuedJobs: [{ runId: 101, minutesAgo: 20, labels: ['self-hosted', 'squad-deploy'] }],
        },
      });
      assert.equal(result.status, 0, result.output);
      assert.deepEqual(restarts(result.calls), [
        'systemctl restart actions-runner-stand-deploy.service',
      ]);
      assert.equal(warningsMentioning(result.calls, 101).length, 1);
    });

    it('does not restart a runner that has a local worker', () => {
      const result = run({
        runners: { 'stand-deploy': { active: true, listeners: 1, workers: 1 } },
        diskPercent: 40,
        github: {
          runners: [deployRunner()],
          queuedJobs: [{ runId: 201, minutesAgo: 20, labels: ['self-hosted', 'squad-deploy'] }],
        },
      });
      assert.deepEqual(restarts(result.calls), []);
    });

    it('does not restart a runner for a job that needs labels it lacks', () => {
      const result = run({
        runners: { 'stand-deploy': { active: true, listeners: 1 } },
        diskPercent: 40,
        github: {
          runners: [deployRunner()],
          queuedJobs: [{ runId: 211, minutesAgo: 20, labels: ['self-hosted', 'squad-ci'] }],
        },
      });
      assert.deepEqual(restarts(result.calls), []);
    });

    it('does not restart a runner for a job that has not waited long enough', () => {
      const result = run({
        runners: { 'stand-deploy': { active: true, listeners: 1 } },
        diskPercent: 40,
        github: {
          runners: [deployRunner()],
          queuedJobs: [{ runId: 221, minutesAgo: 1, labels: ['self-hosted', 'squad-deploy'] }],
        },
      });
      assert.deepEqual(restarts(result.calls), []);
    });

    it('does not take a job label that is a prefix of a runner label for a match', () => {
      const result = run({
        runners: { 'stand-deploy': { active: true, listeners: 1 } },
        diskPercent: 40,
        github: {
          runners: [deployRunner()],
          queuedJobs: [{ runId: 231, minutesAgo: 20, labels: ['self-hosted', 'squad'] }],
        },
      });
      assert.deepEqual(restarts(result.calls), []);
    });

    it('restarts a runner once when several stalled jobs match it', () => {
      const result = run({
        runners: { 'stand-deploy': { active: true, listeners: 1 } },
        diskPercent: 40,
        github: {
          runners: [deployRunner()],
          queuedJobs: [
            { runId: 241, minutesAgo: 20, labels: ['self-hosted', 'squad-deploy'] },
            { runId: 242, minutesAgo: 30, labels: ['self-hosted', 'squad-deploy'] },
          ],
        },
      });
      assert.equal(restarts(result.calls).length, 1);
    });

    it('skips a runner directory that has no systemd unit', () => {
      const result = run({
        runners: {},
        runnersWithoutUnit: ['stand-deploy'],
        diskPercent: 40,
        github: {
          runners: [deployRunner()],
          queuedJobs: [{ runId: 251, minutesAgo: 20, labels: ['self-hosted', 'squad-deploy'] }],
        },
      });
      assert.deepEqual(restarts(result.calls), []);
    });

    it('only warns when the runner already restarted after the job was queued', () => {
      const result = run({
        runners: { 'stand-deploy': { active: true, listeners: 1 } },
        diskPercent: 40,
        startedMinutesAgo: 3,
        github: {
          runners: [deployRunner()],
          queuedJobs: [{ runId: 301, minutesAgo: 20, labels: ['self-hosted', 'squad-deploy'] }],
        },
      });
      assert.deepEqual(restarts(result.calls), []);
      assert.equal(warningsMentioning(result.calls, 301).length, 1);
    });

    it('ignores runners the API reports offline or busy', () => {
      const result = run({
        runners: {
          'stand-ci-1': { active: true, listeners: 1 },
          'stand-ci-2': { active: true, listeners: 1 },
        },
        diskPercent: 40,
        github: {
          runners: [
            deployRunner({ name: 'stand-ci-1', status: 'offline', labels: ['squad-ci'] }),
            deployRunner({ name: 'stand-ci-2', busy: true, labels: ['squad-ci'] }),
          ],
          queuedJobs: [{ runId: 401, minutesAgo: 20, labels: ['squad-ci'] }],
        },
      });
      assert.deepEqual(restarts(result.calls), []);
    });

    it('matches job labels against the runner labels case-insensitively', () => {
      const result = run({
        runners: { 'stand-deploy': { active: true, listeners: 1 } },
        diskPercent: 40,
        github: {
          runners: [deployRunner({ labels: ['Self-Hosted', 'Squad-Deploy'] })],
          queuedJobs: [{ runId: 501, minutesAgo: 20, labels: ['self-hosted', 'squad-deploy'] }],
        },
      });
      assert.deepEqual(restarts(result.calls), [
        'systemctl restart actions-runner-stand-deploy.service',
      ]);
    });

    it('stays silent when nothing is queued', () => {
      const result = run({
        runners: { 'stand-deploy': { active: true, listeners: 1 } },
        diskPercent: 40,
        github: { runners: [deployRunner()], queuedJobs: [] },
      });
      assert.equal(result.status, 0, result.output);
      assert.deepEqual(restarts(result.calls), []);
      assert.ok(!result.calls.some((call) => call.startsWith('logger')));
    });

    describe('when the GitHub API cannot be trusted', () => {
      const stalledDeploy = (runId: number) => ({
        runId,
        minutesAgo: 20,
        labels: ['self-hosted', 'squad-deploy'],
      });
      const skippedPass = (calls: string[]) =>
        calls.filter((call) => call.startsWith('logger') && call.includes('user.warning'));

      for (const [endpoint, failingEndpoint] of [
        ['listing runners', '/actions/runners'],
        ['listing queued runs', 'status=queued'],
        ['listing in-progress runs', 'status=in_progress'],
        ['listing the jobs of one run', '/runs/302/jobs'],
      ] as const) {
        it(`skips the whole pass and logs once when ${endpoint} fails`, () => {
          const result = run({
            runners: { 'stand-deploy': { active: true, listeners: 1 } },
            diskPercent: 40,
            github: {
              runners: [deployRunner()],
              queuedJobs: [stalledDeploy(301), stalledDeploy(302)],
              failingEndpoint,
            },
          });
          assert.equal(result.status, 0, result.output);
          assert.deepEqual(restarts(result.calls), []);
          assert.equal(skippedPass(result.calls).length, 1, result.calls.join('\n'));
          assert.ok(
            result.calls
              .filter((call) => call.startsWith('gh '))
              .at(-1)
              ?.includes(failingEndpoint),
            'no API call follows the failed one',
          );
          assert.ok(result.calls.includes('docker builder prune --force --keep-storage 30GB'));
        });
      }

      it('ignores a job without a creation time', () => {
        const result = run({
          runners: { 'stand-deploy': { active: true, listeners: 1 } },
          diskPercent: 40,
          github: {
            runners: [deployRunner()],
            queuedJobs: [{ ...stalledDeploy(311), createdAt: null }],
          },
        });
        assert.deepEqual(restarts(result.calls), []);
        assert.deepEqual(warningsMentioning(result.calls, 311), []);
      });

      it('ignores a job whose creation time cannot be parsed', () => {
        const result = run({
          runners: { 'stand-deploy': { active: true, listeners: 1 } },
          diskPercent: 40,
          github: {
            runners: [deployRunner()],
            queuedJobs: [{ ...stalledDeploy(312), createdAt: 'not a time' }],
          },
        });
        assert.deepEqual(restarts(result.calls), []);
        assert.deepEqual(warningsMentioning(result.calls, 312), []);
      });

      it('ignores a job whose run id is not numeric', () => {
        const result = run({
          runners: { 'stand-deploy': { active: true, listeners: 1 } },
          diskPercent: 40,
          github: {
            runners: [deployRunner()],
            queuedJobs: [{ ...stalledDeploy(321), reportedRunId: 'abc' }],
          },
        });
        assert.deepEqual(restarts(result.calls), []);
        assert.deepEqual(warningsMentioning(result.calls, 321), []);
      });

      it('does not match a job that lists no labels', () => {
        const result = run({
          runners: { 'stand-deploy': { active: true, listeners: 1 } },
          diskPercent: 40,
          github: {
            runners: [deployRunner()],
            queuedJobs: [{ runId: 331, minutesAgo: 20, labels: [] }],
          },
        });
        assert.deepEqual(restarts(result.calls), []);
        assert.deepEqual(warningsMentioning(result.calls, 331), []);
      });
    });

    describe('RUNNER_STALL_MINUTES', () => {
      const queuedFor20Minutes = {
        runners: [
          {
            name: 'stand-deploy',
            status: 'online',
            busy: false,
            labels: ['self-hosted', 'squad-deploy'],
          },
        ],
        queuedJobs: [{ runId: 341, minutesAgo: 20, labels: ['self-hosted', 'squad-deploy'] }],
      };

      it('falls back to 5 minutes and warns when it is not a number', () => {
        const result = run({
          runners: { 'stand-deploy': { active: true, listeners: 1 } },
          diskPercent: 40,
          stallMinutes: 'soon',
          github: queuedFor20Minutes,
        });
        assert.deepEqual(restarts(result.calls), [
          'systemctl restart actions-runner-stand-deploy.service',
        ]);
        assert.ok(
          result.calls.some(
            (call) => call.includes('user.warning') && call.includes('RUNNER_STALL_MINUTES'),
          ),
        );
      });

      // A job queued for 3 minutes is below the default of 5, so a restart means the bad value was
      // honoured (0 or a wrapped negative number) instead of falling back.
      const queuedFor3Minutes = {
        runners: queuedFor20Minutes.runners,
        queuedJobs: [{ runId: 342, minutesAgo: 3, labels: ['self-hosted', 'squad-deploy'] }],
      };

      const rejectedValues: Array<[string, string]> = [
        ['zero', '0'],
        ['zeros only', '000'],
        ['seven digits', '1000000'],
        ['nineteen digits that wrap to a positive number past the cap', '9999999999999999999'],
        ['nineteen digits that wrap to a negative number', '9223372036854775808'],
        ['twenty digits', '99999999999999999999'],
        ['a minus sign', '-5'],
        ['a plus sign', '+5'],
        ['a decimal', '2.5'],
      ];

      for (const [label, value] of rejectedValues) {
        it(`falls back to 5 minutes and warns for ${label}`, () => {
          const result = run({
            runners: { 'stand-deploy': { active: true, listeners: 1 } },
            diskPercent: 40,
            stallMinutes: value,
            github: queuedFor3Minutes,
          });
          assert.deepEqual(restarts(result.calls), []);
          assert.ok(
            result.calls.some(
              (call) => call.includes('user.warning') && call.includes('RUNNER_STALL_MINUTES'),
            ),
          );
        });
      }

      it('still restarts after the default of 5 minutes when the value is rejected', () => {
        const result = run({
          runners: { 'stand-deploy': { active: true, listeners: 1 } },
          diskPercent: 40,
          stallMinutes: '0',
          github: queuedFor20Minutes,
        });
        assert.deepEqual(restarts(result.calls), [
          'systemctl restart actions-runner-stand-deploy.service',
        ]);
      });

      for (const [value, expectedRestarts] of [
        ['1', ['systemctl restart actions-runner-stand-deploy.service']],
        ['3', ['systemctl restart actions-runner-stand-deploy.service']],
        ['999999', []],
      ] as const) {
        it(`accepts ${value} without a warning`, () => {
          const result = run({
            runners: { 'stand-deploy': { active: true, listeners: 1 } },
            diskPercent: 40,
            stallMinutes: value,
            github: queuedFor3Minutes,
          });
          assert.ok(!result.calls.some((call) => call.includes('RUNNER_STALL_MINUTES')));
          assert.deepEqual(restarts(result.calls), expectedRestarts);
        });
      }

      it('reads a value with a leading zero as decimal', () => {
        const result = run({
          runners: { 'stand-deploy': { active: true, listeners: 1 } },
          diskPercent: 40,
          stallMinutes: '08',
          github: queuedFor20Minutes,
        });
        assert.deepEqual(restarts(result.calls), [
          'systemctl restart actions-runner-stand-deploy.service',
        ]);
      });

      it('honours a numeric value', () => {
        const result = run({
          runners: { 'stand-deploy': { active: true, listeners: 1 } },
          diskPercent: 40,
          stallMinutes: '30',
          github: queuedFor20Minutes,
        });
        assert.deepEqual(restarts(result.calls), []);
        assert.ok(!result.calls.some((call) => call.startsWith('logger')));
      });
    });

    it('never calls the GitHub API without GH_TOKEN', () => {
      const result = run({
        runners: { 'stand-deploy': { active: true, listeners: 1 } },
        diskPercent: 40,
      });
      assert.ok(!result.calls.some((call) => call.startsWith('gh ')));
    });
  });
  describe('container sweep', () => {
    const sweep = (containers: Container[], markers?: Record<string, number>) =>
      run({ runners: {}, diskPercent: 40, containers, markers });
    const dockerCalls = (calls: string[]) =>
      calls.filter((call) => /^docker (rm|stop|update|network)/.test(call));
    const testDb = (overrides: Partial<Container> = {}): Container => ({
      id: 'aaa111',
      name: 'pg281',
      image: 'postgres:18',
      startedHoursAgo: 5,
      memory: 3 * 1024 ** 3,
      ...overrides,
    });

    it('removes the containers and network of a job no runner cleaned up', () => {
      const network = 'github_network_444f2d41ee304cb8abcf5958c2a4d80c';
      const result = sweep([
        {
          id: 'job1',
          name: 'b33f_postgres',
          image: 'postgres:18-alpine',
          networks: network,
          startedHoursAgo: 13,
        },
        {
          id: 'job2',
          name: '7e5c_redis',
          image: 'redis:8-alpine',
          networks: network,
          startedHoursAgo: 13,
        },
      ]);
      assert.equal(result.status, 0, result.output);
      assert.deepEqual(dockerCalls(result.calls), [
        'docker rm -f job1',
        'docker rm -f job2',
        `docker network rm ${network}`,
      ]);
      assert.ok(
        result.calls.some(
          (call) => call.includes('user.warning') && call.includes('b33f_postgres'),
        ),
      );
    });

    it('leaves the containers of a job that is still running', () => {
      const result = sweep([
        {
          id: 'job1',
          name: 'live_postgres',
          image: 'postgres:18-alpine',
          networks: 'github_network_7b32',
          startedHoursAgo: 0.5,
        },
      ]);
      assert.deepEqual(dockerCalls(result.calls), []);
    });

    it('stops a hand-started test database with no connection for two hours and drops its marker', () => {
      const result = sweep([testDb()], { aaa111: 3 });
      assert.deepEqual(dockerCalls(result.calls), ['docker stop aaa111']);
      assert.ok(!result.markerExists('aaa111'));
    });

    it('counts the idle time from the start when it has never seen a connection', () => {
      const result = sweep([testDb({ startedHoursAgo: 14 })]);
      assert.deepEqual(dockerCalls(result.calls), ['docker stop aaa111']);
    });

    it('keeps a test database that had a connection less than two hours ago', () => {
      const result = sweep([testDb({ startedHoursAgo: 14 })], { aaa111: 1 });
      assert.deepEqual(dockerCalls(result.calls), []);
    });

    it('keeps a young test database that never had a connection', () => {
      const result = sweep([testDb({ startedHoursAgo: 0.5 })]);
      assert.deepEqual(dockerCalls(result.calls), []);
      assert.ok(result.markerExists('aaa111'));
    });

    it('refreshes the marker of a test database that has a connection', () => {
      const result = sweep([testDb({ startedHoursAgo: 14, connections: 3 })], { aaa111: 5 });
      assert.deepEqual(dockerCalls(result.calls), []);
      const second = sweep([testDb({ startedHoursAgo: 14, connections: 3 })]);
      assert.deepEqual(dockerCalls(second.calls), []);
      assert.ok(second.markerExists('aaa111'));
    });

    it('treats a container whose connections cannot be read as busy', () => {
      const result = sweep([testDb({ startedHoursAgo: 14, connections: null })], { aaa111: 5 });
      assert.deepEqual(dockerCalls(result.calls), []);
    });

    it('caps a test database that has no memory limit', () => {
      const result = sweep([testDb({ memory: 0, connections: 1 })]);
      assert.deepEqual(dockerCalls(result.calls), [
        'docker update --memory 4g --memory-swap 4g aaa111',
      ]);
    });

    it('never touches Compose containers or other images', () => {
      const result = sweep([
        testDb({
          id: 'stand',
          name: 'squad-admin-panel-postgres-1',
          project: 'squad-admin-panel',
          memory: 0,
          startedHoursAgo: 300,
        }),
        testDb({
          id: 'bots',
          name: 'bots-postgres',
          project: 'bots-infra',
          memory: 0,
          startedHoursAgo: 3000,
        }),
        testDb({
          id: 'vpn',
          name: 'amnezia-xray',
          image: 'amnezia-xray',
          memory: 0,
          startedHoursAgo: 3000,
        }),
        testDb({
          id: 'pgx',
          name: 'postgres-exporter',
          image: 'prometheuscommunity/postgres-exporter',
          startedHoursAgo: 300,
        }),
      ]);
      assert.equal(result.status, 0, result.output);
      assert.deepEqual(dockerCalls(result.calls), []);
    });

    it('drops the markers of containers that are gone', () => {
      const result = sweep([], { gone222: 1 });
      assert.ok(!result.markerExists('gone222'));
    });
  });
});
