# CI flake baseline

Measured 2026-10-28 from the last 20 completed `ci` runs on `master` (`gh run list --workflow ci.yml --branch master`, logs via `gh run view <id> --log-failed`). Nothing was rerun, cancelled or dispatched to produce this.

## Runs

| Run id | Head SHA | Conclusion | Failed jobs |
|---|---|---|---|
| 40689179013 | 33d6699c6 | success | |
| 40665152733 | b3cf0b7a9 | success | |
| 40626495145 | 5ec285406 | success | |
| 40624230687 | e4a6ed8b5 | failure | test |
| 40621593704 | 9c2c0f119 | success | |
| 40620240790 | 16266edfb | failure | test |
| 40620113905 | 64bc3d118 | cancelled | |
| 40617055206 | 87ab6dfcc | success | |
| 40615262449 | 4a01f5718 | cancelled | |
| 40613224659 | 130cfc9d1 | failure | test |
| 40612565584 | c29c48571 | cancelled | |
| 40610395899 | 0d4a40f92 | cancelled | |
| 40610083627 | 65630d560 | cancelled | |
| 40604549037 | eb7c1e510 | failure | test |
| 40601440384 | c1a8ed095 | failure | test |
| 40597590122 | 3f1b739d0 | success | |
| 40597011494 | 0cd9d4e9e | success | |
| 40595397321 | 7f9bd79c1 | success | |
| 40594684488 | 5d4fbc023 | cancelled | |
| 40559494317 | 36e807893 | success | |

Totals: 20 runs, 8 success, 5 failure, 7 cancelled (superseded by a newer push). All 5 failures are in the `test` job, step "Run every test suite with coverage".

## Failures and classification

Rule: a failure is flaky when the same code passes without a change to the failing area. No run was rerun, so a pass on the next push is only counted when the intervening commits did not touch the failing area; here every failure was followed by a commit that fixed the failing area itself, so none qualifies as "failed and then passed with no relevant code change".

| Run | Failing test or gate | Cause | Follow-up | Class |
|---|---|---|---|---|
| 40624230687 | `apps/workers/test/rcon/journal.integration.test.ts` > "writes the polls as per-minute rollups whose counts equal what the game received": `AssertionError: expected 6 to be 7` | the test read the journal before every rollup and the first-poll row were written (timing race) | `a30085af7` changed the test to wait for them; next master run passed | flaky (test race, fixed in the test) |
| 40620240790 | `test/test-isolation.regression.test.ts` > "no test mutates players/roles/panel_meta without test-id filter" | a test mutated shared tables without a `steamId64` filter | `cdf4c5106` scoped the cleanup | real |
| 40613224659 | no test failed; coverage below 100 % in `@squad/worker-kit` (lines 99.73, functions 98.9, statements 99.76) | uncovered delivery-count hold branch | `58ddec591` added the test | real |
| 40604549037 | no test failed; coverage below 100 % in `@squad/shared-config` (`pg-errors.ts` lines 118-120) | uncovered pg-errors helpers | `9126e97ea` added the tests (#217) | real |
| 40601440384 | no test failed; branch coverage 99.07 % in `@squad/shared-types` | uncovered rcon-journal branches | `c1ab994b7` added the tests (#185) | real |

Summary: 5 failed runs, 1 flaky, 4 real. Runs that failed and then passed with no relevant code change: 0 of 5. The one flaky run needed a test-only fix because the race was in the test itself.

## Per-test count

| Test | Failures in the 20 runs | Class |
|---|---|---|
| `apps/workers/test/rcon/journal.integration.test.ts` > writes the polls as per-minute rollups ... | 1 | flaky |
| `test/test-isolation.regression.test.ts` > no test mutates players/roles/panel_meta without test-id filter | 1 | real |

Three failures name no test: they are the 100 % coverage gate failing after a merge added code without tests.

## Caveats

* Only the `test` job's logs were needed; all five logs were still available.
* 7 of 20 runs were cancelled by newer pushes and say nothing about flakiness.
* The load-dependent flakes tracked in #211 (clan disband cooldown test, 60 s vitest worker stalls) did not appear in this window; 20 runs is a small sample, so absence is not proof.

## Quarantine rule

* Only the orchestrator quarantines a test. An executor never skips, disables, retries or loosens a test to get green; a red `ci` is fixed forward or reported.
* A test counts as flaky only with evidence: the same SHA passes on rerun, or the next push passes without touching the failing area (as in the table above).
* Quarantining a test requires an issue filed with the repository's `github-issues` skill (name, failing log excerpt, suspected cause, fix) and a fix task in the remediation discovery queue. The quarantine ends when that task is merged and `ci` is green on `master`.
* A coverage-gate or isolation-guard failure is real, never flaky: the missing tests or the unscoped mutation are fixed.
