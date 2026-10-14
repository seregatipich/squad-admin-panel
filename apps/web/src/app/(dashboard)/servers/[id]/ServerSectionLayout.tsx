'use client';

import { usePathname } from 'next/navigation';
import { use } from 'react';
import {
  Badge,
  PageContainer,
  PageHeader,
  SegmentedNav,
  type SegmentedNavItem,
} from '@/components/ui';
import { useApiResource } from '@/lib/use-polled-resource';

/**
 * Подразделы сервера слева направо: сначала то, на что оператор смотрит во
 * время матча, затем настройки и служебные журналы. `path` дописывается к
 * `/servers/<id>`, поэтому у обзора он пустой.
 */
const SECTIONS: ReadonlyArray<{ path: string; label: string }> = [
  { path: '', label: 'Обзор' },
  { path: '/configs', label: 'Конфиги' },
  { path: '/rotation', label: 'Ротация' },
  { path: '/rotation-calendar', label: 'Календарь ротации' },
  { path: '/map-vote', label: 'Голосование за карту' },
  { path: '/schedule', label: 'Планировщик' },
  { path: '/events', label: 'События' },
  { path: '/combat-log', label: 'Боевой лог' },
  { path: '/monitoring', label: 'Мониторинг' },
  { path: '/settings', label: 'Настройки' },
];

/**
 * Подразделы, которые есть только у сервера, размещённого на хосте панели:
 * файлы конфигов, ротация (пишет LayerRotation.cfg) и метрики контейнера.
 * У внешнего сервера (runtime=external) нет ни файлов, ни контейнера — API
 * отвечает на эти маршруты 409, поэтому вкладки не показываются вовсе.
 */
const CONTAINER_ONLY_PATHS = new Set([
  '/configs',
  '/rotation',
  '/rotation-calendar',
  '/monitoring',
]);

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
  // Имя — украшение шапки: при ошибке запроса остаётся запасной заголовок, а
  // содержимое подраздела грузится независимо и само сообщит об ошибке.
  const { data: serverBody } = useApiResource<Partial<ServerNameResponse>>(`/api/v1/servers/${id}`);
  const named = typeof serverBody?.server?.display_name === 'string' ? serverBody.server : null;
  const name = named?.display_name ?? null;
  const runtime = named ? (named.runtime ?? 'container') : null;

  const isExternal = runtime === 'external';
  // Пока тип сервера неизвестен (ответа нет или он не пришёл), контейнерные
  // вкладки скрыты: у внешнего сервера они ведут на 409.
  const showContainerSections = runtime !== null && !isExternal;
  const items: SegmentedNavItem[] = SECTIONS.filter(
    (section) => showContainerSections || !CONTAINER_ONLY_PATHS.has(section.path),
  ).map((section) => ({
    href: `/servers/${id}${section.path}`,
    label: section.label,
  }));

  // Ширину держит раздел, а не страница, иначе шапка и содержимое расходились бы по левому
  // краю (§3). Обзор получает `full` — живой состав в две колонки; настройки и журналы
  // остаются в читаемой `wide`.
  const isOverview = pathname === `/servers/${id}`;
  return (
    <PageContainer width={isOverview ? 'full' : 'wide'}>
      <div className="space-y-2">
        <PageHeader
          title={name ?? FALLBACK_TITLE}
          backHref="/servers"
          backLabel="Все серверы"
          meta={
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-mono">{id}</span>
              {isExternal ? (
                <Badge tone="accent" size="sm" title="Размещён вне панели; управление через RCON">
                  внешний
                </Badge>
              ) : null}
            </span>
          }
        />
        <SegmentedNav items={items} pathname={pathname} ariaLabel="Разделы сервера" />
      </div>
      {children}
    </PageContainer>
  );
}
