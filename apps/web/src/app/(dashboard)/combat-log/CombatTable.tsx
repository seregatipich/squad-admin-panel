'use client';
import Link from 'next/link';
import { GameAssetIcon } from '@/components/GameAssetIcon';
import {
  LogSourceBanner,
  LogSourceEmptyState,
  type LogSourceServer,
  latestByServer,
} from '@/components/LogSourceNotice';
import {
  Badge,
  type BadgeTone,
  Button,
  Card,
  EmptyState,
  SkeletonTable,
  SortableTh,
  type SortDirection,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '@/components/ui';
import { useMediaQuery } from '@/lib/use-media-query';
import {
  type CombatApiRow,
  type CombatPlayer,
  eventTypeMeta,
  formatDamage,
  formatEventTime,
  playerHref,
  playerLabel,
  type SortDir,
  shortServerLabel,
} from './helpers';
import { KitBadge } from './KitBadge';

/** Tailwind's `md` breakpoint: from here up the events are a table, below it a card list. */
const DESKTOP_QUERY = '(min-width: 768px)';

/**
 * Тип боевого события. Оттенки различают соседние категории; смысл несёт подпись в метке.
 */
const EVENT_TONE: Record<string, BadgeTone> = {
  death: 'crit',
  damage: 'warn',
  wound: 'warn',
  revive: 'good',
};

/** Направление сортировки колонки урона читается величиной, а не словом «по». */
const DAMAGE_DIRECTION_TEXT: Record<SortDirection, string> = {
  desc: 'сначала больший урон',
  asc: 'сначала меньший урон',
};

function PlayerLink({ player }: { player: CombatPlayer | null }) {
  const href = playerHref(player);
  const label = playerLabel(player);
  if (href) {
    return (
      <Link
        href={href}
        className="touch-hit font-medium text-accent no-underline hover:brightness-110"
      >
        {label}
      </Link>
    );
  }
  return <span className="text-ink-3">{label}</span>;
}

/** The player and, next to them, the kit they had at that moment. */
function PlayerWithKit({ player, kit }: { player: CombatPlayer | null; kit: string | null }) {
  return (
    <span className="inline-flex items-center gap-2">
      <PlayerLink player={player} />
      <KitBadge kit={kit} />
    </span>
  );
}

/** «TK» — принятое в Squad сокращение тимкилла, поэтому остаётся как есть. */
function TeamkillBadge() {
  return (
    <Badge tone="crit" size="sm" title="Тимкилл">
      TK
    </Badge>
  );
}

function EventTypeBadge({ eventType }: { eventType: string }) {
  const meta = eventTypeMeta(eventType);
  return <Badge tone={EVENT_TONE[eventType] ?? 'neutral'}>{meta.labelRu}</Badge>;
}

/** The weapon name with its icon in front, or a dash when the row has no weapon. */
function WeaponLabel({ weapon }: { weapon: string | null }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <GameAssetIcon kind="weapon" asset={weapon} />
      {weapon ?? '—'}
    </span>
  );
}

export function CombatTable({
  rows,
  loading,
  failed,
  filtersApplied,
  nonServerFiltersApplied,
  onReset,
  showServer,
  serverNames,
  logSourceServers,
  damageVisible,
  damageSort,
  onToggleDamageSort,
}: {
  rows: CombatApiRow[];
  loading: boolean;
  /** The list request failed: an empty table then means "unknown", not "no events". */
  failed: boolean;
  filtersApplied: boolean;
  /** A filter other than the server filter is set; the log source notice then stays out of the way. */
  nonServerFiltersApplied: boolean;
  onReset: () => void;
  showServer: boolean;
  serverNames: Map<string, string>;
  /** External servers the log covers; one whose SquadGame.log feed is down explains an empty or frozen table. */
  logSourceServers: readonly LogSourceServer[];
  damageVisible: boolean;
  damageSort: SortDir;
  onToggleDamageSort: () => void;
}) {
  const isDesktop = useMediaQuery(DESKTOP_QUERY);
  if (loading && rows.length === 0) {
    return (
      <Card padding="sm">
        <SkeletonTable rows={10} cols={showServer ? 7 : 6} label="Загрузка боевого лога" />
      </Card>
    );
  }
  if (!loading && rows.length === 0 && failed) return null;
  if (!loading && rows.length === 0) {
    const noEventsYet = (
      <EmptyState
        variant={filtersApplied ? 'filtered' : 'initial'}
        title={filtersApplied ? 'Нет совпадений.' : 'Боевых событий пока нет'}
        description={
          filtersApplied
            ? 'Ни одно событие не подходит под включённые фильтры.'
            : 'Панель ещё не записала ни одного боевого события.'
        }
        action={
          filtersApplied ? (
            <Button size="sm" onClick={onReset}>
              Сбросить фильтры
            </Button>
          ) : undefined
        }
      />
    );
    return (
      <Card padding="none">
        {nonServerFiltersApplied ? (
          noEventsYet
        ) : (
          <LogSourceEmptyState servers={logSourceServers} fallback={noEventsYet} />
        )}
      </Card>
    );
  }

  // One layout, not both hidden by CSS: the table holds up to hundreds of rows and a live feed prepends to it.
  const events = isDesktop ? (
    // No `overflow-hidden` here: it made the card the sticky header's scroller (the header sat 48px
    // down, over the first row) and cut off the right columns (BUG-4). A table wider than the card
    // scrolls sideways inside its own wrapper instead.
    <Card padding="none">
      <Table ariaLabel="Боевые события" className="min-w-[720px]">
        <TableHead>
          <tr>
            <Th>Время</Th>
            {showServer ? <Th>Сервер</Th> : null}
            <Th>Кто</Th>
            <Th>Кого</Th>
            <Th>Оружие</Th>
            {damageVisible ? (
              <SortableTh
                sortKey="damage"
                activeKey="damage"
                direction={damageSort}
                onSort={onToggleDamageSort}
                label="Урон"
                directionText={DAMAGE_DIRECTION_TEXT}
                align="right"
              />
            ) : null}
            <Th>TK</Th>
          </tr>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.id} interactive>
              <Td className="whitespace-nowrap text-xs text-ink-3">
                <span title={row.occurredAt}>{formatEventTime(row.occurredAt)}</span>
              </Td>
              {showServer ? (
                <Td className="whitespace-nowrap text-xs text-ink-2">
                  {shortServerLabel(serverNames, row.serverId)}
                </Td>
              ) : null}
              <Td className="whitespace-nowrap">
                <PlayerWithKit player={row.attacker} kit={row.attackerKit} />
              </Td>
              <Td className="whitespace-nowrap">
                <PlayerWithKit player={row.victim} kit={row.victimKit} />
              </Td>
              <Td>
                <span className="flex items-center gap-2 text-xs">
                  <EventTypeBadge eventType={row.eventType} />
                  <WeaponLabel weapon={row.weapon} />
                </span>
              </Td>
              {damageVisible ? (
                <Td numeric className="whitespace-nowrap text-xs">
                  {formatDamage(row.damage)}
                </Td>
              ) : null}
              <Td>{row.isTeamkill ? <TeamkillBadge /> : <span className="text-ink-4">—</span>}</Td>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  ) : (
    <ul className="space-y-2">
      {rows.map((row) => (
        <li key={row.id}>
          <Card padding="sm">
            <div className="mb-2 flex items-center justify-between gap-2">
              <EventTypeBadge eventType={row.eventType} />
              <span className="text-2xs tabular-nums text-ink-3" title={row.occurredAt}>
                {formatEventTime(row.occurredAt)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <PlayerWithKit player={row.attacker} kit={row.attackerKit} />
              <span aria-hidden="true" className="text-ink-3">
                →
              </span>
              <PlayerWithKit player={row.victim} kit={row.victimKit} />
              {row.isTeamkill ? <TeamkillBadge /> : null}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-ink-3">
              <WeaponLabel weapon={row.weapon} />
              {showServer ? <span>{shortServerLabel(serverNames, row.serverId)}</span> : null}
              {damageVisible ? (
                <span className="tabular-nums">Урон: {formatDamage(row.damage)}</span>
              ) : null}
            </div>
          </Card>
        </li>
      ))}
    </ul>
  );

  return (
    <>
      <LogSourceBanner
        servers={logSourceServers}
        lastDataAt={latestByServer(
          rows,
          (row) => row.serverId,
          (row) => row.occurredAt,
        )}
      />
      {events}
    </>
  );
}
