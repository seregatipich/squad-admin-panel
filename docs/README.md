# Squad Admin Panel — documentation

The web frontend of the Squad admin panel. It has no backend of its own: all data and actions go through [garnison-backend](https://github.com/deadline-squad/garnison-backend). Start with the [architecture map](architecture/map.md).

## Table of contents

### Architecture

- [**Architecture map**](architecture/map.md) — what this repository holds, how the browser reaches the backend, invariants

### Components

- [`web`](components/web/README.md) — Next.js dashboard ([design system](components/web/design-system.md), [game assets](components/web/game-assets.md), [client evidence tables](components/web/game-assets-client-evidence.md))
- [`shared-types`](components/shared-types/README.md) — types and schemas shared with the backend contract
- [`shared-config`](components/shared-config/README.md) — permission registry and constants that mirror backend rules

### Operations

- [Deployment](operations/deployment.md) — install, dev stand deploy, rollback, container topology
- [Environment variables](operations/environment-variables.md) — `.env` reference

### Development

- [Local development](development/local-development.md) — clone-to-running-app
- [Testing](development/testing.md) — unit and mocked browser tiers
- [Conventions](development/conventions.md) — monorepo layout, language choices, commit style, invariants
- [Code style](development/code-style.md) — formatting, naming, imports, Biome config
- [CI pipeline and pre-check](development/ci.md) — the `ci` workflow, self-hosted runners and trust model, promotion, pins, the pre-push checklist
- [Completion evidence](development/completion-evidence.md) — issue evidence comments and the parallel-wave handoff
- [Writing issues](development/issue-writing.md) — the issue lifecycle: the four-point analysis every issue carries, its layout, the executor brief, updating, closing, reverts and reopening
- [Why the issue rules are what they are](development/issue-rules-evidence.md) — the incident or published measurement behind each issue and executor-brief rule
- [Agent enforcement harness](development/agent-harness.md) — branch-model guards, rulesets, `verify-done.sh`
- [Solving issues in parallel](development/solve-issues-parallel.md) — `pnpm solve:issues` with Claude Managed Agents
- [Remediation programme](development/remediation/plan.md) — the 2026-10 architecture remediation plan (written when the backend still lived here; most of its findings concern code that has since moved to garnison-backend)

Design specs and plans do not live in `docs/`: they are removed once the work ships or is abandoned, and the repository history keeps them.

## Maintenance rules

`docs/` is part of the source of truth. Every change to code, configuration, or workflow must land with the matching documentation update in the same task. The policy is the "Documentation" rule in [CLAUDE.md](../.claude/CLAUDE.md#documentation); new docs are linked from the table of contents above.

When code and docs disagree, **the code wins** — but the doc must be updated to match in the same change. Never document behavior that does not exist.
