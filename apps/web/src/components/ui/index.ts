/**
 * Примитивы дизайн-системы панели.
 *
 * Правила, которые они реализуют, описаны в
 * `docs/components/web/design-system.md`; токены — в `src/styles/globals.css`.
 * Страница собирается из этих компонентов, а не из строк utility-классов: размеры и поведение
 * задаются в одном месте.
 * Примитивы не читают словарь переводов — весь человекочитаемый текст,
 * включая `aria-label`, приходит пропсами.
 */

export type { AlertDialogTone } from './AlertDialog';
export { AlertDialog } from './AlertDialog';
export type { BadgeTone } from './Badge';
export { Badge } from './Badge';
export { BottomSheet } from './BottomSheet';

export { Button, ButtonLink, buttonClassName, IconButton } from './Button';

export { Card, CardBody, CardFooter, CardGrid, CardHeader, Collapsible } from './Card';
export { Code } from './Code';
export type { DateFieldProps } from './DateField';
export { DateField, isoToRuDate, parseRuDate } from './DateField';
export type { RelativeLabels } from './DateTime';
export {
  DateTime,
  formatAbsolute,
  formatClock,
  formatRelative,
  formatShort,
  formatShortDay,
} from './DateTime';
export { EmptyState } from './EmptyState';
export { Checkbox, FieldRow, Select, Switch, Textarea, TextInput } from './Field';

export { GroupedList, GroupedRow } from './GroupedList';

export { InlineBanner } from './InlineBanner';
export * from './icons';
export type { MenuItem } from './Menu';
export { Menu } from './Menu';

export { Modal } from './Modal';

export { PageContainer } from './PageContainer';

export { PageHeader } from './PageHeader';
export type { PaginationLabels } from './Pagination';
export { Pagination } from './Pagination';

export { RingGauge, ringTone } from './RingGauge';

export { SafeExternalLink } from './SafeExternalLink';

export { SearchField } from './SearchField';

export { SegmentedControl } from './SegmentedControl';
export type { SegmentedNavItem } from './SegmentedNav';
export { SegmentedNav } from './SegmentedNav';

export { Skeleton, SkeletonTable } from './Skeleton';
export { Spinner } from './Spinner';
export type {
  StatTileTint,
  StatTileTone,
} from './StatTile';
export { StatTile } from './StatTile';
export type { StatusState } from './StatusBadge';
export { StatusBadge, StatusDot } from './StatusBadge';
export type { SortDirection, TableRowTone } from './Table';
export {
  SortableTh,
  Table,
  TableBody,
  TableCaption,
  TableHead,
  TableRow,
  Td,
  Th,
} from './Table';

export type { ToolbarProps } from './Toolbar';
export { Toolbar } from './Toolbar';
export { WidgetSection } from './WidgetSection';
