'use client';

import type { BannedNameAction, BannedNameMatchType } from '@squad/shared-config/banned-names';
import Link from 'next/link';
import type { BannedNameRule } from '@/components/BannedNameRuleModal';
import { LocalTime } from '@/components/LocalTime';
import { Badge, Button, TableHead, TableRow, Td, Th } from '@/components/ui';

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
 * The head of the nick blacklist table; it has the «Действия» column exactly when the rows have
 * their actions cell.
 *
 * @param showActions - The caller may edit or delete (`can_mutate || can_delete`).
 */
export function BannedNameRulesHead({ showActions }: { showActions: boolean }) {
  return (
    <TableHead>
      <tr>
        <Th>Паттерн</Th>
        <Th>Тип</Th>
        <Th>Действие</Th>
        <Th>Причина</Th>
        <Th>Автор</Th>
        <Th>Добавлен</Th>
        <Th align="right">Срабатываний</Th>
        <Th>Журнал</Th>
        <Th>Статус</Th>
        {showActions ? <Th>Действия</Th> : null}
      </tr>
    </TableHead>
  );
}

/** Props of {@link BannedNameRuleRow}. */
export interface BannedNameRuleRowProps {
  rule: BannedNameRule;
  /** The row the `?rule=` link of the page points at. */
  highlighted: boolean;
  /** Renders the «Действия» cell: the caller may edit or delete (`can_mutate || can_delete`). */
  showActions: boolean;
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
 * One rule of the nick blacklist table. The «Действия» cell, when shown, holds only the buttons of
 * what the caller may do.
 */
export function BannedNameRuleRow({
  rule,
  highlighted,
  showActions,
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
      {showActions ? (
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
