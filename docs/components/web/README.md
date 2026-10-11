# `web` — Next.js dashboard

Next.js 16 (App Router) + React 19 + Tailwind CSS 4. UI is in Russian. Server components handle auth gates; client components do polling and live updates over WebSocket.

## Responsibilities

- Dashboard, server detail, install wizard, config editor, players, audit, panel-wide log console, account.
- Auth screens: Steam login button → OpenID redirect, `/me` self-service page for players whose role has no `panel_access`.
- Live indicators: connection state, polling staleness, WS reconnect with exponential backoff.

## What this component does NOT do

- It does not call the bridge directly — it goes through `api`.
- Next.js middleware never authorises. The real gate is server-side `requireSession()` inside `src/app/(dashboard)/layout.tsx`, deduped via `react.cache()`. This is intentional after CVE-2025-29927. Since VIPSUB-5 (#171) a session alone no longer implies panel access, so the same layout also redirects a session with an empty `permissions` array to `/me`.

## App Router pages

| Route | File | What it does |
|---|---|---|
| `/login` | `src/app/login/page.tsx` | "Войти через Steam" (Sign in with Steam) button. Redirects to Steam OpenID 2.0. Immediately redirects to `/dashboard` if already authenticated. |
| `/me` | `src/app/(me)/me/page.tsx` | «Мой VIP» (My VIP) self-service page (VIPSUB-5, #171). Where a successful Steam login lands when the player's role has no `panel_access` — including a player with no role at all: the API issues a `self_service`-scoped session and redirects here instead of into the panel. Shows the player's own bonus balance, VIP expiry, tariff list («Купить разово» (Buy once) / «Подписаться» (Subscribe)), active subscription with «Отменить подписку» (Cancel subscription), and a paginated bonus history — all over `/api/v1/me/*`, which take no player id. Lives in the `(me)` route group, whose layout requires a session but no panel access and deliberately renders no top bar or live-bus widgets. |
| `/dashboard` | `src/app/(dashboard)/dashboard/page.tsx` | Hub: bridge status, host metrics tile (live), per-worker heartbeats, server count summary. The metrics tile opens the `MetricHistoryModal` for 24 h history. |
| `/servers` | `src/app/(dashboard)/servers/page.tsx` | List with live `rcon_state` / `player_count` / `last_poll_at`. |
| `/servers/new` | `src/app/(dashboard)/servers/new/page.tsx` | Install wizard: collects display name + ports, `POST /servers`, then `POST /servers/:id/install`, subscribes to `/install/ws`. |
| `/servers/[id]/*` (section frame) | `src/app/(dashboard)/servers/[id]/layout.tsx` | Owns the server name as the section's single `<h1>` and renders the subsection tabs (`SegmentedNav`) with `aria-current`. Subpages render section titles only, never their own `<h1>`. Replaced the row of nine `Конфиги →` (Configs →)-style links that had no active state and no way back. |
| `/servers/[id]` | `src/app/(dashboard)/servers/[id]/page.tsx` | Detail: status, container stats, RCON, action buttons (start/stop/restart/delete), live `/logs/ws` console. Delete confirm copy explains: "Файлы будут стёрты с диска. Бэкап `.cfg` сохранится в архиве (раздел Архив серверов)." (Files will be erased from disk. The `.cfg` backup is kept in the archive (the Server archive section).) The chat panel renders only with `events:view`, the key `GET /chat/messages` and the chat WebSocket require. The roster takes hours played from `played_seconds` in `GET /servers/:id/roster` (no separate player-list requests) and drives the «На сервере» column from one shared 1 s timer. The player-card drawer (`PlayerActionCard.tsx`) opens on the «История» tab, loads the activity chart for `30 \| 90 \| 365` days (the values `presence/daily` accepts) with an error state and retry instead of an empty chart, finds the ban to lift through `moderation-actions?active_bans=true`, and prefetches on hover (debounced, failures not retried for a minute) only the sections the viewer's permissions allow. |
| `/servers/[id]/configs` | `src/app/(dashboard)/servers/[id]/configs/page.tsx` | Monaco editor with three tabs: Editor / История (History: versions, restore, diff) / Blame. `Admins.cfg`'s `//SQUAD-PANEL` managed segment is highlighted and made read-only inside the editor via a decorations overlay + undo-guard (`managed-segment.ts`; monaco 0.56.0 has no read-only-range API) — the rest of the file stays editable and a banner links to `/settings/groups`. `requires_restart` files show a "Рестарт сервера" (Restart server) button (needs `server:restart` from `/api/v1/me`). CRLF line endings are preserved on save. |
| `/servers/[id]/events` | `src/app/(dashboard)/servers/[id]/events/page.tsx` | Newest envelopes from `events:server:{id}` via `GET /servers/:id/events`. |
| `/servers/[id]/schedule` | `src/app/(dashboard)/servers/[id]/schedule/page.tsx` | AUTO-2 scheduled tasks (restart / layer / broadcast) on a one-off instant or 5-field UTC cron, plus a read-only run history. Actions the caller lacks permission for (per the API `capabilities`) are hidden. MSG-4 (#187): a `broadcast` task shows the `TemplatePicker` (`{server}` substituted at rule-creation) feeding an ordered rotation list (up to 10 messages, free-text fallback), a server multi-select ("all servers") posting `server_ids`, and a client-side 5-minute floor via `minCron5IntervalMinutes` that disables submit with an inline hint; each broadcast task lists its rotation and highlights the current `rotation_index`. |
| `/servers/archive` | `src/app/(dashboard)/servers/archive/page.tsx` | Soft-deleted servers table (`GET /api/v1/servers/archive`): display name, slug, deleted_at, deleted_by. Row click → archive detail. |
| `/servers/archive/[id]` | `src/app/(dashboard)/servers/archive/[id]/page.tsx` | Archive detail: settings snapshot + per-file backup browser. Each cfg row opens a read-only Monaco viewer fed by `GET /api/v1/servers/archive/:id/configs/:filename`. "Восстановить" (Restore) CTA navigates to the restore wizard. |
| `/servers/archive/[id]/restore` | `src/app/(dashboard)/servers/archive/[id]/restore/page.tsx` | Restore wizard: enter slug + display_name → POST /restore (handles 409 inline) → POST /install → tail install WS → POST /restore-configs (shows `files_restored` / `files_skipped` / `files_missing` summary) → POST /start → "Открыть сервер" (Open server). |
| `/players` | `src/app/(dashboard)/players/page.tsx` | Recently-seen players. |
| `/all-players/[id]` | `src/app/(dashboard)/all-players/[id]/page.tsx` | Player card with name, location and activity history. The role section (gated by `user:manage_roles`) shows the current assignment, removes it through `DELETE /api/v1/players/:id/role`, and opens the same locale-independent `ДД/ММ/ГГГГ` (DD/MM/YYYY) expiry field and explained optional grant comment as `/users`. Owner is excluded from assignment; 409 "last Owner" errors surface inline. The sections live in tabs (`ProfileTabs.tsx`); a tab's panel mounts, and starts its reads, the first time it is opened («Все» opens every tab), so opening a card costs about six reads instead of thirty; the shared reads (`/api/v1/servers`, the player's role) go through `cachedApiGet` and the session comes from `useMe()`. |
| `/audit` | `src/app/(dashboard)/audit/page.tsx` | Page-paginated audit log; live indicator showing freshness. |
| `/logs` | `src/app/(dashboard)/logs/page.tsx` | Panel-wide connector logs with filters (source, level, server, free-text). Server component that pre-fetches the server list, hands off to the `LogList` client component which polls `GET /logs`. |
| `/roles` | `src/app/(dashboard)/roles/page.tsx` | List all roles with color dot, Системная (System) badge, user count, edit/delete actions. Delete blocked for Owner; confirm dialog shows affected user count. |
| `/roles/new` | `src/app/(dashboard)/roles/new/page.tsx` | Redirects to `/settings/groups`. |
| `/roles/[id]` | `src/app/(dashboard)/roles/[id]/page.tsx` | Redirects to `/settings/groups`. |
| `/settings` | `src/app/(dashboard)/settings/page.tsx` | Section index. The address had no page of its own before the HIG redesign — the section's twenty pages existed only as dropdown entries. The list is derived from `lib/nav.ts` and gated by the same `permission` keys, so a page added to the menu appears here without a second edit. `settings/layout.tsx` fixes one content width for the whole section. |
| `/settings/account` | `src/app/(dashboard)/(account)/settings/account/page.tsx` | Account identity (name + nickname history in the header), own in-game statistics («Игровая статистика» (Game statistics) + «Последние матчи» (Recent matches)) and session management — list active sessions, revoke individual or all. |
| `/users` | `src/app/(dashboard)/users/page.tsx` | Table of all players with a non-NULL role (nick, SteamID64, role with color dot, last_seen). "Назначить роль игроку" (Assign role to player) button (gated by `user:manage_roles`) opens a modal with debounced `GET /api/v1/players?q=` typeahead + role dropdown. The shared expiry control always renders `ДД/ММ/ГГГГ` (DD/MM/YYYY), opens the native calendar from its whole visible surface, and stores the selected UTC day inclusively; the optional comment is identified as an admin-visible grant reason. Owner is excluded from assignment. |

## Design system

The panel is styled as a quiet night ops-centre: near-black green-grey surfaces, one muted olive accent, red as a signal only.
[`design-system.md`](design-system.md) is the contract: type scale, 8-point
spacing, the four allowed content widths, the three surface levels, colour as
state, minimum hit targets, required screen states, and the rules for tables and
grouped lists. Tokens themselves live in `apps/web/src/styles/globals.css`.

`apps/web/src/components/ui/` holds the primitives that implement those rules.
New UI is composed from them rather than from hand-written utility strings:

| Primitive | What it is |
|---|---|
| `PageContainer`, `PageHeader` | The page frame — the only place a page's width, vertical rhythm and `<h1>` are decided. |
| `Card`, `CardHeader`, `CardBody`, `CardFooter`, `CardGrid` | Grouped surface at one elevation. |
| `Button`, `ButtonLink`, `IconButton` | Every action. Variants carry intent (`destructive` means irreversible), sizes carry the 32/28px control scale. |
| `Table`, `TableHead`, `TableBody`, `TableRow`, `Th`, `SortableTh`, `Td` | Thin wrappers over native table elements: sticky head, `aria-sort`, right-aligned numerics. |
| `Toolbar`, `SearchField`, `Pagination` | The fixed layout above every list — search, filters, counter, reset. |
| `EmptyState`, `Skeleton`, `SkeletonTable`, `InlineBanner` | The four screen states: loading, empty, error, filtered-empty. |
| `Modal`, `AlertDialog` | Built on native `<dialog>`, so focus trapping, the top layer and Escape come from the browser. |
| `Field` (`TextInput`, `Textarea`, `Select`, `Checkbox`, `Switch`, `FieldRow`), `GroupedList`, `GroupedRow` | Forms and inset-grouped settings lists. |
| `SegmentedControl`, `SegmentedNav`, `Menu` | Switching state and switching route, keyboard-navigable. |
| `Badge`, `StatusBadge`, `StatusDot`, `StatTile`, `DateTime` | Labels, state, metrics and a single time format. |

Primitives never read the translation dictionary — every human-readable string,
`aria-label` included, arrives as a prop. That keeps them free of locale
plumbing and keeps the dictionary a single-owner file.

### Dates and times

Every timestamp goes through `DateTime`, `formatAbsolute` or `formatClock`; the
panel has one language, so their `locale` argument defaults to `INTL_LOCALE`
(`src/i18n/config.ts`, `ru-RU`) and call sites do not pass one. Where a value may
be missing, `formatDateOrDash` (seconds), `formatDateTimeRu` (minutes) and
`formatDateOnly` from `src/lib/format.ts` add the fallback text; a page does not
declare its own date formatter.

A bare `toLocaleString()` / `toLocaleDateString()` / `toLocaleTimeString()`
formats in the *viewer's browser* locale, which has nothing to do with the
language the panel is showing: the players table printed
`8/23/2026, 11:35:00 AM` while the report queue two clicks away printed
`22.08.2026, 03:33`, and both changed with the machine and its ICU version.
`src/i18n/date-locale.regression.test.ts` scans the sources and fails the build
if a locale-less call comes back.

## Components

`apps/web/src/components/`:

| File | Purpose |
|---|---|
| `LiveIndicator.tsx` | Shared "fresh / stale / disconnected" pill used by every polling surface. Hover shows last-success age. |
| `connection-banner.tsx` | Sticky top banner rendered by the dashboard layout. Reads `useLiveBusState()` + `useBridgeState()` from `src/lib/use-live-bus.ts`. Renders nothing when WS is `open` and bridge state is not `down`; renders red "Связь с панелью потеряна — переподключаемся…" (Connection to the panel lost — reconnecting…) when WS is not open; renders amber "Bridge не отвечает — операции с сервером временно недоступны" (Bridge is not responding — server operations are temporarily unavailable) when the bridge is down. |
| `LogConsole.tsx` | Sticky-to-bottom log viewer; the server page feeds it from `/api/v1/servers/:id/logs/ws` through `servers/[id]/ContainerLogPanel.tsx`, which batches frames every 250 ms and keeps the last 500 lines. |
| `LogList.tsx` | Panel-wide connector-logs client component used by `/logs`. Cursor-paginated against `GET /logs`, filter pills, "live tail" toggle. |
| `LogoutButton.tsx` | `POST /auth/logout`, redirect to `/login`. |
| `RestartBridgeButton.tsx` | `POST /host/restart`, requires `host:bridge_control`. |
| `SystemStatus.tsx` | Dashboard system-health card: bridge ping, worker heartbeats, depot status. |
| `MetricHistoryChart.tsx` | Recharts `AreaChart` rendering 24 h cpu/ram/disk (% axis) or net (KB/s axis, two areas: rx + tx). Lazy-loaded — never imported at module level. Exports `MetricKey` (`'cpu'\|'ram'\|'disk'\|'net'`) and `MetricPoint` types. |
| `MetricHistoryModal.tsx` | Backdrop modal that fetches `GET /api/v1/host/metrics/history?seconds=86400`, decodes the packed integer tuple inline (cpu/load values divided by 100; bytes pass through), then `next/dynamic`-loads `MetricHistoryChart`. ESC / backdrop-click to close. The unpack is inlined rather than imported from `@squad/shared-config` so Next.js doesn't try to bundle the server-only `node:stream`-using modules from that package. |
| `LocalTime.tsx` | The panel's one rule for a timestamp in a table (`/vips`, `/notes`, `/banned-names`): the viewer's local time as the text, the UTC instant in the `title`, inside a `<time dateTime>`. The server render and the hydration pass print UTC (no viewer zone exists there); the browser switches to local time right after hydration. Built on `formatAbsolute` from `components/ui/DateTime.tsx`, which takes an optional IANA time zone. |
| `RoleColorDot.tsx` | Coloured dot used wherever a role's colour needs to be shown inline (e.g. role lists). Accepts `color: RoleColor` from `@squad/shared-config/role-colors` and an optional `size` (`'sm'`/`'md'`). Purely presentational — no click handlers. |
| `RoleExpiryDateField.tsx` | Shared role-expiry calendar trigger for `/users` and the player card. Displays a locale-independent `ДД/ММ/ГГГГ` (DD/MM/YYYY), opens the native date picker from the full button, supports an explicit reset to a permanent role, and explains the inclusive UTC-day boundary. |
| `TopNav.tsx` | Client-side global navigation: a sticky 46 px top bar over `NAV_GROUPS`. Each group is one bar entry — «Дашборд» (Dashboard) is a direct link, the rest open dropdowns, and a group whose items carry `children` (Инструменты (Tools), Настройки (Settings)) opens a mega-menu anchored to the bar rather than to its trigger. Menus open on click and close on Escape, an outside click, or navigation. Filters items by `permission` / `requiresEconomy`, drops an entry whose items are all gated out, marks the owning entry active via `activeNavGroupLabel()`, and carries the live pending-reports badge — on the «Жалобы» (Reports) item, or on the closed «Инструменты» (Tools) trigger. Also hosts the search field (opens the command palette), the user menu and `LogoutButton`. Mounted from `(dashboard)/layout.tsx` with `permissions` + `displayName` + `groups` props derived server-side from `requireSession()`. |
| `ServerBar.tsx` | Contextual server switcher rendered under `TopNav` on `/dashboard`, `/servers`, `/statistics`, `/matches` and `/chat` only. One chip per server from `GET /api/v1/servers` — status dot, display name, and the RCON poller's last player count (omitted entirely when the server has never been polled, so it never reads as "0 online"). Refreshes on `server.status` / `server.deleted` / `rcon.status` live-bus events. Renders nothing when the panel has no servers or the request fails. |

## Lib utilities

`apps/web/src/lib/`:

| File | Purpose |
|---|---|
| `api.ts` | Typed `fetch` wrapper that re-uses session cookies, surfaces `error.code` from JSON responses. `apiFetchWithMeta` additionally returns the response headers (e.g. `x-total-count`). |
| `dal.ts` | Server-side Data Access Layer used by server components (`requireSession`, etc.). `Me` interface matches `/api/v1/me`: `steam_id64`, `canonical_name`, `avatar_url`, `permissions`. |
| `format.ts` | Number / duration / bytes / SteamID formatters. Tested. |
| `host-health.ts` | Aggregates `bridge-status` + worker heartbeats into one health enum for the dashboard. Tested. |
| `ws-backoff.ts` | Exponential-backoff WebSocket reconnect helper used by `LogConsole` and the install/depot WS subscribers. Tested. |
| `live-bus.ts` | Singleton `LiveBusHandle` for `wss://.../api/v1/ws/live`. Mirrors the API-side `LiveEvent` discriminated union, exposes `subscribe(cb)`, `state()`, `bridgeState()`, `onStateChange(cb)`, `onBridgeChange(cb)`. Connection is shared across all `useLiveBus*` hooks; `BACKOFF_STEPS_MS = [1s, 2s, 4s, 8s, 16s, 30s]`; idle close after `IDLE_CLOSE_DELAY_MS = 5s` with no subscribers. Replies `{type:'pong'}` to every server ping. |
| `use-live-bus.ts` | React hooks: `useLiveBusEvents(filter, cb)` for typed event subscriptions, `useLiveBusState()` and `useBridgeState()` for connection state; both used by `ConnectionBanner` and the live `/servers` list. |

## Live-refresh and staleness

Every polling surface uses `LiveIndicator` + the same shape: poll every N seconds, show last-success age, switch to amber when staleness exceeds a per-surface threshold, surface visible error state instead of silently failing. WS surfaces use `ws-backoff` for reconnect; the server-logs WS gets a 20 s heartbeat frame from the API so proxies don't kill the socket on quiet servers.

## Code location

- App Router: [`apps/web/src/app/`](../../../apps/web/src/app/) — `(dashboard)/`, `login/`.
- Components: [`apps/web/src/components/`](../../../apps/web/src/components/).
- Auth helper: `apps/web/src/app/(dashboard)/layout.tsx` calls `requireSession()`.

## Dependencies

- `next` 15.5, `react` 19, `react-dom` 19
- `tailwindcss` 4 + `@tailwindcss/postcss`
- `@monaco-editor/react` 4.7
- `recharts` 3 — used only inside `MetricHistoryChart`, split into its own JS chunk via `next/dynamic`
- Tests: `@playwright/test` 1.59, `vitest` 3 (currently `--passWithNoTests` for Vitest; component-level `*.test.ts` like `LiveIndicator.test.ts` and `format.test.ts` ARE wired)

## Components that depend on it

- Operators in their browsers.

## Components it depends on

- [`api`](../api/README.md) — every page is data-driven by REST or WebSocket.
- [`shared-types`](../shared-types/README.md), [`shared-config`](../shared-config/README.md) — Zod schemas, permission keys, hot-reload table. Client-side code imports sub-paths (`@squad/shared-config/role-colors`, `@squad/shared-config/permissions`) instead of the barrel to avoid bundling the server-only `node:stream`-dependent log-stream sink. The metric-unpack math in `MetricHistoryModal` is inlined for the same reason.

## Basic usage

```bash
pnpm --filter @squad/web dev          # next dev --webpack --port 3000
```

In compose, Caddy serves the standalone Next server (`node server.js`, `output: 'standalone'`).

## See also

- [Design system](design-system.md)
- [Configuration](configuration.md)
- [Testing](testing.md)
