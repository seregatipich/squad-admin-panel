# Conventions

Project-wide conventions for structure, language choices, commit style, and invariants that every contributor must follow.

## Monorepo layout

```
apps/
  api/              Fastify 5 + Zod type-provider (REST + WebSocket)
  web/              Next.js 16 App Router
  bridge/           Go (version in `go.mod`) privileged host daemon
  workers/
    rcon/           RCON supervisor + Redis Stream publisher
    log-ingest/     docker logs tail → event parser → Redis Streams
    audit-archiver/ cold-archive job for audit_log
    event-partition/monthly Postgres partition rotation
    metrics-sampler/host metrics sampler → host:metrics stream
packages/
  shared-types/     Zod schemas + EventEnvelope discriminated union
  shared-config/    Permission registry, bridge-method allowlist, heartbeat util
  db/               Drizzle schema + SQL migrations
  bridge-client/    TypeScript client for the Go bridge socket
docker/             Dockerfiles (api, web, worker, squad-server, depot-init) + Caddyfile
scripts/            install-host-bridge.sh, verify-bridge.sh, verify-audit-chain.ts
docs/               architecture/, components/, operations/, development/
```

`apps/` contains runnable services. `packages/` contains shared libraries with no runtime process of their own. Never import an `apps/` package from another `apps/` package — cross-service communication goes through Redis Streams, the REST API, or the bridge socket.

## Language choices

| Area | Language / Runtime | Version |
|---|---|---|
| API, workers, packages | TypeScript | Node 26, TSC strict mode |
| Web | TypeScript + React | Node 26, Next.js 16 |
| Host daemon | Go | 1.25, `CGO_ENABLED=0` static binary |

The Go bridge is the only non-TS code. Everything else — including scripts — is TypeScript.

## TypeScript configuration

`packages/tsconfig.base.json` is the shared base. All packages extend it. Key compiler flags:

- `strict: true`, `noImplicitAny`, `strictNullChecks`, `noImplicitReturns`
- `noUnusedLocals`, `noUnusedParameters` — unused identifiers are compile errors.
- `noUncheckedIndexedAccess` — array index access returns `T | undefined`.
- `noImplicitOverride` — an overriding method needs the `override` keyword.
- `verbatimModuleSyntax` — import type annotations must be explicit.
- `exactOptionalPropertyTypes` — `false` in the base; enabled per package (see [code-style.md](code-style.md#typescript) for which ones and the remaining debt).
- `module: ESNext`, `moduleResolution: Bundler`.

Type errors are blockers. Do not use `// @ts-ignore` or `as unknown as T` casts except in generated code or test scaffolding where there is no alternative.

JSON that crosses a process boundary (an external API response, a Redis value, a queue field) is not cast with `as T`: validate it with a zod schema through `parseJson` / `parseResponseJson` from `@squad/shared-types` (see [its API reference](../components/shared-types/api.md#json-boundaryts)).

## Package manager

pnpm 9.15 (pinned via `packageManager` in `package.json`). Never use npm or yarn in this repo. Workspace protocol: `workspace:*` for cross-package dependencies.

### Security overrides (`pnpm.overrides`)

An entry added to `pnpm.overrides` to close a Dependabot alert that a parent package won't move on its own must name the alert(s) it closes and the condition under which it can be removed:

- `postcss: ^8.5.23` — `next@15.5.x` pins `postcss` to an exact `8.4.31` in every published release including `latest`; `vite@6.4.2` / `@tailwindcss/postcss@4.2.4` independently resolve `8.5.10`. Both are below the fix for GHSA-6g55-p6wh-862q, GHSA-r28c-9q8g-f849 and GHSA-qx2v-qp2m-jg93 (Dependabot alerts #9, #88, #90 — see #237). Remove once `next`'s own `dependencies.postcss` moves past `8.5.23` on its own (check with `npm view next dependencies.postcss`).
- `sharp: ^0.35.5` — forces `next`'s `optionalDependencies: sharp ^0.34.3` past GHSA-f88m-g3jw-g9cj (alert #78 — see #236) and GHSA-rgj7-g3m4-5g8c (libheif, fixed in 0.35.4 — see #22). Remove under the same condition once `next` bundles a fixed `sharp` on its own.
- `shell-quote: ^1.9.0` — `drizzle-orm@0.45.2`'s and `drizzle-kit@0.30.6`'s optional `gel@2.2.0` peer dependency resolves `shell-quote@1.8.3`, below the fix for GHSA-w7jw-789q-3m8p (critical, alert #51) and GHSA-395f-4hp3-45gv (high, alert #75) (see #231). Remove once `drizzle-kit` moves to `^0.31.0`, which drops the `gel` dependency entirely.

## Build orchestration

Turbo (`turbo.json`) orchestrates builds, type checks, and tests across all packages. Common commands:

```bash
pnpm turbo run typecheck      # tsc --noEmit across all packages
pnpm turbo run test           # vitest + go test (excludes e2e)
pnpm turbo run build          # per-service dist/
pnpm turbo run test --force   # bypass Turbo cache
```

## UI language

The UI is in **Russian**. All user-visible strings (labels, headings, error messages, button text, empty-state copy) must be written in Russian. Do not translate to English unless the user explicitly requests it.

## Web data fetching

Pages in `apps/web` reach the API through `apps/web/src/lib/api.ts` and `apps/web/src/lib/use-polled-resource.ts`, not through a hand-written `fetch(`.

| Need | Use |
|---|---|
| A JSON read or write whose body the page uses | `apiFetch<T>(path, { method, json, signal })` |
| A mutation whose answer is only checked for success | `apiSend(path, { method, json })` (never reads the body) |
| Branching on the error status per caption | `apiResult<T>(path, opts)`: `{ ok: true, data }` or `{ ok: false, error }` |
| A read that loads on mount and optionally polls | `useApiResource<T>(path, { intervalMs, pauseWhenHidden })` |
| The same, with a custom fetcher or key | `usePolledResource<T>(key, (signal) => ..., options)` |
| A read that validates the body before use | `useApiResource<T>(path, { parse })` (`parse` returns the typed body, or `null` to fail the load with «Некорректный ответ сервера») |
| A read another component may have warmed (hover prefetch) or several sections share | `useCachedResource<T>(path, { ttlMs })`: `usePolledResource` over `cachedApiGet`; invalidate with `invalidateReadCache(prefix)` before `refresh()` |
| A card section that hides itself for a viewer without access | `useSectionResource<T>(path, { parse })`: `{ ...resource, hidden }`, where `hidden` is a 401/403 answer and `errorMessage` is the Russian text of any other failure |
| A keyset-paginated list with «Показать ещё» and a scroll sentinel | `useCursorList({ fetchPage, getId })` from `lib/use-cursor-list.ts`; footer `LoadMoreFooter` from `components/ListControls.tsx` |
| Filters kept in the page URL | `useUrlFilters(parse, build, adjust?)` from `lib/use-url-filters.ts`; shared parts in `lib/list-filters.ts` (`parsePeriod`, `setPeriodParams`, `mergeServerOptions`) and `components/ListControls.tsx` (`FilterDrawer`, `PeriodFields`, `ServerFilter`) |
| The current operator and their permissions | `useMe()` / `useCan(key)` / `hasPermission(me, key)` from `lib/me-context.tsx`, never a fresh `GET /api/v1/me` |
| A read that several sections of one screen share | `cachedApiGet(path, ttlMs?)` from `lib/read-cache.ts` (deduplicates and caches; mutations call `invalidateReadCache(prefix)`) |

Defaults: `credentials: 'include'`, `cache: 'no-store'`, `accept: application/json`, and a 10 s timeout for reads (a mutation is not time-bounded; pass `timeoutMs` to bound it). A non-2xx answer throws `ApiError` (`status`, `responseText`, `jsonBody()`, `codeOrStatus()`); `describeHttpError(error, withBody?)` renders it as `HTTP <status>`, so the strings pages show stay what they were. A page maps the API's machine `error` code (`ApiError.errorCode()`) to Russian text with `describeKnownError(error, MESSAGES)` (unknown code or network failure: the generic `describeLoadError` text) or `describeApiError(error, MESSAGES, fallback)` from `lib/api-error-text.ts`, and does not decode `jsonBody()` by hand for that.

`usePolledResource` aborts the in-flight request on unmount, on a key change and on every explicit `refresh()`, never leaks its timer, skips a poll tick while a request is still in flight, and keeps the last data when a refetch fails, and keeps the very same `data` object (and renders nothing) when a refetch returns JSON equal to what is shown (`lib/deep-equal.ts`). `refresh` and `setData` keep one identity and always act on the latest key, so a handler that outlives a key change never reloads or edits the old resource; `reloadToken` refetches when its value changes after mount (a page reloading a section after a change made elsewhere), replacing a `retry` counter or a `useEffect` with a `biome-ignore`; "Повторить" is `refresh()`. `refresh({ skipIfInFlight: true })` is for nudges that can fire faster than the API answers (live-bus events). `pauseWhenHidden` skips ticks on a hidden tab and refetches when it returns; it defaults to `true` whenever `intervalMs` is set (pass `false` to keep polling from a background tab) and to `false` for a one-shot read (pass `true` to refetch it on every return to the tab).

`useLiveSubscription(type, handler, enabled?)` always calls the latest `handler`, so an inline function is fine and a new identity never resubscribes (a resubscribe makes the server replay its buffered tail); only `type` and `enabled` resubscribe.

### Session in client components

`(dashboard)/layout.tsx` resolves the operator on the server (`requireSession()`) and passes it to `MeProvider` (`lib/me-context.tsx`), so a page under it reads `useMe()` without a request and gated controls do not pop in after a second round trip. The provider keeps permissions fresh: it refetches `/api/v1/me` when the tab becomes visible or the window regains focus (at most every 30 s) and replaces the session only when the answer differs. Outside a provider (public pages, isolated component tests) `useMe()` falls back to one `GET /api/v1/me` of its own. `useCan(key)` takes a key of the permission catalogue (`PermissionKey` from `@squad/shared-config`), so a typo is a compile error; a component that checks several keys calls `useMe()` once and `hasPermission(me, key)` for each. Do not declare a local `Me` interface: import the type from `lib/dal.ts`.

### Raw-fetch ratchet

`apps/web/src/raw-fetch-ratchet.test.ts` (it runs with the rest of the web suite, locally and in the `test-web` job) counts `fetch(` calls in non-test source, outside `src/lib/api.ts`, and compares them per file with `apps/web/raw-fetch-baseline.tsv` (`path<TAB>count`, sorted, one line per file). It fails when a file has more raw fetches than its baseline or a new file has any, and also when the baseline is higher than reality, so every migration commits its gain. After moving calls to the helpers above, regenerate the baseline and commit it with the change:

```bash
pnpm --filter @squad/web fetch-baseline:update
```

The script refuses to raise a count: a new raw `fetch(` is fixed in the code, never in the baseline. Comment lines are not counted. Binary downloads (`blob()`) and `FormData` uploads are the legitimate leftovers until the helpers learn them.

## API conventions

- Framework: Fastify 5 with `fastify-type-provider-zod` 7 and Zod 4. All route schemas are Zod objects.
- Zod 4 forms the code base relies on: `z.guid()` for ids (any 8-4-4-4-12 hex string, as zod 3 `.uuid()` accepted; `z.uuid()` additionally enforces the RFC version and variant bits), `z.url()`, `z.iso.datetime()`, `z.union([z.ipv4(), z.ipv6()])` for an IP literal, `z.strictObject`/`z.looseObject` instead of `.strict()`/`.passthrough()`, `z.record(z.string(), …)` with an explicit key schema, and the string `'custom'` as the issue code in `ctx.addIssue`. A default for an object schema whose fields have their own defaults or transforms is `.prefault({})`: `.default(x)` returns `x` unparsed. A required `z.unknown()` key must be present in the input, so write `z.unknown().optional()` where an absent key was legal.
- Every POST/PUT/PATCH/DELETE route that mutates state **must** include `config: { audit: { action, resource } }`. The `audit-coverage.test.ts` integration test fails the suite for any mutating route that omits this.
- An audit row written inside a transaction (`auditRequestInTransaction`, `writeAuditEntry(tx, …)`, a worker's `tx.insert(auditLog)`) is the transaction's **last** statement: the `audit_log` trigger holds a global advisory lock until commit. `audit-insert-last.regression.test.ts` enforces it; see [`audit_log`](../components/db/data-model.md#audit_log).
- Route files live in `apps/api/src/routes/`. One file per resource group.
- Plugin decorators (bridge, redis, db, auth) are registered in `apps/api/src/plugins/`.
- Permission checks use `app.requirePermission(req, 'permission:key')` — never inline the RBAC logic in a route handler.

## Three-tier testing model

| Tier | What it tests | Location | Runner |
|---|---|---|---|
| 1 — unit | Pure functions, parsers, validators | `apps/api/test/*.test.ts`, `apps/bridge/internal/**/*_test.go`, `packages/**/test/` | `pnpm turbo run test` |
| 2 — integration | Full Fastify instance via `inject()`, fake bridge, real/ephemeral Postgres + Redis | `apps/api/test/*.test.ts` | `pnpm --filter @squad/api test` |
| 3 — e2e | Live panel stack: real bridge, Docker containers, RCON, config edits | `apps/api/test/e2e/` | `pnpm --filter @squad/api test:e2e` |

E2e tests are excluded from `pnpm turbo run test` on purpose — they require a live host.

A change is not complete until the relevant tier is green. "Works on manual retry" is not a passing test.

## Bridge-method allowlist invariant

Three sources must be kept in sync whenever a bridge RPC method is added, renamed, or removed:

1. `packages/shared-config/src/bridge-methods.ts` — TS constant and type.
2. `packages/bridge-client/src/client.ts` — typed method wrappers.
3. `apps/bridge/internal/handlers/handlers.go` — Go dispatch map.

`packages/shared-config/test/bridge-go-parity.test.ts` reads the Go source and fails when the method list, the config-file allowlist, the data roots, the image names, the container-name pattern or the frame limit differ between TypeScript and Go, so a change on one side only cannot reach CI green.

Keep the `validate.*` allowlist in the Go handler tight. Add an e2e test case covering the success path and the forbidden path (path/image allowlist violation) in `apps/api/test/e2e/bridge-rpc.e2e.test.ts`.

## Commit style

Format: `<type>(<scope>): <subject>` — lowercase, imperative mood, no trailing period.

Common types: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `ci`.

Scope is the affected package or area: `api`, `web`, `bridge`, `workers`, `db`, `rbac`, `web/roles`, `api/auth`, etc.

Examples from this repo:

```
feat(api/routes): permissions/roles/users CRUD, single-role assign, drop M:N
fix(web/servers/new): cyrillic→latin slug auto-gen + readable validation errors
test(api/integration): adapt harness and tests to single-role / no-orgs RBAC model
docs(rbac): component dir + decision record + cross-references
refactor(api): drop remaining orgId references after multi-tenancy removal
```

Commit early and often. After every logical chunk (a new file, a passing test, a bug fix), commit immediately. Do not accumulate large diffs.

## Pre-commit hooks (lefthook)

Defined in `lefthook.yml`. Run automatically after `pnpm install`.

| Hook | Trigger | What it does |
|---|---|---|
| `biome-check` | `*.ts`, `*.tsx`, `*.js`, `*.json`, `*.css` staged | `biome check` on staged files. Fails on lint or format errors. |
| `go-fmt` | `apps/bridge/**/*.go` staged | Fails when `gofmt -l -s` lists a file, then `go vet ./...` for linux/amd64 (the bridge is Linux-only). Skipped when Go is not installed. |
| `gitleaks` | All staged files | Scans for secrets and blocks the commit on a finding. Skipped when gitleaks is not installed. |

The pre-push hook runs `scripts/pre-push-checklist.sh`: biome, a gitleaks scan, typecheck of the changed packages and their dependents, and the tests of the changed packages — about a minute. It is the only check a `dev` push gets before it deploys the dev stand; see [ci.md](ci.md).

Never bypass hooks with `--no-verify` unless explicitly instructed.

## Documentation

All project documentation lives under `docs/`. After every code change, check whether the documentation needs to be updated. A task is not complete until documentation matches the final code.

See the "Documentation" rule in [`CLAUDE.md`](../../CLAUDE.md#documentation) and the table of contents in [`docs/README.md`](../README.md).

## See also

- [`docs/development/code-style.md`](./code-style.md) — formatting, naming, and lint rules.
- [`docs/development/testing.md`](./testing.md) — test tiers, how to run, definition of done.
- [`docs/development/local-development.md`](./local-development.md) — first-run setup and useful commands.
- [`docs/architecture/decisions.md`](../architecture/decisions.md) — record of architectural choices.
