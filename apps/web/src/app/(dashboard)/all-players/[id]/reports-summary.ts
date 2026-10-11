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
