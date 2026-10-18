'use client';

import Link from 'next/link';
import { GameAssetIcon } from '@/components/GameAssetIcon';
import {
  Button,
  ButtonLink,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  InlineBanner,
  Skeleton,
} from '@/components/ui';
import { formatDateTimeRu } from '@/lib/format';
import { useSectionResource } from '@/lib/use-section-resource';

/** How many of the latest kills the card shows; the full list is one click away in the combat log. */
export const PLAYER_KILLS_LIMIT = 20;

/** A kill as `GET /api/v1/combat-events` returns it, narrowed to what the card shows. */
export interface PlayerKill {
  id: number;
  weapon: string | null;
  occurredAt: string;
  victim: { player_id: string; current_name: string | null } | null;
}

/**
 * The player's latest kills: deaths they caused, teamkills excluded (they have their own block).
 * The same filter as the «Убийства» facet of the combat log.
 */
export function buildPlayerKillsApiPath(playerId: string): string {
  const params = new URLSearchParams({
    attackerPlayerId: playerId,
    type: 'death',
    excludeTeamkills: 'true',
    limit: String(PLAYER_KILLS_LIMIT),
  });
  return `/api/v1/combat-events?${params.toString()}`;
}

/** The combat log opened on the «Убийства» facet (its default) for this attacker. */
export function buildCombatLogKillsHref(playerId: string): string {
  return `/combat-log?${new URLSearchParams({ attackerPlayerId: playerId }).toString()}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isVictim(value: unknown): value is PlayerKill['victim'] {
  if (value === null) return true;
  return (
    isRecord(value) &&
    typeof value.player_id === 'string' &&
    (value.current_name === null || typeof value.current_name === 'string')
  );
}

function isKill(value: unknown): value is PlayerKill {
  return (
    isRecord(value) &&
    typeof value.id === 'number' &&
    (value.weapon === null || typeof value.weapon === 'string') &&
    typeof value.occurredAt === 'string' &&
    isVictim(value.victim)
  );
}

/**
 * Validates a combat-events page before it is rendered.
 *
 * @returns The kills, or `null` for a body of any other shape (shown as a load error).
 */
export function parsePlayerKillsResponse(json: unknown): PlayerKill[] | null {
  if (!isRecord(json) || !Array.isArray(json.rows) || !json.rows.every(isKill)) return null;
  return json.rows;
}

/**
 * «Убийства» player-card block: the latest {@link PLAYER_KILLS_LIMIT} kills with victim, weapon and
 * time. The API gates it on the `combat_view` role flag; the page does not mount it without the flag,
 * and a 401/403 still hides it.
 */
export function PlayerKillsSection({ playerId }: { playerId: string }) {
  const { data, loading, hidden, errorMessage, refresh } = useSectionResource(
    buildPlayerKillsApiPath(playerId),
    { parse: parsePlayerKillsResponse },
  );

  if (hidden) return null;

  return (
    <Card padding="none" as="section">
      <CardHeader
        title="Убийства"
        description={`Последние ${PLAYER_KILLS_LIMIT}, без тимкиллов`}
        actions={
          <ButtonLink href={buildCombatLogKillsHref(playerId)} variant="plain" size="sm">
            Боевой лог
          </ButtonLink>
        }
      />
      <CardBody className="space-y-4">
        {errorMessage ? (
          <InlineBanner
            tone="crit"
            title="Не удалось загрузить убийства"
            description={errorMessage}
            action={
              <Button size="sm" onClick={() => void refresh()}>
                Повторить
              </Button>
            }
          />
        ) : null}

        {loading && !data ? (
          <Skeleton variant="row" count={5} label="Загрузка убийств" />
        ) : data ? (
          data.length === 0 ? (
            <EmptyState title="Убийств нет" description="Панель не записала ни одного убийства." />
          ) : (
            <ul
              aria-label="Последние убийства"
              className="divide-y divide-line overflow-hidden rounded-ctl border border-line"
            >
              {data.map((kill) => (
                <KillRow key={kill.id} kill={kill} />
              ))}
            </ul>
          )
        ) : null}
      </CardBody>
    </Card>
  );
}

function KillRow({ kill }: { kill: PlayerKill }) {
  const { victim } = kill;
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-[13px]">
      <div className="flex min-w-0 items-center gap-2">
        {victim ? (
          <Link href={`/all-players/${victim.player_id}`} className="truncate text-accent">
            {victim.current_name ?? victim.player_id.slice(0, 8)}
          </Link>
        ) : (
          <span className="text-ink-3">неизвестный игрок</span>
        )}
        <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-ink-3">
          <GameAssetIcon kind="weapon" asset={kill.weapon} />
          <span className="truncate font-mono">{kill.weapon ?? '—'}</span>
        </span>
      </div>
      <span className="shrink-0 text-xs tabular-nums text-ink-3">
        {formatDateTimeRu(kill.occurredAt)}
      </span>
    </li>
  );
}
