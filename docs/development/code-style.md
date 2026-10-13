# Code style

Formatting, naming, and structural conventions enforced by the project toolchain. Most rules are automatically verified by Biome and TypeScript; this document explains the intent behind each rule so contributors can apply them to cases the tools cannot catch.

## Formatter (Biome)

Config: `biome.json` at the repo root.

| Setting | Value |
|---|---|
| Indent | 2 spaces |
| Line width | 100 characters |
| Line endings | LF |
| Quote style (JS/TS) | Single quotes |
| Semicolons | Always |
| Trailing commas | All (function args, objects, arrays) |
| Arrow parens | Always |
| JSON trailing commas | None |
| CSS quotes | Double |

Run formatter + linter together:

```bash
pnpm exec biome check --write .
# aliased as:
pnpm lint:fix
```

Biome is a pre-commit blocker. Do not commit files with Biome errors.

Excluded paths: `node_modules/`, `dist/`, `.next/`, `.turbo/`, `coverage/`, `packages/db/drizzle/` (generated SQL), `apps/web/src/styles/`.

## Linter rules (Biome)

All `recommended` rules are enabled, plus:

| Rule | Severity | Effect |
|---|---|---|
| `correctness/noUnusedImports` | error | Unused imports are removed immediately. |
| `correctness/noUnusedVariables` | error | Dead variables must be removed, not commented out. |
| `style/useConst` | error | `let` is only valid when the binding is reassigned. |
| `style/useTemplate` | error | String concatenation with `+` is replaced by template literals. |
| `style/useImportType` | error | Type-only imports use `import type`. |
| `suspicious/noExplicitAny` | error | `any` is forbidden. Use `unknown` + type guard, or a specific type. |
| `suspicious/noEvolvingTypes` | error (off in test files) | `const x = []` and `let x = null` must carry an explicit type instead of evolving with later pushes or assignments. |
| `style/noNonNullAssertion` | warn (off in test files) | `!` postfix operator. Prefer a null check; where the guarantee comes from elsewhere, add a `biome-ignore` with the reason. Warnings fail every Biome run (`--error-on-warnings`: the hook, the pre-push checklist and `ci`), so none may remain. |
| `correctness/useExhaustiveDependencies` | warn | React hook dependency arrays must be exhaustive. |

The `next` and `react` Biome domains are enabled explicitly in `biome.json` (`useHookAtTopLevel` is off). Biome only auto-detects domains from `package.json` files it scans. `experimentalScannerIgnores` matches whole path components against the absolute path (in Biome 2.2 it cannot be anchored to the project root), so listing `.claude` there would also hide a checkout under `.claude/worktrees/` from the scanner and silently skip rules such as `noImgElement` and `useUniqueElementIds` that `ci` enforces. `.claude` is therefore left out of `experimentalScannerIgnores` and excluded only through `!**/.claude` in `files.includes`, which is relative to the config directory. Keep the explicit domains and do not add `.claude` back to the scanner ignores, so a worktree and `ci` agree.

## TypeScript

The strict compiler config is defined in `packages/tsconfig.base.json`. Key rules beyond `strict: true`:

- `noUncheckedIndexedAccess`: `arr[i]` returns `T | undefined`. Always check before use.
- `noUnusedLocals` / `noUnusedParameters`: unused identifiers are compile errors.
- `noImplicitOverride`: a method that overrides a base-class member needs `override` (also set in `apps/web/tsconfig.json`, which does not extend the base).
- `verbatimModuleSyntax`: write `import type { Foo }` when Foo is only used as a type.
- `exactOptionalPropertyTypes`: `false` in the base, `true` per package. An optional property (`x?: T`) then rejects an explicit `undefined`; write `x?: T | undefined` where callers pass a possibly-undefined value.

Worker test code is type-checked as well: every worker has a `tsconfig.test.json` (see [testing.md](testing.md)).

### `exactOptionalPropertyTypes` status

Enabled (the package's `tsconfig.json` sets `"exactOptionalPropertyTypes": true`; test files are checked with it too): `@squad/db`, `@squad/diag`, `@squad/shared-types`, `@squad/shared-config`, `@squad/steam-api`, `@squad/chat-ingest`, `@squad/bridge-client`, `@squad/worker-kit` and every worker except the two below (the workers inherit it from `apps/workers/tsconfig.base.json`).

Remaining debt, left at an explicit `false` — errors the flag would add (`tsc --exactOptionalPropertyTypes`, `src` and tests together):

| Project | Errors | Where `false` lives |
|---|---|---|
| `@squad/api` | 109 | `apps/api/tsconfig.json` |
| `@squad/web` | 75 | not set (`apps/web/tsconfig.json` does not extend the base) |
| `@squad/worker-rcon` | 22 | `apps/workers/src/rcon/tsconfig.json`, `tsconfig.test.json` |
| `@squad/worker-log-ingest` | 12 | `apps/workers/src/log-ingest/tsconfig.json`, `tsconfig.test.json` |

Remove the `false` override and fix what the flag reports to retire an entry; widen the optional property to `x?: T | undefined` when a caller legitimately passes `undefined`, or build the object without the key.

Type errors are blockers — treat them the same as failing tests.

## Type-aware lint (typescript-eslint)

Biome 2.2 cannot replace this check: its type-aware nursery rules report nothing for the defects below, because it has no type checker. `pnpm lint:types` runs typescript-eslint with `parserOptions.projectService` over `src` of `apps/api`, `apps/web`, `apps/workers/*` and `packages/*` (four packages in parallel, each against its own `tsconfig.json`; test files are skipped). It needs the packages' declaration output, so run `pnpm turbo run typecheck` (which builds them) once first. The config is [`eslint.config.mjs`](../../eslint.config.mjs) and enables only these rules, all at `error`:

| Rule | Catches |
|---|---|
| `no-floating-promises` (`ignoreVoid`) | A promise nobody awaits or catches: a rejection becomes an unhandled rejection that crashes a worker. Write `void fn()` only when the callee cannot reject. |
| `no-misused-promises` (JSX attributes exempt; callback arguments also exempt in `apps/web`) | An async function passed where a void callback is expected (timers, event emitters): its rejection is never observed. Catch inside the callback. The web is exempt for arguments because a rejection in a browser timer is only logged, it does not end a process. |
| `switch-exhaustiveness-check` | A `switch` over a union that misses a member (a log source dropped from the support bundle). A `default` that merely ignores new members does not count: list the members, or end with `const unhandled: never = value` so a new member fails typecheck. Where a `default` fallback is deliberate, disable the rule on that line with a reason. |
| `await-thenable`, `only-throw-error`, `prefer-promise-reject-errors`, `no-for-in-array` | Awaiting or throwing a non-promise or non-`Error`, rejecting with a non-`Error`, `for...in` over an array. |
| `no-unnecessary-type-assertion` | A cast or `!` that changes nothing; it hides the day the type stops matching. `pnpm exec eslint --fix` removes them. |
| `no-unsafe-assignment`, `-member-access`, `-call`, `-return`, `-argument` | `any` leaking out of `JSON.parse`, untyped modules and `Array(n)`. Parse into `unknown` and narrow with a guard (web: `@/lib/json-guards`), or type the source (`new Array<number>(n)`). |

`no-unnecessary-condition`, `consistent-return`, `require-await` and `no-confusing-void-expression` are deliberately off: they are noisy and found no defect when the codebase was audited. A `// eslint-disable-next-line` needs the rule name and a reason, and an unused disable directive is itself an error. Interfaces whose members are handed around unbound (`ProgressGate.shouldPublish`, a `deps.syncOne` callback) declare them as properties (`name: () => void`) rather than methods, so the call keeps working whatever `this` it gets. CI runs the gate as a step of the `lint` job; see [ci.md](ci.md#type-aware-lint).

## Go (bridge only)

- `gofmt -s` formatting is enforced by the pre-commit hook.
- `go vet ./...` must pass before committing.
- All exported functions, types, and constants have doc comments.
- Error wrapping uses `fmt.Errorf("context: %w", err)`.
- CGO is disabled (`CGO_ENABLED=0`). The binary must be statically linked.

## Naming

### TypeScript / JavaScript

| Construct | Convention | Example |
|---|---|---|
| Variables, functions | camelCase | `loadUserPermissions`, `sessionId` |
| Classes, interfaces, types | PascalCase | `BridgeClient`, `EventEnvelope` |
| Constants | camelCase or SCREAMING_SNAKE for module-level singletons | `PANEL_LOGS_STREAM`, `permissionKeys` |
| React components | PascalCase | `RoleColorDot`, `MetricHistoryModal` |
| Files (TS/TSX) | kebab-case | `server-configs.ts`, `RoleEditor.tsx` |
| Boolean flags | Yes/no question: `is*`, `has*`, `should*`, `can*` | `isSystemRole`, `hasAccess`, `shouldRetry` |
| Iterators | Singular of collection | `for (const server of servers)` |

Avoid generic names: `data`, `item`, `value`, `temp`, `res`, `obj`, `result`. Name the domain concept.

### Go

Follow standard Go naming. Acronyms are all-caps: `RCON`, `RPC`, `URL`, `ID`, `API`.

## Comments

Do not add comments unless the code genuinely cannot carry the context.

Prohibited:
- Inline `// explains what the next line does`
- Block comments restating function signatures
- `// TODO` without a ticket reference
- `// FIXME` without an active fix in progress
- Commented-out code

Use descriptive names to eliminate the need for comments. If a function's behavior is surprising, rename it or extract a helper with a name that makes the behavior obvious.

Exception: complex algorithmic code (Myers diff walk in `apps/api/src/lib/blame.ts`, Valve RCON framing in `apps/workers/src/rcon/protocol.ts`) may have a brief reference to the algorithm name.

## Control flow

Prefer guard clauses over nested if/else:

```typescript
// preferred
if (!req.session) return reply.code(401).send({ error: 'Unauthorized' });
if (!hasPermission) return reply.code(403).send({ error: 'Forbidden' });
// ... main logic
```

```typescript
// avoid
if (req.session) {
  if (hasPermission) {
    // ... main logic
  } else {
    return reply.code(403).send({ error: 'Forbidden' });
  }
} else {
  return reply.code(401).send({ error: 'Unauthorized' });
}
```

## Imports

Order within a file:

1. Node standard library (`node:fs`, `node:path`, `node:crypto`).
2. Third-party packages (`fastify`, `zod`, `drizzle-orm`).
3. Workspace packages (`@squad/db`, `@squad/shared-config`).
4. Local relative imports (`../lib/blame.js`, `./schema.js`).

Biome enforces `noUnusedImports` — remove unused imports immediately. The `useImportType` rule enforces `import type` for type-only imports.

## File organisation

- One clear responsibility per file. If a file grows beyond a single clear purpose, split it.
- Test files live next to the code they test (unit) or in `apps/api/test/` (integration/e2e).
- Route files are named after the resource: `servers.ts`, `server-configs.ts`, `players.ts`.
- Plugin files are named after what they decorate: `bridge.ts`, `auth.ts`, `status-reconciler.ts`.

## Error messages

Error messages must be precise and technical:

- Bad: `"Something went wrong"`
- Good: `"Database transaction failed: constraint violation on players.role_id"`

HTTP error responses use `{ error: string }`. WebSocket protocol errors use the `ProtocolError` type from `packages/shared-types`.

## Dead code

Remove dead code immediately. Do not leave:
- Commented-out function bodies.
- Unused exports that are not consumed anywhere.
- Feature flags that are always true/false.
- Fallback paths for cases that cannot occur given the current schema.

## YAGNI

Do not add features, options, helpers, or abstractions that are not required by the current task. Three similar lines of code is better than a premature abstraction. Design for the current requirement, not a hypothetical future extension.

## See also

- [`biome.json`](../../biome.json) — authoritative formatter + linter config.
- [`packages/tsconfig.base.json`](../../packages/tsconfig.base.json) — TypeScript strict flags.
- [`lefthook.yml`](../../lefthook.yml) — pre-commit hook definitions.
- [`docs/development/conventions.md`](./conventions.md) — structural and workflow conventions.
