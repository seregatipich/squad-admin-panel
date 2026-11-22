'use client';

import { MonitorOff } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { use, useState } from 'react';
import {
  Badge,
  BottomSheet,
  Button,
  ButtonLink,
  EmptyState,
  PageContainer,
  PageHeader,
  SegmentedNav,
  type SegmentedNavItem,
  Skeleton,
} from '@/components/ui';
import { isSegmentActive } from '@/components/ui/SegmentedNav';
import { overviewTabLabel } from '@/lib/shell-trail';
import { useApiResource } from '@/lib/use-polled-resource';

/**
 * Подразделы сервера слева направо: сначала «живое» (обзор, события, боевой лог), затем
 * конфигурация (спека редизайна §3.4). `path` дописывается к
 * `/servers/<id>`, поэтому у обзора он пустой.
 */
const SECTIONS: ReadonlyArray<{ path: string; label: string }> = [
  { path: '', label: 'Обзор' },
  { path: '/events', label: 'События' },
  { path: '/combat-log', label: 'Боевой лог' },
  { path: '/configs', label: 'Конфиги' },
  { path: '/schedule', label: 'Планировщик' },
  { path: '/monitoring', label: 'Мониторинг' },
  { path: '/settings', label: 'Настройки' },
];

/**
 * Подразделы, которые есть только у сервера, размещённого на хосте панели: метрики контейнера.
 * У внешнего сервера (runtime=external) контейнера нет — API отвечает на эти маршруты 409,
 * поэтому вкладка не показывается вовсе. «Конфиги» у внешнего сервера есть: это копия файлов,
 * которую присылает его игровой хост, только для чтения (issue #212).
 */
const CONTAINER_ONLY_PATHS = new Set(['/monitoring']);

const FALLBACK_TITLE = 'Сервер';

interface ServerNameResponse {
  server: { display_name: string; runtime?: string };
}

/**
 * Каркас раздела «Сервер»: имя сервера и переключатель подразделов.
 *
 * **`<h1>` страницы принадлежит этому файлу.** Имя сервера — единственный заголовок первого
 * уровня во всём разделе, поэтому ни `page.tsx`, ни подстраницы собственный `<h1>` и
 * `PageHeader` не рендерят: второй `<h1>` лишает экранный диктор опоры.
 *
 * `SegmentedNav` отмечает текущий подраздел `aria-current="page"` (через `isSegmentActive`:
 * точный адрес или префикс, дописанный `/`).
 *
 * Имя запрашивается тем же `GET /api/v1/servers/:id`, которым живёт обзор, — один раз на вход
 * в раздел.
 */
export default function ServerSectionLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const pathname = usePathname();
  const search = useSearchParams()?.toString() ?? '';
  const [sectionsOpen, setSectionsOpen] = useState(false);
  // Имя — украшение шапки: при ошибке запроса остаётся запасной заголовок, а
  // содержимое подраздела грузится независимо и само сообщит об ошибке.
  const { data: serverBody, error: serverError } = useApiResource<Partial<ServerNameResponse>>(
    `/api/v1/servers/${id}`,
  );
  const named = typeof serverBody?.server?.display_name === 'string' ? serverBody.server : null;
  const name = named?.display_name ?? null;
  const runtime = named ? (named.runtime ?? 'container') : null;

  const isExternal = runtime === 'external';
  // Пока тип сервера неизвестен (ответа нет или он не пришёл), контейнерные
  // вкладки скрыты: у внешнего сервера они ведут на 409.
  const showContainerSections = runtime !== null && !isExternal;
  // Прямой заход на контейнерный подраздел внешнего сервера (закладка, ⌘K): вкладка остаётся
  // видимой и выбранной, а вместо подраздела объяснение — без запроса, который вернул бы 409
  // (BUG-3, решение 4a.6).
  const unavailablePath = isExternal
    ? ([...CONTAINER_ONLY_PATHS].find((path) =>
        isSegmentActive(pathname, `/servers/${id}${path}`),
      ) ?? null)
    : null;
  // Пока тип неизвестен, контейнерный подраздел не монтируется: иначе он успел бы запросить
  // метрики внешнего сервера и получить 409 (хвост BUG-3, ревью W5). Если сервер не загрузился
  // вовсе, подраздел показывается как раньше и сам сообщает об ошибке.
  const awaitingRuntime =
    runtime === null &&
    !serverError &&
    [...CONTAINER_ONLY_PATHS].some((path) => isSegmentActive(pathname, `/servers/${id}${path}`));
  const items: SegmentedNavItem[] = SECTIONS.filter(
    (section) =>
      showContainerSections ||
      !CONTAINER_ONLY_PATHS.has(section.path) ||
      section.path === unavailablePath,
  ).map((section) => ({
    href: `/servers/${id}${section.path}`,
    label: section.label,
  }));

  // Ширину держит раздел, а не страница, иначе шапка и содержимое расходились бы по левому
  // краю (§3). Обзор получает `full` — живой состав в две колонки; настройки и журналы
  // остаются в читаемой `wide`.
  const isOverview = pathname === `/servers/${id}`;
  const current = items.reduce<(typeof items)[number] | null>((best, item) => {
    if (!isSegmentActive(pathname, item.href)) return best;
    if (!best || item.href.length > best.href.length) return item;
    return best;
  }, null);
  // Кнопка видна только ниже lg, где обзор разбит на вкладки: «Обзор · Чат», а не просто «Обзор».
  const overviewTab = isOverview ? overviewTabLabel(search) : null;
  const sectionLabel = current?.label ?? 'Обзор';
  const sectionButtonLabel = overviewTab ? `${sectionLabel} · ${overviewTab}` : sectionLabel;
  return (
    <PageContainer width={isOverview ? 'full' : 'wide'}>
      <div className="space-y-2">
        <PageHeader
          title={name ?? FALLBACK_TITLE}
          meta={
            isExternal ? (
              <Badge tone="accent" size="sm" title="Размещён вне панели; управление через RCON">
                внешний
              </Badge>
            ) : undefined
          }
        />
        <div className="lg:hidden">
          <Button variant="secondary" onClick={() => setSectionsOpen(true)}>
            {`Раздел: ${sectionButtonLabel}`}
          </Button>
          <BottomSheet open={sectionsOpen} onOpenChange={setSectionsOpen} title="Разделы сервера">
            {sectionsOpen ? (
              <ul className="flex flex-col">
                {items.map((item) => (
                  <li key={item.href} className="border-b border-line last:border-b-0">
                    <Link
                      href={item.href}
                      aria-current={item.href === current?.href ? 'page' : undefined}
                      className="block px-1 py-3 text-sm text-ink"
                      onClick={() => setSectionsOpen(false)}
                    >
                      {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
          </BottomSheet>
        </div>
        <div className="hidden lg:block">
          <SegmentedNav items={items} pathname={pathname} ariaLabel="Разделы сервера" />
        </div>
      </div>
      {unavailablePath ? (
        <ContainerOnlyEmpty serverId={id} serverName={name} />
      ) : awaitingRuntime ? (
        <Skeleton variant="card" count={2} label="Загрузка раздела" />
      ) : (
        children
      )}
    </PageContainer>
  );
}

/** Контейнерный подраздел у сервера, размещённого вне панели: объяснение и выход на обзор. */
function ContainerOnlyEmpty({
  serverId,
  serverName,
}: {
  serverId: string;
  serverName: string | null;
}) {
  return (
    <EmptyState
      framed
      icon={<MonitorOff />}
      title="Мониторинг недоступен для внешнего сервера"
      description={`CPU, память и диск панель снимает только с серверов, запущенных на её хосте. ${
        serverName ? `«${serverName}»` : 'Этот сервер'
      } подключён по RCON, поэтому метрик хоста нет.`}
      action={
        <ButtonLink href={`/servers/${serverId}`} size="sm">
          Открыть обзор сервера
        </ButtonLink>
      }
    />
  );
}
