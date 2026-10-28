# Code style

Rules enforced by the toolchain, plus the intent behind them for cases the tools cannot catch. Authoritative config: [`biome.json`](../../biome.json), [`.config/tsconfig.base.json`](../../.config/tsconfig.base.json), [`.config/lefthook.yml`](../../.config/lefthook.yml). Structure and workflow: [conventions.md](conventions.md).

## Formatter and linter (Biome)

2-space indent, 100 columns, LF, single quotes, semicolons, trailing commas everywhere, arrow parens always, double quotes in CSS. `pnpm exec biome check --write .` (alias `pnpm lint:fix`) formats and lints; a Biome error blocks the commit. Excluded: `node_modules/`, `dist/`, `.next/`, `.turbo/`, `coverage/`, `packages/db/drizzle/` (generated SQL), `apps/web/src/styles/`.

All `recommended` rules apply, plus errors for `noUnusedImports`, `noUnusedVariables` (remove dead code, never comment it out), `useConst`, `useTemplate`, `useImportType`, `noExplicitAny` (use `unknown` plus a guard) and `noEvolvingTypes` (an empty `[]` or `null` initialiser carries an explicit type; off in tests). `noNonNullAssertion` and `useExhaustiveDependencies` are warnings, but Biome runs with `--error-on-warnings` (hook, pre-push, `ci`), so none may remain; a `!` that is guaranteed elsewhere gets a `biome-ignore` with the reason. The `next` and `react` domains are enabled explicitly in `biome.json` (`useHookAtTopLevel` off) because Biome only auto-detects domains from `package.json` files it scans. Do not add `.claude` to `experimentalScannerIgnores`: it matches whole path components, so it would hide a checkout under `.claude/worktrees/` and silently skip rules `ci` enforces; `.claude` is excluded only via `!**/.claude` in `files.includes`.

## TypeScript

The shared `.config/tsconfig.base.json` sets `strict` plus `noUncheckedIndexedAccess` (`arr[i]` is `T | undefined`), `noUnusedLocals`/`noUnusedParameters`, `noImplicitOverride` (also set in `apps/web/tsconfig.json`, which does not extend the base), `verbatimModuleSyntax` and `exactOptionalPropertyTypes`. The last is `false` in the base and `true` per package, so an optional property rejects an explicit `undefined`; write `x?: T | undefined` when callers pass a possibly-undefined value. Still at `false`: `@squad/api` (`apps/api/tsconfig.json`); `@squad/web` does not set it. `@squad/workers` sets it for every worker (`apps/workers/tsconfig.json`, `tsconfig.build.json`). To retire one, remove the override and fix what `tsc` reports. Type errors are blockers; test code and `*.config.ts` files are type-checked under the same flags as `src` ([conventions.md](conventions.md#config-files)).

## Type-aware lint (typescript-eslint)

Biome has no type checker. `pnpm lint:types` runs typescript-eslint (`projectService`) over `src` of `apps/api`, `apps/web`, `apps/workers` and `packages/*`; run `pnpm turbo run typecheck` once first because it needs declaration output. Config: [`eslint.config.mjs`](../../eslint.config.mjs); CI step: [ci.md](ci.md#type-aware-lint). All rules are `error`:

| Rule | Catches |
|---|---|
| `no-floating-promises` (`ignoreVoid`) | An unawaited promise whose rejection crashes a worker; `void fn()` only when the callee cannot reject. |
| `no-misused-promises` (JSX attributes exempt; callback arguments also exempt in `apps/web`) | An async function passed as a void callback (timers, emitters); catch inside it. |
| `switch-exhaustiveness-check` | A `switch` over a union missing a member. A `default` that ignores new members does not count: list them or end with `const unhandled: never = value`; disable on the line with a reason where a fallback is deliberate. |
| `await-thenable`, `only-throw-error`, `prefer-promise-reject-errors`, `no-for-in-array` | Awaiting or throwing non-promises/non-`Error`s, `for...in` over arrays. |
| `no-unnecessary-type-assertion` | Casts or `!` that change nothing (`pnpm exec eslint --fix` removes them). |
| `no-unsafe-assignment`, `-member-access`, `-call`, `-return`, `-argument` | `any` leaking from `JSON.parse` and untyped modules: parse into `unknown` and narrow (web: `@/lib/json-guards`), or type the source (`new Array<number>(n)`). |

`no-unnecessary-condition`, `consistent-return`, `require-await` and `no-confusing-void-expression` are off on purpose (noisy, found no defect). An `eslint-disable-next-line` needs the rule name and a reason, and an unused directive is an error. Interfaces whose members are passed around unbound declare them as properties (`name: () => void`), not methods.

## Go (bridge)

`gofmt -s` and `go vet ./...` (pre-commit), doc comments on every exported identifier, errors wrapped with `fmt.Errorf("context: %w", err)`, `CGO_ENABLED=0` static binary. Standard Go naming; acronyms are all-caps (`RCON`, `RPC`, `URL`, `ID`).

## Naming

camelCase variables and functions; PascalCase classes, interfaces, types and React components; kebab-case TS/TSX file names; `SCREAMING_SNAKE` for module-level singleton constants; booleans read as questions (`is*`, `has*`, `should*`, `can*`); iterators are the singular of the collection. Avoid `data`, `item`, `value`, `temp`, `res`, `obj`, `result`: name the domain concept. Route files are named after the resource (`servers.ts`), plugins after what they decorate (`bridge.ts`, `status-reconciler.ts`). Tests sit next to the code (unit) or in `apps/api/test/` (integration, e2e).

## Comments, control flow, imports

- No comments unless the code cannot carry the context: no restating the next line or a signature, no commented-out code, no `TODO` without a ticket, no `FIXME` without an active fix. A brief algorithm reference is fine for genuinely complex code (Myers diff in `apps/api/src/lib/blame.ts`, Valve RCON framing in `apps/workers/src/rcon/protocol.ts`).
- Prefer guard clauses to nested `if/else`.
- Import order: Node stdlib (`node:`), third-party, `@squad/*` workspace packages, relative imports.
- Error messages are precise (`"Database transaction failed: constraint violation on players.role_id"`, not `"Something went wrong"`). HTTP errors are `{ error: string }`; WebSocket protocol errors use `ProtocolError` from `packages/shared-types`.
- Remove dead code at once: commented-out bodies, unconsumed exports, always-true/false flags, fallbacks for impossible cases. YAGNI: three similar lines beat a premature abstraction.
