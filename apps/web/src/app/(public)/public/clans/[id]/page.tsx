import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import {
  Badge,
  Card,
  CardBody,
  CardGrid,
  CardHeader,
  EmptyState,
  PageContainer,
  PageHeader,
  StatTile,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '@/components/ui';
import { PublicBars } from '../../../PublicBars';
import { formatOnlineHours, getPublicClan } from '../clan-data';

export const dynamic = 'force-dynamic';

interface PublicClanPageProps {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({ params }: PublicClanPageProps): Promise<Metadata> {
  try {
    const clan = await getPublicClan((await params).id);
    if (!clan) return { title: 'Клан' };
    return {
      title: clan.name,
      description: clan.description ?? `Публичная страница клана ${clan.name}.`,
      openGraph: {
        title: clan.name,
        description: clan.description ?? `Публичная страница клана ${clan.name}.`,
      },
    };
  } catch {
    return { title: 'Клан' };
  }
}

/** Public, no-session clan page with a deliberately PII-free roster and history. */
export default async function PublicClanPage({ params }: PublicClanPageProps) {
  const { id } = await params;
  const clan = await getPublicClan(id);
  if (!clan) notFound();

  const activityPeak = Math.max(...clan.activity.map((item) => item.online_seconds), 1);

  return (
    <PageContainer width="wide">
      <PageHeader
        title={clan.name}
        subtitle={clan.description ?? undefined}
        backHref="/public/clans"
        backLabel="К списку кланов"
        meta={clan.tags.map((tag) => (
          <Badge key={tag} size="sm">
            {tag}
          </Badge>
        ))}
      />

      {/* На телефоне KPI 2×2, а не по одному на экран (§2.H). */}
      <CardGrid cols={4} className="max-sm:grid-cols-2 max-sm:gap-3">
        <StatTile label="Участников" value={clan.stats.roster_size} />
        <StatTile label="Матчей" value={clan.stats.matches_total} />
        <StatTile label="Онлайн за 30 дней" value={formatOnlineHours(clan.stats.online_seconds)} />
        <StatTile label="K/D" value={clan.stats.kd.toFixed(2)} />
      </CardGrid>

      <Card padding="none">
        <CardHeader title="Ростер" count={clan.roster.length} />
        {clan.roster.length === 0 ? (
          <EmptyState
            title="Ростер пуст."
            description="Клан ещё не показал состав на публичной странице."
          />
        ) : (
          <Table ariaLabel={`Состав клана ${clan.name}`}>
            <TableHead sticky={false}>
              <TableRow>
                <Th>Игрок</Th>
                <Th>Роль</Th>
              </TableRow>
            </TableHead>
            <TableBody>
              {clan.roster.map((member, index) => (
                <TableRow key={`${member.nickname}-${index}`}>
                  <Td>{member.nickname}</Td>
                  <Td className="text-ink-3">{roleLabel(member.role)}</Td>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      <Card padding="none">
        <CardHeader title="Активность" description="Онлайн клана по дням за последний месяц." />
        <CardBody>
          <PublicBars
            max={activityPeak}
            yLabel={formatOnlineHours(activityPeak)}
            caption="По горизонтали — день, по вертикали — часы онлайна клана."
            bars={clan.activity.map((point, index) => ({
              key: point.day,
              value: point.online_seconds,
              title: `${point.day} · ${formatOnlineHours(point.online_seconds)}`,
              // Подписи — у первого дня и дальше раз в неделю, иначе 30 дат слипаются.
              tick: index % 7 === 0 ? shortDay(point.day) : null,
            }))}
          />
        </CardBody>
      </Card>

      <Card padding="none">
        <CardHeader title="Последние матчи" count={clan.matches.length} />
        {clan.matches.length === 0 ? (
          <EmptyState
            title="Истории матчей пока нет."
            description="Первый сыгранный матч появится здесь автоматически."
          />
        ) : (
          <Table ariaLabel={`Последние матчи клана ${clan.name}`}>
            <TableHead sticky={false}>
              <TableRow>
                <Th>Дата</Th>
                <Th>Карта</Th>
                <Th>Слой</Th>
                <Th>Результат</Th>
              </TableRow>
            </TableHead>
            <TableBody>
              {clan.matches.map((match) => (
                <TableRow key={match.id}>
                  <Td>{new Date(match.started_at).toLocaleDateString('ru-RU')}</Td>
                  <Td>{match.map ?? '—'}</Td>
                  <Td className="font-mono text-xs">{match.layer ?? '—'}</Td>
                  <Td>{winnerLabel(match.winner)}</Td>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </PageContainer>
  );
}

/** Роли ростера по-русски (§2.H); незнакомое значение показывается как есть. */
const ROLE_LABEL: Record<string, string> = {
  leader: 'Лидер',
  deputy: 'Заместитель',
  member: 'Участник',
};

function roleLabel(role: string): string {
  return ROLE_LABEL[role] ?? role;
}

/** Итог матча словами: «Победа команды 1», «Ничья». */
function winnerLabel(winner: string | null): string {
  if (winner === 'team1') return 'Победа команды 1';
  if (winner === 'team2') return 'Победа команды 2';
  if (winner === 'draw') return 'Ничья';
  return winner ?? '—';
}

/** `2026-11-22` → `22.11` для подписи оси. */
function shortDay(day: string): string {
  const [, month, date] = day.split('-');
  return month && date ? `${date}.${month}` : day;
}
