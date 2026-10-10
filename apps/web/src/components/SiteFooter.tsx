/**
 * Футер панели: чем это приложение является и куда жаловаться. Сознательно
 * серверный компонент — здесь нет интерактива, а `main` уже имеет запасной
 * отступ снизу под `PanelDock`, поэтому футер ничему не мешает.
 */
export function SiteFooter() {
  const year = new Date().getFullYear();
  return (
    <footer className="border-t border-line bg-surface/60">
      <div className="mx-auto flex w-full max-w-[1600px] flex-wrap items-center gap-x-6 gap-y-1.5 px-3 py-4 text-xs text-ink-3 sm:px-6">
        <span className="font-medium text-ink-2">Squad Admin Panel</span>
        <span aria-hidden="true">·</span>
        <span>панель администрирования игровых серверов Squad</span>
        <span className="ml-auto flex items-center gap-x-4">
          <a
            href="https://github.com/seregatipich/squad-admin-panel"
            target="_blank"
            rel="noreferrer noopener"
            className="text-ink-3 underline-offset-2 transition-colors hover:text-ink hover:underline"
          >
            Репозиторий
          </a>
          <span>© {year}</span>
        </span>
      </div>
    </footer>
  );
}
