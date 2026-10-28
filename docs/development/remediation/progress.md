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

## 2026-10-28 — Stage B wave 2 and harness fixes H09

- Wave 1 closed: promoted at 3417aa050, ci 40733537074 and deploy 40733521786 green; T01.2, T01.3, T02.1, T02.2 done.
- Wave 2 (Sonnet 5.5 low): T01.4 (tag protection, no-DDL migration 0175), T02.3 (role-expiry settings route/page/types), T02.5 (role_expiring consumers). First-pass yield 3/3; reviews approved (strong model for T01.4 migration and T02.5 live-bus gating, Sonnet medium for T02.3). Orchestrator fix-ups: clan row field duplication in `lib/clans/common.ts` (ratchet), journal newline, two unused nav dictionary keys, a stale api.md heading. T01.5 (docs, comments, test fixture names) done by the orchestrator.
- Brief defects (mine): grep checks in done_when matched lines the brief's own new tests must contain (T01.4, T02.3), one wait anchor matched two elements (T01.4), T02.3 exceptions missed a deleted helper test. Checklist rule kept: run every grep check on origin/dev against allowed_paths and the new tests.
- Discoveries: D-003 (glob matcher read `[id]` as a character class) fixed as H09.2; D-001 (verify-task provisions its own DB) done as H09.1 — its first version leaked 3 GB Postgres containers from two CLI tests (caught by review, removed, tests now pin DATABASE_URL); gate 6 now counts moved lines once (H09.3). Budget overrides need a `budget: <reason>` note (H09.1 80, H09.3 60). D-002 closed.
- Review notes routed: T05 (stale alert-rules comment, vacuous role-alert half of a session-forced-logout case), T02.4 (scheduled-removal list), T01.5 (done).
- T03 reference map gathered (79 production files, 74 test files, 17 docs); decisions: `can_handle_reports` goes with the module; `sendRconCommand`, `RconEnqueue`, `ChatRedis`, `chatSenderIdentity` move to a neutral module for the kept `chat_keyword` path; `moderation_actions.report_id` and the `player_report` Discord CHECK value go in T05.
- Wave 2 + H09.1–H09.3 promoted at 4d482278b: ci 40743373493 green, deploy 40743277764 (cfcc557de) green, `verify-done.sh --wait` PASSED. Stand check: `GET /api/v1/settings/role-expiry` and `/settings/clan-guard` → 404 while `/settings/alt-detection` → 401 (route exists, needs a session).
- D-005 found while verifying (verify-done fell back to an older green deploy while the ancestor's deploy was still running); fixed as H09.4.
- Stage B T03 wave A (Sonnet medium): T03.2 (log-ingest chat commands and chat reports; T03.1 folded in), T03.4 (reports API), T03.5 (reports web), plus T02.4 (role-expiry schema retire, 0176). Reviews: T03.4 changes requested (stale api.md lines, dead `'report'` source, dead exports) and fixed by the executor; T03.2 dead deps/setup and an uncovered catch path fixed; T03.5 approved. Removal tasks get recorded file budgets (comment edits span many files).
- The pg-verify container was reaped by runner-maintenance mid-run; verification now uses H09.1's self-provisioned pair, removed after each run.
- T03 wave A + T02.4 + H09.4 + #308 acceptance tests promoted at 454319d72: ci 40750800601 green, deploy 40750742967 (8ebae4105) green, `verify-done.sh --wait` PASSED (with H09.4's ancestor wait).
- T03 wave B (T03.3 settings fields, T03.6 report events, T03.8 role flag): T03.3 blocked on the strict PUT schema → decision: keep the two keys accepted-and-ignored until T05; T03.6 review found the seeded `player_report` template still listed → templates list filtered to live types; T03.8 left a duplicated flag block → one `flagColumns` object. D-006 (empty settings PUT → 500) found and fixed in T03.3. The T03.6 executor kept firing stale background-timer notifications and was stopped.
- Stage B wave B and T01.6 promoted at 10d7a170f: ci 40761707928, deploy 40761697043, `verify-done.sh --wait` PASSED. #312 closed with completion evidence; #308 has four of five criteria ticked and a close-out status: criterion 3 ("git grep on the fix commit returns nothing") matched only the generated ratchet baseline on 2d403fefa and needs the owner's wording decision.
- T03.9 (no-DDL 0177 retiring the reports/chat-command tables and columns), T03.10 (leftover mentions), T03.11 (#314: the player evidence card restored so stored media stays reachable), H09.5 (gate 9 ignores per-glob threshold-only Vitest failures) merged at c8e91622a. Review findings fixed: retention coverage restored twice (batch loop, configured window), parity allowlist for the retired index, timecode wording in the api-tokens README.
- Discoveries this checkpoint: D-007 (audit snapshot race, closed by T01.6), D-008 (#314, fixed by T03.11), D-009 (gate 9 per-glob thresholds, fixed by H09.5), D-010 (React duplicate-key warning on the player page, open).
- Stage B checkpoint (ratchet --report at c8e91622a): import cycles 1, unused exports 63, unused dependencies 1, functions above complexity 15: 302, duplicated blocks 104 (0.95 %), files above 400 lines 91, explicit any 0. First-pass yield of executors this stage: 9 of 13 subtasks needed a second round, every one of them for gaps the verifier or reviewer caught (coverage of kept behaviour, a schema allowlist, a strict PUT schema), none for wrong code.
- R1 check exceptions (documented, not leftovers): applied-migration tests under `packages/db/test/` and the history entries in `docs/operations/migrations.md` name the removed tables; the accepted-and-ignored PUT keys and the optional `report_id` stay one release (T05 removes them).
- Red master ci 40767768811 on 3ab477b7c (D-012: gate 9's own test parsed Vitest output that is coloured on the runners but plain in agent shells) fixed forward with H09.6; promoted with Y1.1 (D-010) and Y5.1 (D-011) at 96c3e8ee8: ci 40771983043 and deploy 40771975552 green, `verify-done.sh --wait` PASSED. #314 stand check passed (card shown, link minted, synthetic PNG uploaded and listed, cleaned up). Stage B done except T05 (push-2 drops, after the first stage C deploy).
