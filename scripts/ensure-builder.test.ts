import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import {
  copyScript,
  executable,
  loggingShim,
  REPOSITORY_ROOT,
  run,
  shimDirectory,
  temporaryRoot,
} from './test-helpers/ops.ts';

/**
 * Runs ensure-builder.sh against a `docker` shim. `running` is whether
 * `docker buildx inspect --bootstrap` finds the builder already running.
 */
function ensureBuilder(running: boolean, env: NodeJS.ProcessEnv = {}) {
  const { root, script } = copyScript('infrastructure/operations/ensure-builder.sh');
  mkdirSync(path.join(root, 'infrastructure/docker'), { recursive: true });
  copyFileSync(
    path.join(REPOSITORY_ROOT, 'infrastructure/docker/buildkitd.toml'),
    path.join(root, 'infrastructure/docker/buildkitd.toml'),
  );
  const shims = shimDirectory();
  const log = path.join(temporaryRoot('squad-ensure-builder-log'), 'calls');
  writeFileSync(log, '');
  loggingShim(shims, 'docker', `[[ "$2" == inspect && ${running} == false ]] && exit 1\nexit 0`);
  const result = run('bash', [script], {
    env: { PATH: `${shims}:${process.env.PATH}`, OPS_LOG: log, ...env },
  });
  const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
  return { result, calls, root };
}

describe('ensure-builder.sh', () => {
  it('leaves a running builder alone', () => {
    const { result, calls } = ensureBuilder(true);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(calls, ['docker|buildx|inspect|stand-build|--bootstrap']);
  });

  it('creates the builder with a CPU, memory and parallelism bound when it is missing', () => {
    const { result, calls, root } = ensureBuilder(false);
    assert.equal(result.status, 0, result.stderr);
    const create = calls.find((call) => call.startsWith('docker|buildx|create'));
    assert.ok(create, calls.join('\n'));
    assert.match(create, /\|--name\|stand-build\|--driver\|docker-container\|/u);
    assert.match(create, /moby\/buildkit:v[\d.]+@sha256:[0-9a-f]{64}/u);
    assert.match(create, /memory=5g,memory-swap=5g,cpu-period=100000,cpu-quota=400000/u);
    assert.match(create, /restart-policy=unless-stopped/u);
    assert.ok(
      create.endsWith(
        `|--buildkitd-config|${root}/infrastructure/docker/buildkitd.toml|--bootstrap`,
      ),
      create,
    );
    assert.ok(
      calls.indexOf('docker|buildx|rm|stand-build') < calls.indexOf(create),
      'a stale record is removed before the create',
    );
  });

  it('takes the name, cores and memory from the environment', () => {
    const { calls } = ensureBuilder(false, {
      BUILDER_NAME: 'bounded',
      BUILDER_CPUS: '2',
      BUILDER_MEMORY: '3g',
    });
    const create = calls.find((call) => call.startsWith('docker|buildx|create'));
    assert.match(create ?? '', /\|--name\|bounded\|/u);
    assert.match(create ?? '', /memory=3g,memory-swap=3g,cpu-period=100000,cpu-quota=200000/u);
  });

  it('keeps a layer cache of gigabytes: gckeepstorage carries a unit, a bare number is bytes', () => {
    const config = readFileSync(
      path.join(REPOSITORY_ROOT, 'infrastructure/docker/buildkitd.toml'),
      'utf8',
    );
    assert.match(config, /^\s*gckeepstorage = "\d+GB"$/mu);
  });

  it('fails when the builder cannot be created', () => {
    const { root, script } = copyScript('infrastructure/operations/ensure-builder.sh');
    mkdirSync(path.join(root, 'infrastructure/docker'), { recursive: true });
    writeFileSync(path.join(root, 'infrastructure/docker/buildkitd.toml'), '');
    const shims = shimDirectory();
    executable(path.join(shims, 'docker'), 'exit 1');
    const result = run('bash', [script], { env: { PATH: `${shims}:${process.env.PATH}` } });
    assert.notEqual(result.status, 0);
  });
});

describe('image builds on the stand host', () => {
  interface Step {
    name?: string;
    run?: string;
    env?: Record<string, string>;
  }
  const stepsOf = (workflow: string, jobName: string) =>
    (
      parse(readFileSync(path.join(REPOSITORY_ROOT, `.github/workflows/${workflow}`), 'utf8')) as {
        jobs: Record<string, { steps: Step[] }>;
      }
    ).jobs[jobName]?.steps ?? [];

  for (const [workflow, jobName, build] of [
    ['deploy.yml', 'deploy', 'Build the release images'],
    ['ci.yml', 'checks', 'Build the images'],
  ] as const) {
    it(`${workflow} builds on the bounded builder, ensured right before the build`, () => {
      const steps = stepsOf(workflow, jobName);
      const buildIndex = steps.findIndex((step) => step.name === build);
      assert.notEqual(buildIndex, -1);
      assert.equal(steps[buildIndex]?.env?.BUILDX_BUILDER, 'stand-build');
      assert.match(steps[buildIndex]?.run ?? '', /^docker buildx bake .* --load /u);
      assert.equal(steps[buildIndex - 1]?.run, 'bash infrastructure/operations/ensure-builder.sh');
    });
  }
});
