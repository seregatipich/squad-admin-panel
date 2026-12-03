import type { Metadata } from 'next';
import Link from 'next/link';
import { Card, CardGrid, EmptyState, PageContainer, PageHeader } from '@/components/ui';
import { getPublicClans } from './clan-data';

/** The clan directory's link style: plain text links under the grid. */
const PAGER_LINK_CLASS = '-my-3 inline-block py-3 text-xs text-accent-ink underline';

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

/**
 * Public, no-session clan directory (`GET /public/clans`): tag, name and size of each clan, a page
 * at a time. The backend pages by keyset cursor, so `?cursor=` moves forward and «К началу» goes
 * back to the first page (there is no previous-page cursor).
 */
export default async function PublicClansPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = (await searchParams).cursor;
  const cursor = typeof raw === 'string' && raw !== '' ? raw : null;
  const page = await getPublicClans(cursor);

  if (!page) {
    return (
      <PageContainer width="wide">
        <PageHeader title="Публичные кланы" subtitle="Кланы сообщества: тег, название и состав." />
        <Card padding="none">
          <EmptyState
            title="Ссылка на страницу устарела."
            description="Список кланов изменился. Откройте его с начала."
            action={
              <Link href="/public/clans" className={PAGER_LINK_CLASS}>
                К началу списка
              </Link>
            }
          />
        </Card>
      </PageContainer>
    );
  }
  const { items, next_cursor: nextCursor } = page;

  return (
    <PageContainer width="wide">
      <PageHeader title="Публичные кланы" subtitle="Кланы сообщества: тег, название и состав." />

      {items.length === 0 ? (
        <Card padding="none">
          <EmptyState
            title={cursor ? 'Дальше кланов нет.' : 'Кланов пока нет.'}
            description={
              cursor
                ? 'Это конец списка — вернитесь к началу.'
                : 'Клан появится здесь, когда его создадут в панели или пришлёт RNSquadJS.'
            }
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
      {cursor || nextCursor ? (
        <nav aria-label="Страницы кланов" className="flex justify-center gap-6">
          {cursor ? (
            <Link href="/public/clans" className={PAGER_LINK_CLASS}>
              ← К началу
            </Link>
          ) : null}
          {nextCursor ? (
            <Link
              href={`/public/clans?cursor=${encodeURIComponent(nextCursor)}`}
              className={PAGER_LINK_CLASS}
            >
              Следующие кланы →
            </Link>
          ) : null}
        </nav>
      ) : null}
    </PageContainer>
  );
}
