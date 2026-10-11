export type ReportSummaryStatus = 'pending' | 'in_review' | 'resolved' | 'rejected';

export const REPORT_STATUS_LABELS: Record<ReportSummaryStatus, string> = {
  pending: 'Ожидает',
  in_review: 'В работе',
  resolved: 'Решён',
  rejected: 'Отклонён',
};

const EXCERPT_MAX = 140;

/** Truncates a report body for the player-card summary list, with an ellipsis. */
export function excerpt(body: string, maxChars: number = EXCERPT_MAX): string {
  // Code points, not UTF-16 units: a cut must not split an emoji in two.
  const chars = Array.from(body.trim());
  if (chars.length <= maxChars) return chars.join('');
  return `${chars.slice(0, maxChars).join('').trimEnd()}…`;
}

export function formatReportDate(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
