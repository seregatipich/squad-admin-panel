import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const HOST_DIRECTORY = path.resolve(
  path.dirname(process.argv[1] ?? process.cwd()),
  '../infrastructure/host',
);
const read = (file: string) => readFileSync(path.join(HOST_DIRECTORY, file), 'utf8');

describe('infrastructure/host (stand host tuning, docs/development/ci.md#host-tuning)', () => {
  it('puts compressed RAM swap ahead of the swap file', () => {
    const unit = read('zram-swap.service');
    assert.match(unit, /echo zstd > \/sys\/block\/zram0\/comp_algorithm/);
    assert.match(unit, /echo 4G > \/sys\/block\/zram0\/disksize/);
    assert.match(unit, /swapon -p 100 \/dev\/zram0/);
    assert.match(unit, /^Type=oneshot$/m);
    assert.match(unit, /^RemainAfterExit=yes$/m);
    assert.match(unit, /^WantedBy=multi-user.target$/m);
  });

  it('tunes the kernel for in-memory swap', () => {
    const sysctl = read('99-zram.conf');
    assert.match(sysctl, /^vm\.swappiness = 100$/m);
    assert.match(sysctl, /^vm\.page-cluster = 0$/m);
    assert.match(sysctl, /^vm\.watermark_boost_factor = 0$/m);
  });

  it('runs the cores at full clock and restores the default on stop', () => {
    const unit = read('cpu-epp-performance.service');
    assert.match(unit, /ExecStart=.*echo performance > /);
    assert.match(unit, /ExecStop=.*echo balance_performance > /);
  });

  it('allows turbo but caps it, and restores the firmware default on stop', () => {
    const unit = read('cpu-epp-performance.service');
    assert.match(unit, /ExecStart=.*echo 0 > \/sys\/devices\/system\/cpu\/intel_pstate\/no_turbo/);
    assert.match(
      unit,
      /ExecStart=.*echo 78 > \/sys\/devices\/system\/cpu\/intel_pstate\/max_perf_pct/,
    );
    assert.match(
      unit,
      /ExecStop=.*echo 100 > \/sys\/devices\/system\/cpu\/intel_pstate\/max_perf_pct/,
    );
    assert.match(unit, /ExecStop=.*echo 1 > \/sys\/devices\/system\/cpu\/intel_pstate\/no_turbo/);
    assert.match(unit, /^WantedBy=multi-user.target$/m);
  });

  it('bounds the journal', () => {
    const journald = read('journald-size-cap.conf');
    assert.match(journald, /^\[Journal\]$/m);
    assert.match(journald, /^SystemMaxUse=500M$/m);
    assert.match(journald, /^RuntimeMaxUse=100M$/m);
  });
});
