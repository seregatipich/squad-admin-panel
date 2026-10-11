'use client';

import {
  Badge,
  Button,
  Card,
  CardBody,
  CardGrid,
  CardHeader,
  EmptyState,
  InlineBanner,
  Skeleton,
  StatTile,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '@/components/ui';
import { serverLabel } from '@/lib/format';
import { useSectionResource } from '@/lib/use-section-resource';
import {
  buildSeedContributionUrl,
  formatSeedDuration,
  parseSeedContribution,
  sortServersBySeedSeconds,
} from './seed-contribution';

export function SeedContributionSection({ playerId }: { playerId: string }) {
  const { data, loading, hidden, errorMessage, refresh } = useSectionResource(
    buildSeedContributionUrl(playerId),
    { parse: parseSeedContribution },
  );

  if (hidden) return null;

  const servers = data ? sortServersBySeedSeconds(data.by_server) : [];

  return (
    <Card padding="none" as="section">
      <CardHeader title="Сид-вклад" />
      <CardBody className="space-y-4">
        {errorMessage ? (
          <InlineBanner
            tone="crit"
            title="Не удалось загрузить сид-вклад"
            description={errorMessage}
            action={
              <Button size="sm" onClick={() => void refresh()}>
                Повторить
              </Button>
            }
          />
        ) : null}

        {loading && !data ? (
          <Skeleton variant="card" count={1} label="Загрузка сид-вклада" />
        ) : data ? (
          <>
            <CardGrid cols={2}>
              <StatTile
                label={`Сид за ${data.window.days} дней`}
                value={formatSeedDuration(data.total_seed_seconds)}
                hint={`${data.window.from} — ${data.window.to}`}
              />
              <StatTile
                label="Бонусы за сид"
                value={data.bonus.earned_points}
                hint={`Коэффициент k_seed: ${data.bonus.k_seed}`}
              />
            </CardGrid>

            {servers.length === 0 ? (
              <EmptyState
                title="Сид-вклада по серверам нет"
                description="Нет данных о сид-вкладе по серверам."
              />
            ) : (
              <Table ariaLabel="Сид-вклад по серверам">
                <TableHead>
                  <TableRow>
                    <Th>Сервер</Th>
                    <Th align="right">Сид</Th>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {servers.map((server) => (
                    <TableRow key={server.server_id}>
                      <Td>
                        <Badge size="sm" title={server.server_name ?? undefined}>
                          {serverLabel(server)}
                        </Badge>
                      </Td>
                      <Td numeric>{formatSeedDuration(server.seed_seconds)}</Td>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </>
        ) : null}
      </CardBody>
    </Card>
  );
}
