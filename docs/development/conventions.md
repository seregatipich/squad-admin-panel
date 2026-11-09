# Conventions

Structure, language choices, commit style and invariants every contributor follows. Formatting and lint rules: [code-style.md](code-style.md); layout: [architecture/map.md](../architecture/map.md).

## Monorepo

`apps/` holds runnable services (`api`, `web`, `bridge`, `workers/*`), `packages/` shared libraries with no process of their own, `infrastructure/` everything that runs or installs the stack on a host (`docker/` Dockerfiles and compose files, `caddy/` the Caddyfile, `operations/` install, deploy, restore and host scripts), `scripts/` development, CI and repository tooling, `docs/` the documentation. Never import one `apps/` package from another: cross-service communication goes through Redis Streams, the REST API or the bridge socket.

API, workers, packages and web are TypeScript (Node 26, strict) with React/Next.js 16 for the web; the Go bridge (version in `go.mod`, `CGO_ENABLED=0`) is the only non-TS code. Flags and `exactOptionalPropertyTypes` status: [code-style.md](code-style.md#typescript). Do not use `// @ts-ignore` or `as unknown as T` outside generated code and test scaffolding. JSON crossing a process boundary (external API response, Redis value, queue field) is validated with a zod schema through `parseJson` / `parseResponseJson` from `@squad/shared-types`, not cast with `as T` ([API reference](../components/shared-types/README.md)).

### Config files

How many config files a folder holds depends on its rank: anything that applies to more than one package lives once at the root, and a package spells out only how it differs.

- **Repository root**: only the files a tool looks up at the root and nowhere else: `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `turbo.json`, `biome.json`, `eslint.config.mjs` (neither Biome 2.2 nor ESLint 10 finds its config in `.config/`), `.gitignore`, `.dockerignore`, `.env.example`, `.nvmrc`, `.npmrc`, plus `README.md`, `LICENSE` and `AGENTS.md` (Codex reads it only at the root). Nothing else is added there.
- **`.config/`**: the other workspace-wide configs: `tsconfig.base.json` (packages extend `../../.config/tsconfig.base.json`), `vitest.shared.ts` and `lefthook.yml` (lefthook finds `.config/lefthook.yml` itself).
- **`.claude/`**: the agent rulebook `CLAUDE.md` (Claude Code loads `.claude/CLAUDE.md` as project memory), `settings.json` and `skills/`.
- **A workspace package**: `package.json` and `tsconfig.json`, plus `tsconfig.build.json` only when it emits with `tsc`; `vitest.config.ts` only when it differs from Vitest's defaults (packages build it with `packageTestConfig(thresholds, overrides)` from `.config/vitest.shared.ts`; `@squad/chat-ingest`, `@squad/diag`, `@squad/steam-api` and `panel-bridge` have none); a tool config only where the tool needs a file (`drizzle.config.ts`, `stryker.config.json` + `vitest.stryker.config.ts`, `next.config.mjs`, `playwright*.config.ts`, `postcss.config.mjs`).
- **Never in a package**: a `turbo.json` (a package-specific task is a root `"<package>#<task>"` entry; it replaces the root task for that package entirely, so it restates every key), a `.gitignore`, or a third `tsconfig.*.json`.

`tsconfig.json` is what the editor, `typecheck` (`tsc -p tsconfig.json`) and `pnpm lint:types` use: `src`, `test` and `*.config.ts`, `noEmit`, incremental into `.cache/typecheck.tsbuildinfo` (the Turbo output of `typecheck`). `tsconfig.build.json` is the `build` (`tsc -p tsconfig.build.json`): `src` only into `dist/`, extending `./tsconfig.json` so both check with the same flags (`@squad/workers` extends the base directly; `clean` removes `.cache/`). `apps/web` (Next.js) and the RNSquadJS plugin `panel-bridge` keep their own compiler flags instead of extending the base.

pnpm 9.15 only (pinned by `packageManager`), `workspace:*` for cross-package dependencies; Turbo orchestrates `build`, `typecheck` and `test` (`pnpm turbo run test --force` bypasses the cache). A `pnpm.overrides` entry that closes a security advisory a parent will not move on its own must be a `^` range and say which advisory it closes and when it can go ([local-development.md](local-development.md#pnpm-overrides-and-install-scripts)).

## UI language

The UI is Russian-only: every user-visible string (labels, headings, errors, buttons, empty states) is Russian; do not translate it unless asked.

## Web data fetching

Pages in `apps/web` reach the API through `src/lib/api.ts` and `src/lib/use-polled-resource.ts`, never a hand-written `fetch(`.

| Need | Use |
|---|---|
| JSON read or write whose body the page uses | `apiFetch<T>(path, { method, json, signal })` |
| Mutation whose answer is only checked for success | `apiSend(path, { method, json })` |
| Branching on the error status | `apiResult<T>(path, opts)`: `{ ok: true, data }` or `{ ok: false, error }` |
| Read on mount, optionally polling | `useApiResource<T>(path, { intervalMs, pauseWhenHidden, parse })` (`parse` returns the typed body or `null` to fail the load with «Некорректный ответ сервера») |
| Custom fetcher or key | `usePolledResource<T>(key, (signal) => ..., options)` |
| Loader a hook cannot express (a reload after a mutation, a retry button) | `const startRequest = useLatestRequest()` (`lib/use-latest-request.ts`): `const request = startRequest()` aborts the previous request and returns `{ signal, timeoutMs }`; pass `request` whole to `apiFetch`/`apiResult` (the 10 s read timeout stays, because `apiFetch` drops it when only a `signal` is given) and return when `request.signal.aborted` after the `await` and in `catch`, so an older answer never overwrites a newer one. A timeout does not abort `request.signal`, so a hung read still lands in `catch` and reports its error |
| Read shared by several sections or warmed by hover prefetch | `useCachedResource<T>(path, { ttlMs })` over `cachedApiGet` (`lib/read-cache.ts`); call `invalidateReadCache(prefix)` before `refresh()` after a mutation |
| Card section hidden for a viewer without access | `useSectionResource<T>(path, { parse })`: `{ ...resource, hidden }` where `hidden` is a 401/403 |
| Keyset-paginated list | `useCursorList({ fetchPage, getId })` (`lib/use-cursor-list.ts`) with `LoadMoreFooter` (`components/ListControls.tsx`) |
| Filters kept in the URL | `useUrlFilters(parse, build, adjust?)` (`lib/use-url-filters.ts`); shared parts in `lib/list-filters.ts` and `components/ListControls.tsx` |
| Current operator and permissions | `useMe()` / `useCan(key)` / `hasPermission(me, key)` from `lib/me-context.tsx`, never a fresh `GET /api/v1/me` |

Defaults: `credentials: 'include'`, `cache: 'no-store'`, 10 s timeout for reads (pass `timeoutMs` to bound a mutation). A non-2xx answer throws `ApiError` (`status`, `responseText`, `jsonBody()`, `errorCode()`); map the API's machine error code to Russian text with `describeKnownError(error, MESSAGES)` or `describeApiError(error, MESSAGES, fallback)` from `lib/api-error-text.ts` instead of decoding `jsonBody()` by hand, and render unknown failures with `describeLoadError` / `describeHttpError`.

`usePolledResource` aborts the in-flight request on unmount, key change and `refresh()`, skips a tick while a request is in flight, keeps the last data when a refetch fails, and keeps the same `data` object when the JSON is deep-equal. `refresh`/`setData` keep one identity and act on the latest key; `setData` aborts a request already in flight so its older answer cannot overwrite the write; `reloadToken` refetches when its value changes; `refresh({ skipIfInFlight: true })` is for nudges faster than the API (live-bus events). `pauseWhenHidden` defaults to `true` when `intervalMs` is set and `false` for one-shot reads. `useLiveSubscription(type, handler, enabled?)` always calls the latest `handler`; only `type` and `enabled` resubscribe (a resubscribe replays the server's buffered tail).

`(dashboard)/layout.tsx` resolves the operator on the server (`requireSession()`) and passes it to `MeProvider`, which refetches `/api/v1/me` on tab visibility or focus (at most every 30 s) and replaces the session only when the answer differs. Outside a provider `useMe()` makes its own request. `useCan` takes a `PermissionKey`, so a typo is a compile error; import the `Me` type from `lib/dal.ts`.

**Raw-fetch ratchet.** `apps/web/src/raw-fetch-ratchet.test.ts` counts `fetch(` in non-test source outside `src/lib/api.ts` per file against `apps/web/raw-fetch-baseline.tsv` and fails when a count rises or the baseline is higher than reality. After migrating calls, run `pnpm --filter @squad/web fetch-baseline:update` and commit; the script refuses to raise a count. Binary downloads (`blob()`) and `FormData` uploads are the legitimate leftovers.

## API conventions

- Fastify 5 with `fastify-type-provider-zod` 7 and Zod 4; every route schema is a Zod object. Routes live in `apps/api/src/routes/` (one file per resource group), plugin decorators in `apps/api/src/plugins/`. Permission checks use `config.permissions` or `app.requirePermission(req, 'permission:key')`, never inline RBAC logic ([rbac.md](../architecture/rbac.md)).
- Every mutating route needs `config: { audit: { action, resource } }` (`audit-coverage.test.ts` fails otherwise).
- An audit row written inside a transaction (`auditRequestInTransaction`, `writeAuditEntry(tx, ...)`, a worker's `tx.insert(auditLog)`) is that transaction's last statement, because the `audit_log` trigger holds a global advisory lock until commit (`audit-insert-last.regression.test.ts`).
- Zod 4 forms in use: `z.guid()` for ids (`z.uuid()` also enforces version bits), `z.url()`, `z.iso.datetime()`, `z.union([z.ipv4(), z.ipv6()])`, `z.strictObject`/`z.looseObject`, `z.record(z.string(), ...)`, the issue code `'custom'`. A default for an object schema whose fields have defaults or transforms is `.prefault({})` (`.default(x)` returns `x` unparsed). A required `z.unknown()` key must be present; use `z.unknown().optional()` where absence was legal.

## Bridge-method allowlist invariant

Adding, renaming or removing a bridge RPC method touches five places: `packages/shared-config/src/bridge-methods.ts` (including the `roles` allowed to call it), `packages/bridge-client/src/client.ts`, `apps/bridge/internal/handlers/handlers.go`, the `methodClasses` table in `apps/bridge/internal/handlers/audit.go` (a state-changing method is classified `mutating` or `destructive` so the bridge [audit log](../components/bridge/README.md#request-audit-log) records it; `audit_test.go` fails when a method is unclassified) and the role table in `apps/bridge/internal/handlers/roles.go` (`bridge-roles-parity.test.ts` fails when it differs from `roles`; grant only the roles whose code calls the method, see [Sockets and roles](../components/bridge/README.md#sockets-and-roles)). `packages/shared-config/test/bridge-go-parity.test.ts` reads the Go source and fails when the method list, config-file allowlist, data roots, image names, container-name pattern or frame limit differ. Keep the Go `validate.*` allowlist tight, and add a success and a forbidden case to `apps/api/test/e2e/bridge-rpc.e2e.test.ts` ([testing.md](testing.md#adding-tests)).

## Commit style

`<type>(<scope>): <subject>`: lowercase, imperative, no trailing period. Types: `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `ci`. Scope is the package or area (`api`, `web`, `bridge`, `workers`, `db`, `rbac`, `api/auth`). Example: `fix(web/servers/new): cyrillic to latin slug auto-gen and readable validation errors`. Commit after every logical chunk. Hooks and checks: [local-development.md](local-development.md#git-hooks); never bypass with `--no-verify` unless told to.

## Documentation

All project documentation lives in `docs/` and a task is not done until it matches the final code; see the "Documentation" rule in [`CLAUDE.md`](../../.claude/CLAUDE.md#documentation) and the table of contents in [`docs/README.md`](../README.md).
