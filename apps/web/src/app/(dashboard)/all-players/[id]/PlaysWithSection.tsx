'use client';

import Link from 'next/link';
import {
  Button,
  ButtonLink,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  InlineBanner,
  Skeleton,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '@/components/ui';
import { useSectionResource } from '@/lib/use-section-resource';
import { coplayUrl, parseCoplayPartners } from './coplay';
import { fmtDuration } from './presence';

/**
 * ALT-6 co-play card block, gated by the existing panel_access API route.
 * Asks the API for exactly the partners it lists and no per-server split
 * (#453), validates the body (#456) and retries through the load effect (#451).
 */
export function PlaysWithSection({ playerId }: { playerId: string }) {
  const {
    data: partners,
    hidden,
    errorMessage,
    refresh,
  } = useSectionResource(coplayUrl(playerId), { parse: parseCoplayPartners });

  if (hidden) return null;

  return (
    <Card padding="none" as="section">
      <CardHeader
        title="Часто играет с"
        actions={
          <ButtonLink href={`/all-players/${playerId}/compare`} variant="plain" size="sm">
            Сравнить онлайн
          </ButtonLink>
        }
      />
      <CardBody padding={partners && partners.length > 0 ? 'none' : 'md'}>
        {errorMessage ? (
          <InlineBanner
            tone="crit"
            title="Не удалось загрузить напарников"
            description={errorMessage}
            action={
              <Button size="sm" onClick={() => void refresh()}>
                Повторить
              </Button>
            }
          />
        ) : partners === undefined ? (
          <Skeleton variant="row" count={3} label="Загрузка напарников" />
        ) : partners.length === 0 ? (
          <EmptyState
            title="Постоянных напарников нет"
            description="Совместных игровых сессий выше порога не найдено."
          />
        ) : (
          <Table ariaLabel="Часто играет с">
            <TableHead>
              <TableRow>
                <Th>Игрок</Th>
                <Th align="right">Вместе</Th>
                <Th align="right">Сессий</Th>
                <Th align="right">Сравнение</Th>
              </TableRow>
            </TableHead>
            <TableBody>
              {partners.map((partner) => (
                <TableRow key={partner.player_id}>
                  <Td>
                    <Link href={`/all-players/${partner.player_id}`} className="text-accent">
                      {partner.player_name ?? '—'}
                    </Link>
                  </Td>
                  <Td numeric>{fmtDuration(partner.overlap_seconds)}</Td>
                  <Td numeric>{partner.shared_session_count}</Td>
                  <Td align="right">
                    <Link
                      href={`/all-players/${playerId}/compare?other=${encodeURIComponent(partner.player_id)}`}
                      className="text-accent"
                    >
                      Сравнить
                    </Link>
                  </Td>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardBody>
    </Card>
  );
}
