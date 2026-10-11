# Web — Public Surface

## App Router pages

All pages live under `apps/web/src/app/`. The `(dashboard)` route group requires an active session cookie (`__Host-sid`) **and** panel access; the layout at `apps/web/src/app/(dashboard)/layout.tsx` calls `requireSession()`, redirects a session with an empty `permissions` array to `/me`, and otherwise renders the top bar and server switcher.

### Unauthenticated pages

| Route | File | What it does |
|---|---|---|
| `/` | `app/page.tsx` | Reads `__Host-sid` cookie server-side; redirects to `/login` when absent, to `/me` when the session carries no panel permissions, otherwise to `/dashboard`. |
| `/login` | `app/login/page.tsx` | Steam OpenID sign-in entry point. Redirects to `/dashboard` if already authenticated. Shows errors for `?error=auth_failed` and `?error=not_authorized`. |
| `/setup` | `app/setup/page.tsx` | First-time panel finalization. Before the first Owner claim it shows the Steam login CTA; after the first Owner login it asks for the organization name and calls `POST /api/v1/setup/complete`. Completed panels redirect back to `/`. |

### Self-service pages

The `(me)` route group requires a session cookie but **not** panel access — its layout (`app/(me)/layout.tsx`) calls `requireSession()` and renders only a header with the display name and a logout button, no top bar and no live-bus widgets.

| Route | File | What it does |
|---|---|---|
| `/me` | `app/(me)/me/page.tsx` | «Мой VIP» (My VIP). Landing for a Steam login whose role has no `panel_access` (including a player with no role): the callback issues a `self_service`-scoped session and redirects here. Sections: Баланс (Balance: bonus balance + VIP expiry), Подписка (Subscription: active subscription, «Отменить подписку» (Cancel subscription)), Тарифы (Tariffs: «Купить разово» (Buy once) / «Подписаться» (Subscribe)), История бонусов (Bonus history: cursor-paginated, «Показать ещё» (Show more)). Every call goes to `/api/v1/me/*`, which take no player id — the subject is always the session's own player. |

### Dashboard pages

All require a valid session. Permission gating is noted where applicable.

| Route | File | Required permission(s) | What it displays |
|---|---|---|---|
| `/dashboard` | `(dashboard)/dashboard/page.tsx` | none (all authenticated users) | Summary cards (server count, online players, host health, alerts). Host info/metrics widget with sparkline buttons that open `MetricHistoryModal` for CPU / RAM / Network. The disk card has its own click handler that opens `DiskBreakdownModal` instead of the metric-history modal — its outer `<button>` carries `data-testid="disk-card"` for the Playwright suite. The disk card splits the used portion of its bar into two sub-segments — `Панель` (Panel, deeper purple) and `Прочее` (Other, lighter purple) — driven by `panel_pct` / `other_pct` from `GET /api/v1/host/disk-usage` (polled every 30 s, independent of the 4 s host-metrics poll). A swatch legend below the bar shows both percentages with one-decimal precision. While the breakdown payload is loading or failed, the bar falls back to the single-segment threshold-tinted rendering (emerald/amber/red) and the legend is hidden. The two sub-segments are clamped so they never visually exceed the total used % shown in the card title — if the bridge's `panel_disk_usage` and `host_metrics` samples drift, the panel sub-segment is the source of truth and `other = max(0, used_pct - panel_pct)` absorbs the rounding gap. Recent activity feed from `GET /api/v1/audit`. Connection health panel (PostgreSQL, Redis, bridge, workers). A failed servers poll turns the player and server tiles into a dash and adds an alert instead of keeping the last good numbers, and a failed workers poll hides the worker rows rather than reporting each expected worker as down; the activity feed keeps its last rows under a «Журнал не обновился» banner. The prune and bridge-restart buttons need `host:manage`, the server restart button `server:restart`, the analytics panels `server:view` (dashboard) and `events:view` (votes), all read from `GET /api/v1/me`. The analytics CSV link always matches the data on screen (server and window of the last successful load) and is disabled while loading or after an error. Each source polls on its own cadence (`dashboard/use-dashboard-data.ts`): bridge status and host metrics every 4 s, the server list every 15 s with `server.status` applied in place and `rcon.status` triggering a refetch (at most once per 3 s), the audit feed and the health checks every 20 s, host info once; polls pause on a hidden tab and a poll that brings equal data renders nothing. |
| `/statistics` | `(dashboard)/statistics/page.tsx` | `events:view` (a session without it is redirected to `/dashboard`) | Aggregated charts over a UTC date range from `GET /api/v1/statistics` (CSV/JSON export). A custom range must have both dates, start before end and span at most 92 days (the API clamps anything longer); otherwise the page explains the problem and sends no request. The window the API actually served is printed above the charts. A bar's drill-down link to `/events` and `/combat-log` carries the exact UTC instants of that day (`preset=custom&from=<day>T00:00:00.000Z&to=<day>T23:59:59.999Z`), which `resolveDateRange` in `src/lib/date-range.ts` takes as is; `/chat` only accepts plain days and reads them in the viewer's time zone. |
| `/servers` | `(dashboard)/servers/page.tsx` | none | Server list with status dot, player count, RCON state, last-poll time. Free-text search by name, slug, or id. Start / stop / restart action buttons. Polls every 4 s. |
| `/servers/new` | `(dashboard)/servers/new/page.tsx` | `server:create` (enforced by API) | Two-step wizard: form (display_name, slug auto-transliterated from Cyrillic, ports, max_players) → POST /servers → POST /servers/:id/install → WebSocket log tail via `LogConsole`. |
| `/servers/[id]` | `(dashboard)/servers/[id]/page.tsx` | none | Server detail: status, RCON state, container runtime, log tail (WebSocket), start/stop/restart buttons, links to configs and events tabs. Delete confirm modal warns that files will be wiped from disk and the cfg backup will live in `/servers/archive`. |
| `/servers/[id]/configs` | `(dashboard)/servers/[id]/configs/page.tsx` | `config:view` | Monaco-backed config editor with three tabs: Editor (dirty-tracking, optional commit message), History (config_versions list with diff/restore), Blame (per-line attribution). |
| `/servers/[id]/events` | `(dashboard)/servers/[id]/events/page.tsx` | none | Per-server event feed: the shared events browser scoped to the server, reading `GET /api/v1/events`. |
| `/servers/archive` | `(dashboard)/servers/archive/page.tsx` | `server:view` | Soft-deleted server table from `GET /api/v1/servers/archive`. Forbidden state when caller lacks the permission. |
| `/servers/archive/[id]` | `(dashboard)/servers/archive/[id]/page.tsx` | `server:view` (+ `config:view` to read backup contents) | Detail + per-cfg backup browser. Each row opens a read-only Monaco viewer fed by `GET /api/v1/servers/archive/:id/configs/:filename`. |
| `/servers/archive/[id]/restore` | `(dashboard)/servers/archive/[id]/restore/page.tsx` | `server:install` (+ `config:edit`) | Restore wizard: slug + display_name → POST `/restore` (409 inline on slug conflict) → POST `/install` with WS log tail → POST `/restore-configs` → POST `/start`. |
| `/players` | `(dashboard)/players/page.tsx` | none | Paginated player list; search by name, SteamID64, EOS ID. Server-driven sorting on Ник (Nickname), Total playtime, Created, and Last seen — each header is a button that sets `?sort=`/`?dir=` on `GET /api/v1/players` and shows a direction indicator (`↑`/`↓` active, `↕` inactive); clicking the active column flips its direction. New **Created** column rendering `first_seen_at`. A `новые (<7 дней)` (new, <7 days) checkbox sets `filter=new`. The pure sort/filter state machine lives in `(dashboard)/players/helpers.ts`. The "Online" filter (last_seen_at within 90 s) and the search box stay client-side. Polls every 8 s. |
| `/players/[steam_id64]` | `(dashboard)/players/[steam_id64]/page.tsx` | none | Player profile: SteamID64, EOS ID, playtime, name history, IP history (hidden unless `player:view_ips`). `PanelAccessSection` (assign/remove panel role) shown when caller has `user:manage_roles`. |
| `/audit` | `(dashboard)/audit/page.tsx` | none | Full audit log (last 200 entries), filterable by action_type, target, or actor. Expandable context JSON per row. Polls every 6 s. |
| `/logs` | `(dashboard)/logs/page.tsx` | `host:view` (top-bar link gated) | Live log stream from `GET /api/v1/logs`. `LogList` component with source, level, server, and text filters. Export button. |
| `/roles` | `(dashboard)/roles/page.tsx` | `role:view` | Role list with color dot, description, user count. Create link (requires `role:create`). Edit/Delete buttons gated by `role:edit` / `role:delete`. Owner role is protected. |
| `/roles/new` | `(dashboard)/roles/new/page.tsx` | none | Redirects to `/settings/groups`. |
| `/roles/[id]` | `(dashboard)/roles/[id]/page.tsx` | none | Redirects to `/settings/groups`. |
| `/users` | `(dashboard)/users/page.tsx` | `user:view` | Users with panel roles (players where role_id IS NOT NULL). `AssignModal` (player search + role select) shown when caller has `user:manage_roles`; assigns role via PUT /api/v1/players/:steam_id64/role. Owner role assignment requires confirm dialog. |
| `/settings/account` | `(dashboard)/(account)/settings/account/page.tsx` | none | Account name (in-game, Steam persona as fallback) plus nickname history in the page header. Profile (SteamID64, permissions count). Own in-game statistics first, profile below it: the «Игровая статистика» (Game statistics) block (the shared `DossierSection`, retitled, `serverFilter={false}`) and «Последние матчи» (Recent matches), both keyed on `player_id` from `GET /api/v1/me`. Full width — the route sits in the `(account)` group so the section's `reading` layout does not wrap it. Active sessions table with individual and bulk revoke. Logout lives in the top-nav user menu, not on this page. Polls every 30 s. |
| `/settings/tokens` | `(dashboard)/settings/tokens/page.tsx` | none | API token management. Create a named token with a subset of the user's own permissions (scopes). Token plaintext shown once on creation. Revoke existing tokens. |

---

## Reusable components

All components live under `apps/web/src/components/`.

### `ConnectionBanner`

```ts
function ConnectionBanner(): JSX.Element | null
```

Sticky top-of-layout banner. Returns `null` when `useLiveBusState() === 'open'` AND `useBridgeState() !== 'down'`. Otherwise renders one of:

- Red: `Связь с панелью потеряна — переподключаемся…` ("Connection to the panel lost — reconnecting…") (WS not in `open` state).
- Amber: `Bridge не отвечает — операции с сервером временно недоступны` ("Bridge is not responding — server operations are temporarily unavailable") (WS open but bridge state is `down`).

The banner has `role="alert"` and `data-testid="connection-banner"` for Playwright. Mounted by `apps/web/src/app/(dashboard)/layout.tsx` so every authenticated page sees it.

### `LiveIndicator`

```ts
function LiveIndicator(props: {
  lastUpdate: Date | number | null;
  label?: string;     // default: "обновлено" (updated)
  title?: string;     // tooltip override
}): JSX.Element
```

Displays a pulsing colored dot and elapsed time since the last successful data fetch. Dot color: emerald (<10 s), amber (<60 s), red (≥60 s), neutral (no data). Refreshes every second.

Also exports `liveTone(ageMs: number | null): LiveTone` for programmatic color logic.

### `LogConsole`

```ts
function LogConsole(props: {
  lines: LogEntry[];
  height?: string;              // CSS value, default "24rem"
  title?: string;
  live?: boolean;               // shows live/offline indicator in header
  showStep?: boolean;           // prepends step label (used by install wizard)
  emptyText?: string;
  errorBanner?: LogConsoleErrorBanner | null;
}): JSX.Element

interface LogEntry {
  ts?: string;
  step?: string;
  stream?: 'stdout' | 'stderr';
  message: string;
  id?: string;
}

interface LogConsoleErrorBanner {
  code: number | null;
  reason: string | null;
  retryInMs?: number | null;
  onRetry?: () => void;
}
```

Sticky-to-bottom log viewer. Auto-scrolls when the user is within 24 px of the bottom. When scrolled up a "↓ к последней" (↓ to latest) pill appears. `stderr` lines render in red. The `errorBanner` renders an error strip above the viewport with optional retry button.

### `LogList`

```ts
function LogList(props: {
  servers: Array<{ id: string; display_name: string }>;
}): JSX.Element

type Level = 'debug' | 'info' | 'warn' | 'error';
```

Fetches log entries from `GET /api/v1/logs` and polls for new entries every 1 s (using the `after` cursor). Filters by source (bridge/rcon/log-ingest/worker/depot/install/api), minimum level, server, and free-text search. Pause button suspends polling. Export link to `/api/v1/logs/export` carrying the active filters. At most one poll is in flight, and a filter change aborts the previous one. Expandable ctx JSON per entry. Retains at most 1000 entries client-side.

### `LogoutButton`

```ts
function LogoutButton(): JSX.Element
```

Calls `POST /api/v1/auth/logout` then redirects to `/login`. Renders as a text button inside the top bar's user menu.

### `MetricHistoryChart`

Lazy-loaded chart component (via `dynamic()` with `ssr: false`). Renders a line chart for one of the four metric keys: `cpu`, `ram`, `disk`, `net`. Receives an array of `MetricPoint` values fetched from `GET /api/v1/host/metrics/history`.

```ts
export type MetricKey = 'cpu' | 'ram' | 'disk' | 'net';
```

### `MetricHistoryModal`

```ts
function MetricHistoryModal(props: {
  open: boolean;
  onClose: () => void;
  metric: MetricKey;
  ramTotalBytes: number;
  diskTotalBytes: number;
}): JSX.Element
```

Modal wrapper around `MetricHistoryChart`. Fetches `GET /api/v1/host/metrics/history` when opened. Closes on Escape or backdrop click.

### `DiskBreakdownModal`

```ts
function DiskBreakdownModal(props: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  initialData: DiskUsage | null;
  onRefresh: () => Promise<DiskUsage | null>;
}): JSX.Element | null
```

Mounted by `apps/web/src/app/(dashboard)/dashboard/page.tsx`; opened when the user clicks the disk card (`data-testid="disk-card"`). Controlled — the parent owns `open` and toggles it via `onOpenChange`. `initialData` is the dashboard's polled `diskBreakdown` state; the modal seeds its local state from this prop on open so there is no duplicate fetch. The refresh button (`↻`) calls `onRefresh`, which is the parent-supplied closure that does `fetch('/api/v1/host/disk-usage?refresh=1')`, parses the body, also writes back into the dashboard's `diskBreakdown` state, and returns the fresh payload (or `null` on failure). The button is disabled while the request is in flight and shows a spinning glyph. Closes on Escape or backdrop click.

Render structure:

- **Header**: «Что занимает панель» (What the panel occupies) as the dialog title plus a close button.
- **Summary line**: `Всего: <fmt(total_panel_bytes)> · X.X% диска · обновлено N сек назад` (Total: … · X.X% of disk · updated N s ago) where `N = data.cache_age_seconds`. Refresh button to the right.
- **Section "По типу" (By type)**: rows built from `configs_bytes`, `saved_total_bytes`, `depot_volume_bytes`, every entry in `docker_volumes` (label `volume:<name>`), every entry in `docker_images` (label `image:<repo>:<tag>`), and `audit_archive_bytes`. Sorted by bytes descending. Right column is monospace-formatted byte size.
- **Section "По серверам (saved)" (By server (saved))**: rendered only if `saved_per_server.length > 0`. Scrollable table (`max-h-72 overflow-y-auto`) with `Server` (Next `<Link>` to `/servers/<uuid>`, displaying first 8 chars of UUID) and right-aligned monospace `Saved` columns. Sorted by bytes descending.
- **Loading / empty states**: when `data === null`, shows «Загрузка…» (Loading…) while a refresh is in-flight, otherwise «Нет данных» (No data). The latter never fires in practice because the parent always passes a non-null `initialData` once the dashboard's first poll completes.

The component-private `fmt(bytes: number): string` helper picks a base-1024 unit (`B/KB/MB/GB/TB`) and formats with 0/1/2 decimals depending on magnitude. It is not exported.

### `RestartBridgeButton`

```ts
function RestartBridgeButton(props: {
  disabled?: boolean;
  disabledReason?: string;
}): JSX.Element
```

Button that triggers `POST /api/v1/host/restart`. Shows a confirmation modal. Displays "Перезапускается…" (Restarting…) spinner during the call. Requires `host:restart` permission (enforced by API; button remains visible but returns 403 if not granted). Becomes disabled and shows `disabledReason` tooltip when bridge is offline.

### `RoleColorDot`

```ts
function RoleColorDot(props: {
  color: RoleColor;
  size?: 'sm' | 'md';   // default 'md'
}): JSX.Element
```

Renders a small colored circle representing a role. Uses a static `CLASS_MAP` from `@squad/shared-config/role-colors`. Aria-hidden. 16 supported colors: red, rose, pink, fuchsia, purple, violet, indigo, blue, sky, cyan, teal, emerald, green, lime, amber, neutral.

---

## DAL functions

Located in `apps/web/src/lib/dal.ts`. Server-only (`import 'server-only'`).

### `getSession`

```ts
async function getSession(): Promise<Me | null>
```

Reads `__Host-sid` from the Next.js cookie jar and calls `GET /api/v1/me` with that cookie. Returns `null` on missing cookie, network error, or non-OK response. Memoized with React `cache()` for the duration of a single request.

### `requireSession`

```ts
async function requireSession(): Promise<Me>
```

Calls `getSession()`; if the result is null, calls `redirect('/login')`. Used by all dashboard layout components.

### `apiFetch`

Located in `apps/web/src/lib/api.ts`. Can be used server-side or in API routes.

```ts
async function apiFetch<T>(path: string, opts?: RequestOptions): Promise<T>

interface RequestOptions extends RequestInit {
  cookie?: string;
}
```

Forwards requests to the internal API container at `API_URL` (env var, defaults to `http://api:3000`). Sets `accept: application/json` and `content-type: application/json` automatically. Throws an `Error` with the status code and response body on non-OK responses.

`apiFetchWithMeta<T>(path, opts)` runs on the same transport (timeouts, cookie, body decoding, errors) and resolves to `{ data, headers }`, for the endpoints that report something in a response header. `/vips` uses it to read the unpaged total from `x-total-count` of `GET /api/v1/role-assignments`: the header shows the real player count, and the "first N of M" notice appears only when `M` is larger than the rows returned.
