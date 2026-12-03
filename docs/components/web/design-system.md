# Panel design system

Dark surfaces follow Supabase Studio: page `#121212`, panel `#1c1c1c`, raised `#242424`, hairline `#2e2e2e`. The brand green `#3ecf8e` is the accent (links, the current section, primary buttons). Amber and red stay signals. In the light theme the same green is darkened to `#0f6e45` so text and fills clear the page. Discipline (grid, monospaced figures, caps labels, hairlines) carries the look. Flat panels, 1px borders, 4-6px radii, no shadows except on floating layers. The operator reads wide tables and launches server actions for a whole shift with mouse and keyboard.

Tokens live in [`apps/web/src/styles/globals.css`](../../../apps/web/src/styles/globals.css); this document says **how** to use them and is the source of truth for new markup. The primitives implementing it are in `apps/web/src/components/ui/` (`PageContainer`/`PageHeader`, `Card*`, `Button`/`ButtonLink`/`IconButton`, `Table*`/`SortableTh`, `Toolbar`/`SearchField`/`Pagination`, `EmptyState`/`Skeleton*`/`InlineBanner`, `Modal`/`AlertDialog`, `Field` controls, `GroupedList`, `SegmentedControl`/`SegmentedNav`/`Menu`, `Badge`/`StatusBadge`/`StatusDot`/`StatTile`/`DateTime`). Compose new UI from them rather than hand-written utility strings. Primitives never read the translation dictionary; all strings, `aria-label` included, arrive as props. The UI is Russian-only.

## 1. Typography

Base font 13px (`body`), five levels. Sans Mabry Pro, mono JetBrains Mono (both self-hosted; Mabry Pro as `woff2` under `apps/web/src/fonts`).

| Role | Classes | Where |
|---|---|---|
| Page title | `text-[18px] font-medium tracking-[-0.01em]` | exactly one per page, via `PageHeader` |
| Section title | `text-[15px] font-medium` | large block heading |
| Card title / body | `text-[13px]` (`font-medium` for titles) | `CardHeader`, content, cells |
| Secondary | `text-xs text-ink-3` | captions, hints, metadata |
| Overline | `text-2xs uppercase tracking-[0.1em] text-ink-3` | utility labels above a value, column headers |
| Data | `font-mono tabular-nums` | figures, IDs, IPs, timestamps, logs |

Nothing below 11px (`text-2xs`). Capitals only for utility labels («СЕРВЕРЫ», «CPU»); weights 400/500, never bold; numbers in columns use `tabular-nums` (global for `table` and `.tabular`).

## 2. Grid, spacing, width

- 8-point grid: allowed gaps `gap-1 gap-2 gap-3 gap-4 gap-6 gap-8`. The one exception is `gap-1.5` inside a single row group (icon + caption); not in page markup or between cards.
- Between page blocks `space-y-4` (set only by `PageContainer`; pages add no `py-*`/`pb-20`); between cards `gap-4`; inside a card `p-4` (dense `p-3`); caption to value `gap-1`.
- **No horizontal scrolling in navigation.** The shell sidebar collapses to icons, then to a sheet under 768px (`DashboardShell`). Horizontal scroll is acceptable only for content (wide table, code, log).
- Content width via `PageContainer width`: `full` (default, `max-w-[1600px]`: tables, dashboards), `wide` (`max-w-6xl`: list + details), `reading` (`max-w-3xl`: settings and a multi-step wizard), `form` (`max-w-xl`: one short form — login, setup, restore).

## 3. Surfaces, borders, radii

- Three levels only: `bg-bg` (page) -> `bg-surface` (card) -> `bg-raised` (nested control, active). Dividers `border-line` / `divide-y divide-line`.
- Radii: `rounded-card` 6px panels, `rounded-ctl` 4px controls, `rounded-sm` 3px badges and tags; no pills. Exception: `rounded-sm` on 8-10px data marks (legend swatch, heatmap cell), because 6px would make a circle, which already means a state.
- Depth is tone plus a 1px hairline. Only floating layers (menus, dialogs) carry a soft shadow (`shadow-lg`/`shadow-xl`); other `shadow-*` steps are `none`. No glass: sticky layers are solid, no `backdrop-blur`.
- Decoration: one or two strokes per screen: `.coord-grid` (login backdrop), `.corner-ticks` (main panel); selected items get a 2px inset accent line on the left. Pulsation (`.live-pulse`, 3.2s) is only for the "live" state.

## 4. Colour

Colour means state. `accent` (`#3ecf8e`, light theme `#0f6e45`) = clickable/selection; `good` / `warn` / `crit` = system state. `crit` as a button background only for an irreversible destructive action; ordinary «Удалить фильтр», «Завершить сессию», «Отмена» are secondary. Remaining hues exist only to tell categories apart (chart series, role colours) and are declared as named constants with a comment saying why. Stock Tailwind scales (`neutral-800`, `sky-300`) are not used in new markup except for genuinely categorical hues (`RoleColorDot`, chart shares). **Text on a tinted background uses `accent-ink` / `good-ink` / `warn-ink` / `crit-ink`** so the label keeps 4.5:1 on every surface. Never colour alone: duplicate state with text or an icon.

## 5. Controls

| Element | Height | Classes |
|---|---|---|
| Button `md` / `sm` | 32 / 28px | `h-8 px-3 rounded-ctl text-xs font-medium` / `h-7 px-2.5 ... text-2xs` |
| Icon button | 28x28px | `h-7 w-7 grid place-items-center rounded-ctl` (needs `aria-label`) |
| Input | 32px | `h-8 px-2.5 rounded-ctl bg-raised border border-line` |

28px is the minimum pointer target; smaller is a defect. Variants: `primary` (`bg-accent text-bg`), `secondary`, `ghost`, `destructive` (`bg-crit text-bg`), `success` (`bg-green-700 text-white`, an affirmative action that unlocks a capability such as «Изменить»; deliberately `green-700`, 5.35:1, not the text-oriented `good` token at 1.9:1), `plain` (text-only). A form's main action stays `primary`. Dialog footer: confirm on the **right**, cancel to its left; Escape and «Отмена» do the same.

## 6. Focus, keyboard, states, motion

- `:focus-visible { outline: 2px solid accent; offset 2px }` is global; no component removes it. Menus: `role="menu"`/`menuitem`, arrows, Home/End, Escape (captured and cancelled, so a surrounding `<dialog>` stays open), focus returns to the trigger; `portal` renders the panel on `document.body` for triggers inside clipping tables, and a `trigger.className` makes the trigger a plain button (no bar styling, no chevron). Modals use native `<dialog>` (focus trap, top layer, Escape from the browser). Sortable headers are `<button>` with `aria-sort` on the `<th>`.
- Every screen answers: loading = `Skeleton` in the shape of the content (not a «Загрузка…» string); empty = `EmptyState` with title, explanation and action, distinguishing "nothing exists" from "nothing matched"; error = `InlineBanner tone="crit"` with text and «Повторить»; in progress = the button switches to `loading` without changing width.
- Motion only explains a change: `transition-colors duration-150`, appearing layers `duration-200 ease-out`; `prefers-reduced-motion` is handled globally.

## 7. Tables, grouped lists, navigation

- Tables: `Table` picks the scroll model. Without `maxHeight` the page scrolls and the header sticks under the top bar; with `maxHeight` the table has its own scroller. The offset is published as `--table-head-top` and read by `TableHead`. No intermediate variant: `overflow-x: auto` makes the block a scroll container and `sticky` stops following the page. Numeric columns `text-right tabular-nums`; rows 36px (`h-9`), `divide-y divide-line`, `hover:bg-raised/40`; a link row is a real `<a>` in the first cell, not `onClick` on `<tr>`; column headers are Russian.
- Grouped lists (settings): a `Card` with `divide-y divide-line`; row = caption left, control right, explanation under the caption in `text-xs text-ink-3`; a group's explanation goes under the card.
- Navigation: the 46px top bar is the only global navigation (no side column); subsections use `SegmentedNav`; depth at most two levels (bar -> menu -> page); nested pages show a way back via `PageHeader backHref`.
