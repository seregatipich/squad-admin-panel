# Remediation progress log

Append-only. One entry per event: date, task, files touched, commands, result, next step. Handoffs between sessions go through this file ([plan.md](plan.md) section 3.2). Never edit or delete an earlier entry; correct it with a new one.

## 2026-10-28 — launch (H01, H02)

- **Event:** the remediation programme is launched from [plan.md](plan.md) (version 3, baseline `dev` = `33d6699c6`) with the findings catalogue [findings.md](findings.md).
- **Pre-flight (plan.md section 2), recorded in the `preflight` block of [tasks.json](tasks.json):** P1, P2, P3a–P3e, P4, P5, P7 and P8 take their defaults, source: owner message 2026-10-28 «Полностью в рабочем состоянии безотлагательно». P6 is unset: no budget ceiling, cost is reported per stage. The production steps P2, P3b–P3e and P8 are confirmed with the owner when they are reached.
- **Files:** `plan.md` and `findings.md` copied verbatim from the planning session; `tasks.json` seeded with every milestone and subtask of plan.md section 6 as `todo`, with the finding ids each closes in `sources`; `tasks.schema.json`; `metrics.csv` (header only); `briefs/`; the state CLI `scripts/remediation/state.ts` and its test `scripts/remediation-state.test.ts`.
- **Commands:** `pnpm exec tsx scripts/remediation/state.ts <command>` (run it without a command for the list). `node scripts/remediation/state.ts <command>` works too on Node 26, which strips the types itself, but prints a `MODULE_TYPELESS_PACKAGE_JSON` warning because the root `package.json` has no `"type": "module"`. Every write goes through the repository's Biome, so `pnpm install` must have run. Tests: `pnpm exec tsx --test scripts/remediation-state.test.ts`.
- **Next step:** the orchestrator reviews and merges H01/H02, then `state.ts next`.
