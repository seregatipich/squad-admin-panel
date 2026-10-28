# Remediation progress log

Append-only. One entry per event: date, task, files touched, commands, result, next step. Handoffs between sessions go through this file ([plan.md](plan.md) section 3.2). Never edit or delete an earlier entry; correct it with a new one.

## 2026-10-28 — launch (H01, H02)

- **Event:** the remediation programme is launched from [plan.md](plan.md) (version 3, baseline `dev` = `33d6699c6`) with the findings catalogue [findings.md](findings.md).
- **Pre-flight (plan.md section 2), recorded in the `preflight` block of [tasks.json](tasks.json):** P1, P2, P3a–P3e, P4, P5, P7 and P8 take their defaults, source: owner message 2026-10-28 «Полностью в рабочем состоянии безотлагательно». P6 is unset: no budget ceiling, cost is reported per stage. The production steps P2, P3b–P3e and P8 are confirmed with the owner when they are reached.
- **Files:** `plan.md` and `findings.md` copied verbatim from the planning session; `tasks.json` seeded with every milestone and subtask of plan.md section 6 as `todo`, with the finding ids each closes in `sources`; `tasks.schema.json`; `metrics.csv` (header only); `briefs/`; the state CLI `scripts/remediation/state.ts` and its test `scripts/remediation-state.test.ts`.
- **Commands:** `pnpm exec tsx scripts/remediation/state.ts <command>` (run it without a command for the list). `node scripts/remediation/state.ts <command>` works too on Node 26, which strips the types itself, but prints a `MODULE_TYPELESS_PACKAGE_JSON` warning because the root `package.json` has no `"type": "module"`. Every write goes through the repository's Biome, so `pnpm install` must have run. Tests: `pnpm exec tsx --test scripts/remediation-state.test.ts`.
- **Next step:** the orchestrator reviews and merges H01/H02, then `state.ts next`.

## 2026-10-28 — Stage H batch 1 merged and promoted (41a45cf0d)

- Merged into `dev` and promoted: H01/H02 (`chore/remediation-state`), H04 (`chore/quality-ratchet`), H05 (`chore/protect-tests-hook`), H06 (`chore/remediation-agents`), H07 (`docs/ci-flake-baseline`), plus discovery fix `fix/prepush-api-db-step`.
- Evidence: stand deploy 40717284198 green; master ci 40717313883 green; `verify-done.sh --wait` PASSED at 41a45cf0d.
- Quality baseline (H04): cycles 1 (runtime), unused exports 65, unused deps 1 (`apps/api` `undici`), functions > 15: 315 (181 backend + 134 web), duplication 1.01 %, files > 400 lines 96, explicit `any` 0.
- Executor context (H06): ≈12.8–14.5K tokens of auto-loaded rules + prompt + brief; first real request of a general-purpose Sonnet agent was 32.9K input tokens; proposal `omitClaudeMd: true` for the executor is decided in the H08 pilot.
- Flake baseline (H07): last 20 master ci runs — 8 success, 5 failure, 7 cancelled; 1 flaky (rcon journal rollup, fixed in a30085af7), 4 real.

### Discoveries fixed in this batch
- D-001: H04 and H05 test fixtures ran `git` with inherited `GIT_*`; under the pre-push hook fixture commands would write into the repository being pushed. Fixed with `cleanEnv` and regression tests (1af6c3a3f, 04e9b3317). Shared `.git/config` checked: unchanged.
- D-002: `scripts/pre-push-checklist.sh` reported "api DB-backed tests — no database" when a database was up and no api test file changed (any root manifest change). Fixed with a regression test (504034583).
- D-003: a whole-tree Biome `nursery/noImportCycles` run held ~9.1 GB for 28+ minutes, pushed the T3 agents slice over `memory.high` and timed out the production-guard hook for every session. Plan rule added (memory budget, ≤ 3 agents, capped heavy commands); the ratchet uses knip for cycles.

### Lessons
- Fresh worktrees need `pnpm install --frozen-lockfile --prefer-offline` and `pnpm turbo run build --filter='./packages/*'` before the pre-push checklist (script tests import built `dist/`).

## 2026-10-28 — Pilot H08 and stage B wave 1

- Pilot merged and promoted at 8c398b3f7 (deploy 40725589512, ci 40725603488 green on attempt 2): T04 (#308), T01.1, T14.1 done. First-pass yield of Sonnet 5.5 low executors: 3/3 correct; one BLOCKED was a brief defect. Decision: executors stay on low; brief checklist gained "grep checks must be satisfiable inside allowed_paths".
- Wave 1 (T01.2, T01.3, T02.1, T02.2): all passed verify-task and review; T02.2 needed a second round (the brief wrongly deleted a test that also covered the live settings route and the system-rule guard — restored minus the two tick cases).
- New subtask T02.5 (role_expiring consumers) and T05 extended (seeded system rule, its alert_events, CHECK value, the 409 system_rule_immutable mechanism) after the T02.2 review.
- D-002 (flake, issue #312): the install-ci-runner test's sha256sum shim exited without reading stdin; under pipefail `echo` got SIGPIPE → bogus "checksum mismatch". Fixed with a deterministic regression test (branch fix/install-ci-runner-test-flake).
- D-001 (verify-task gate 9 needs a test database for api/workers) open; the orchestrator supplies one meanwhile.
