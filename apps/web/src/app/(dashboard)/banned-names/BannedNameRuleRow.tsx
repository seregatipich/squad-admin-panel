'use client';

import type { BannedNameAction, BannedNameMatchType } from '@squad/shared-config/banned-names';
import Link from 'next/link';
import type { BannedNameRule } from '@/components/BannedNameRuleModal';
import { LocalTime } from '@/components/LocalTime';
import { Badge, Button, TableRow, Td } from '@/components/ui';

/** Labels of the match types, for the «Тип» column and the type filter of the page. */
export const MATCH_TYPE_LABELS: Record<BannedNameMatchType, string> = {
  exact: 'Точное',
  substring: 'Вхождение',
  regex: 'Regex',
};

const ACTION_LABELS: Record<BannedNameAction, string> = {
  kick: 'Кик',
  alert: 'Уведомление',
};

/**
 * Whether the table has the «Действия» column: the caller may edit (`can_mutate`) or delete
 * (`can_delete`) a rule. The skeleton, the header and every row agree on it.
 */
export function hasRuleActions(canMutate: boolean, canDelete: boolean): boolean {
  return canMutate || canDelete;
}

/** Props of {@link BannedNameRuleRow}. */
export interface BannedNameRuleRowProps {
  rule: BannedNameRule;
  /** The row the `?rule=` link of the page points at. */
  highlighted: boolean;
  /** Shows «Изменить»: the list's `can_mutate` (Squad `ban` and `mod:ban_perm`). */
  canMutate: boolean;
  /** Shows «Удалить»: the list's `can_delete` (Squad `ban` and `mod:unban`). */
  canDelete: boolean;
  /** A delete of this rule is in flight, so its «Удалить» is disabled. */
  deleting: boolean;
  onEdit: (rule: BannedNameRule) => void;
  onDelete: (rule: BannedNameRule) => void;
}

/**
 * One rule of the nick blacklist table. The «Действия» cell is rendered when the caller may edit
 * or delete, and holds only the buttons of what it may do.
 */
export function BannedNameRuleRow({
  rule,
  highlighted,
  canMutate,
  canDelete,
  deleting,
  onEdit,
  onDelete,
}: BannedNameRuleRowProps) {
  return (
    <TableRow selected={highlighted}>
      <Td className="break-all font-mono text-xs">
        {rule.pattern}
        {/* Подсветка строки, на которую привела ссылка, дублируется
            словами: цвет один смысла не несёт (§5). */}
        {highlighted ? <span className="sr-only">Выбранное правило</span> : null}
      </Td>
      <Td className="text-ink-2">{MATCH_TYPE_LABELS[rule.match_type]}</Td>
      <Td className="text-ink-2">{ACTION_LABELS[rule.action]}</Td>
      <Td className="text-ink-2">{rule.reason ?? '—'}</Td>
      <Td className="text-ink-2">{rule.author_name ?? '—'}</Td>
      <Td className="whitespace-nowrap text-ink-3">
        {rule.created_at ? <LocalTime value={rule.created_at} /> : '—'}
      </Td>
      <Td numeric className="text-ink-2">
        {rule.hit_count}
      </Td>
      <Td>
        {rule.hit_count > 0 ? (
          <Link
            href={`/events?kinds=banname.matched&rule=${rule.id}`}
            className="text-accent no-underline hover:brightness-110"
          >
            Срабатывания
          </Link>
        ) : (
          <span className="text-ink-3">—</span>
        )}
      </Td>
      <Td>
        {rule.is_active ? (
          <Badge tone="good">активно</Badge>
        ) : (
          <Badge tone="neutral">отключено</Badge>
        )}
      </Td>
      {hasRuleActions(canMutate, canDelete) ? (
        <Td align="right" className="whitespace-nowrap">
          <span className="inline-flex items-center gap-2">
            {canMutate ? (
              <Button size="sm" onClick={() => onEdit(rule)}>
                Изменить
              </Button>
            ) : null}
            {canDelete ? (
              <Button size="sm" disabled={deleting} onClick={() => onDelete(rule)}>
                Удалить
              </Button>
            ) : null}
          </span>
        </Td>
      ) : null}
    </TableRow>
  );
}
