import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const SCRIPT = path.resolve(path.dirname(process.argv[1] ?? process.cwd()), 'heavy-slot.sh');
const directories: string[] = [];

after(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

function slotDirectory() {
  const directory = mkdtempSync(path.join(tmpdir(), 'heavy-slot-'));
  directories.push(directory);
  return directory;
}

function heavySlot(directory: string, env: Record<string, string>, command: string[]) {
  return spawnSync('bash', [SCRIPT, ...command], {
    encoding: 'utf8',
    env: { ...process.env, HEAVY_SLOT_DIR: directory, ...env },
  });
}

/** Starts a long command in a slot and resolves once it holds the slot. */
async function holdSlot(directory: string, env: Record<string, string>, seconds: number) {
  const child = spawn('bash', [SCRIPT, 'sleep', String(seconds)], {
    env: { ...process.env, HEAVY_SLOT_DIR: directory, ...env },
    stdio: 'ignore',
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  return child;
}

describe('heavy-slot.sh', () => {
  it("runs the command and returns the command's exit status", () => {
    const directory = slotDirectory();
    assert.equal(heavySlot(directory, {}, ['true']).status, 0);
    assert.equal(heavySlot(directory, {}, ['sh', '-c', 'exit 7']).status, 7);
  });

  it('runs the command at the configured niceness on top of its own', () => {
    const own = Number(spawnSync('nice', { encoding: 'utf8' }).stdout.trim());
    const result = heavySlot(slotDirectory(), { HEAVY_SLOT_NICE: '2' }, ['nice']);
    assert.equal(Number(result.stdout.trim()), Math.min(19, own + 2));
  });

  it('refuses to start with no command', () => {
    const result = heavySlot(slotDirectory(), {}, []);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /usage/);
  });

  it('gives up after HEAVY_SLOT_WAIT when every slot is busy', async () => {
    const directory = slotDirectory();
    const holder = await holdSlot(directory, { HEAVY_SLOTS: '1' }, 20);
    try {
      const started = Date.now();
      const result = heavySlot(directory, { HEAVY_SLOTS: '1', HEAVY_SLOT_WAIT: '1' }, ['true']);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /all 1 slots are busy/);
      assert.match(result.stderr, /gave up after 1s/);
      assert.ok(Date.now() - started < 10_000);
    } finally {
      holder.kill();
    }
  });

  it('runs a second command in a free slot while the first holds the other', async () => {
    const directory = slotDirectory();
    const holder = await holdSlot(directory, { HEAVY_SLOTS: '2' }, 20);
    try {
      const result = heavySlot(directory, { HEAVY_SLOTS: '2', HEAVY_SLOT_WAIT: '1' }, ['true']);
      assert.equal(result.status, 0, result.stderr);
    } finally {
      holder.kill();
    }
  });

  it('frees the slot when the command exits', async () => {
    const directory = slotDirectory();
    const holder = await holdSlot(directory, { HEAVY_SLOTS: '1' }, 20);
    const exited = new Promise((resolve) => holder.once('exit', resolve));
    holder.kill();
    await exited;
    const result = heavySlot(directory, { HEAVY_SLOTS: '1', HEAVY_SLOT_WAIT: '1' }, ['true']);
    assert.equal(result.status, 0, result.stderr);
  });
});
