import type { Metadata } from 'next';
import Link from 'next/link';
import { Card, CardGrid, EmptyState, PageContainer, PageHeader } from '@/components/ui';
import { getPublicClans } from './clan-data';

export const metadata: Metadata = {
  title: 'Публичные кланы',
  description: 'Каталог кланов сообщества, открытый без входа в панель.',
};

export const dynamic = 'force-dynamic';

/**
 * Карточка-ссылка: весь прямоугольник ведёт на страницу клана, поэтому это
 * настоящий `<a>` целиком, а не карточка с ссылкой внутри. Готового примитива
 * для такой роли нет — отсюда единственная строка классов на этой странице,
 * собранная из тех же токенов, что и `Card`.
 */
const CLAN_CARD_CLASS =
  'block rounded-card border border-line bg-surface p-4 no-underline transition-colors duration-150 hover:border-line-2 hover:bg-raised/40';

/** Public, no-session clan directory (`GET /public/clans`): tag, name and size of each clan. */
export default async function PublicClansPage() {
  const { items, next_cursor: nextCursor } = await getPublicClans();

  return (
    <PageContainer width="wide">
      <PageHeader title="Публичные кланы" subtitle="Кланы сообщества: тег, название и состав." />

      {items.length === 0 ? (
        <Card padding="none">
          <EmptyState
            title="Кланов пока нет."
            description="Клан появится здесь, когда его создадут в панели или пришлёт RNSquadJS."
          />
        </Card>
      ) : (
        <CardGrid cols={2}>
          {items.map((clan) => (
            <Link key={clan.id} href={`/public/clans/${clan.id}`} className={CLAN_CARD_CLASS}>
              <div className="flex items-start justify-between gap-3">
                {/* Заголовок оставлен настоящим `h2`: по списку кланов удобнее
                    всего идти именно навигацией по заголовкам. */}
                <h2 className="text-[13px] font-semibold text-ink">{clan.name}</h2>
                <span className="shrink-0 font-mono text-2xs text-ink-3">{clan.tag}</span>
              </div>
              <p className="mt-2 text-xs text-ink-3 tabular-nums">
                Участников: {clan.member_count}
              </p>
            </Link>
          ))}
        </CardGrid>
      )}
      {nextCursor ? (
        <p className="text-center text-xs text-ink-3">
          Показаны не все кланы — первые {items.length}.
        </p>
      ) : null}
    </PageContainer>
  );
}
