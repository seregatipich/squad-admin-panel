'use client';

import type { BannedNameAction, BannedNameMatchType } from '@squad/shared-config/banned-names';
import type { BannedNameRule } from '@/components/BannedNameRuleModal';
import { LocalTime } from '@/components/LocalTime';
import { type RowAction, RowActions } from '@/components/templates';
import { Badge, TableHead, TableRow, Td, Th } from '@/components/ui';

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
 * The head of the nick blacklist table: Паттерн · Тип · Действие · Сообщение при кике ·
 * Статус · «⋯». Дата создания — мелкой строкой под паттерном.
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
        <Th>Сообщение при кике</Th>
        <Th>Статус</Th>
        {showActions ? (
          <Th align="right" width="3rem">
            <span className="sr-only">Действия</span>
          </Th>
        ) : null}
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

/** Пункты «⋯» правила: только то, что вызывающему можно; удаление — последним и красным. */
export function bannedNameRuleActions({
  rule,
  canMutate,
  canDelete,
  deleting,
  onEdit,
  onDelete,
}: Omit<BannedNameRuleRowProps, 'highlighted' | 'showActions'>): RowAction[] {
  return [
    ...(canMutate ? [{ label: 'Изменить', onSelect: () => onEdit(rule) }] : []),
    ...(canDelete
      ? [
          {
            label: 'Удалить',
            destructive: true,
            disabled: deleting,
            onSelect: () => onDelete(rule),
          },
        ]
      : []),
  ];
}

/** Дата создания под паттерном; без неё — прочерк. */
export function BannedNameRuleMeta({ rule }: { rule: BannedNameRule }) {
  if (!rule.created_at) return <span>—</span>;
  return <LocalTime value={rule.created_at} />;
}

/** Бейдж статуса правила. */
export function BannedNameRuleStatus({ rule }: { rule: BannedNameRule }) {
  return rule.enabled ? (
    <Badge tone="good">активно</Badge>
  ) : (
    <Badge tone="neutral">отключено</Badge>
  );
}

export { ACTION_LABELS as BANNED_NAME_ACTION_LABELS };

/**
 * One rule of the nick blacklist table. Действия строки — в «⋯» (шаблон 1.3), а не кнопками.
 */
export function BannedNameRuleRow(props: BannedNameRuleRowProps) {
  const { rule, highlighted, showActions } = props;
  return (
    <TableRow selected={highlighted}>
      <Td>
        <span className="block break-all font-mono text-xs text-ink">{rule.pattern}</span>
        <span className="block text-2xs text-ink-4">
          <BannedNameRuleMeta rule={rule} />
        </span>
        {/* Подсветка строки, на которую привела ссылка, дублируется
            словами: цвет один смысла не несёт (§5). */}
        {highlighted ? <span className="sr-only">Выбранное правило</span> : null}
      </Td>
      <Td className="text-ink-2">{MATCH_TYPE_LABELS[rule.mode]}</Td>
      <Td className="text-ink-2">{ACTION_LABELS[rule.action]}</Td>
      <Td className="text-ink-2">{rule.kick_message ?? '—'}</Td>
      <Td>
        <BannedNameRuleStatus rule={rule} />
      </Td>
      {showActions ? (
        <Td align="right">
          <RowActions
            actions={bannedNameRuleActions(props)}
            label={`Действия: ${rule.pattern}`}
            title={rule.pattern}
            cancelLabel="Отмена"
          />
        </Td>
      ) : null}
    </TableRow>
  );
}
