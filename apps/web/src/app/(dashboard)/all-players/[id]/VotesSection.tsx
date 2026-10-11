'use client';

import {
  Button,
  ButtonLink,
  Card,
  CardBody,
  CardGrid,
  CardHeader,
  InlineBanner,
  Skeleton,
  StatTile,
  StatusBadge,
} from '@/components/ui';
import { useSectionResource } from '@/lib/use-section-resource';
import { parsePlayerVoteStats, serialSkipperLabel, voteStatsUrl } from './votes';

/**
 * «Голосования» player-card section: votes initiated / taken part in and the
 * serial-skipper flag. Hides on 401/403 like its sibling sections, validates
 * the body before rendering (#468) and retries through the load effect.
 */

export function VotesSection({ playerId }: { playerId: string }) {
  const { data, loading, hidden, errorMessage, refresh } = useSectionResource(
    voteStatsUrl(playerId),
    { parse: parsePlayerVoteStats },
  );

  if (hidden) return null;

  return (
    <Card padding="none" as="section">
      <CardHeader
        title="Голосования"
        actions={
          <>
            {data?.serial_skipper.flagged ? (
              <StatusBadge state="crit" size="sm" label="Серийный скипер" />
            ) : null}
            <ButtonLink href="/votes" variant="plain" size="sm">
              Лог голосований
            </ButtonLink>
          </>
        }
      />
      <CardBody className="space-y-3">
        {errorMessage ? (
          <InlineBanner
            tone="crit"
            title="Не удалось загрузить голосования"
            description={errorMessage}
            action={
              <Button size="sm" onClick={() => void refresh()}>
                Повторить
              </Button>
            }
          />
        ) : loading || !data ? (
          <Skeleton variant="card" label="Загрузка голосований" />
        ) : (
          <>
            <CardGrid cols={2}>
              <StatTile label="Инициировал" value={data.initiated.toLocaleString('ru-RU')} />
              <StatTile label="Участвовал" value={data.participated.toLocaleString('ru-RU')} />
            </CardGrid>

            {data.serial_skipper.flagged ? (
              <InlineBanner
                tone="crit"
                title="Серийный скипер"
                description={serialSkipperLabel(data.serial_skipper)}
              />
            ) : (
              <p className="text-xs text-ink-3">
                Скипов за {data.serial_skipper.window_days} дн.:{' '}
                <span className="tabular-nums text-ink-2">{data.serial_skipper.skip_count}</span>{' '}
                (порог {data.serial_skipper.threshold})
              </p>
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
}
