'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { use, useState } from 'react';
import {
  BottomSheet,
  Button,
  PageContainer,
  PageHeader,
  SegmentedNav,
  type SegmentedNavItem,
  Skeleton,
} from '@/components/ui';
import { isSegmentActive } from '@/components/ui/SegmentedNav';
import { isRouteHidden } from '@/lib/features';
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

/** `GET /servers/{id}` as the header reads it (`display_name` is aliased from `name`). */
interface ServerNameResponse {
  display_name: string;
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
  const name = typeof serverBody?.display_name === 'string' ? serverBody.display_name : null;
  // garnison-backend hosts every server itself: there is no external runtime. While the name
  // is unknown the monitoring tab stays hidden and its page unmounted.
  const showContainerSections = name !== null;
  // Пока тип неизвестен, контейнерный подраздел не монтируется: иначе он успел бы запросить
  // метрики внешнего сервера и получить 409 (хвост BUG-3, ревью W5). Если сервер не загрузился
  // вовсе, подраздел показывается как раньше и сам сообщает об ошибке.
  const awaitingRuntime =
    name === null &&
    !serverError &&
    [...CONTAINER_ONLY_PATHS].some((path) => isSegmentActive(pathname, `/servers/${id}${path}`));
  const items: SegmentedNavItem[] = SECTIONS.filter(
    (section) => showContainerSections || !CONTAINER_ONLY_PATHS.has(section.path),
  )
    .map((section) => ({
      href: `/servers/${id}${section.path}`,
      label: section.label,
    }))
    .filter((item) => !isRouteHidden(item.href));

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
        <PageHeader title={name ?? FALLBACK_TITLE} />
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
      {awaitingRuntime ? <Skeleton variant="card" count={2} label="Загрузка раздела" /> : children}
    </PageContainer>
  );
}
