/**
 * Шаблоны страниц редизайна (спека `ui-audit/design-spec.md` §1.3–1.5): готовые куски «Списка»,
 * «Детальной страницы», «Формы настроек» и «Реестра». Как и примитивы `@/components/ui`, они не
 * читают словарь: весь текст приходит пропсами.
 */
export { BulkActionsBar } from './BulkActionsBar';
export { DetailHeader } from './DetailHeader';
export { EntitySheet } from './EntitySheet';
export type { FeedDayGroup } from './Feed';
export {
  FeedAvatar,
  FeedCard,
  FeedDay,
  feedDayKey,
  feedDayLabel,
  feedInitials,
  groupByDay,
} from './Feed';
export { ListCard, ResponsiveList } from './ResponsiveList';
export type { RowAction } from './RowActions';
export { RowActions } from './RowActions';
export { SettingRow, SettingsCard, UnsavedChangesBar } from './SettingsCard';
