'use client';
import { Check } from 'lucide-react';
import { useState } from 'react';
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from '@/components/shadcn/drawer';
import { ListCard, type RowAction, RowActions } from '@/components/templates';
import { Badge, Button, DateTime, Select } from '@/components/ui';
import { formatDateTimeRu } from '@/lib/format';
import {
  type Capabilities,
  formatOnlineDuration,
  memberRoleLabel,
  type RosterMember,
  type SortField,
} from './roster-model';

/** Поля сортировки ростера — те же колонки, что у таблицы на desktop. */
const SORT_OPTIONS: readonly { value: SortField; label: string }[] = [
  { value: 'role', label: 'Роль' },
  { value: 'name', label: 'Участник' },
  { value: 'priority', label: 'Приоритет' },
  { value: 'joined_at', label: 'Вступил' },
  { value: 'last_seen', label: 'Был(а)' },
  { value: 'online', label: 'Наиграно (60 дн.)' },
];

/** Роли, которые глава может выдать (как в Select роли в таблице). */
const EDITABLE_ROLES = [
  { value: 'deputy', label: 'Зам' },
  { value: 'member', label: 'Участник' },
] as const;

/**
 * Ростер клана на телефоне (спека §2.H Mobile, ревью П6 B1): карточки вместо таблицы,
 * действия — в «⋯» (Drawer), роль меняется в отдельном Drawer. Права и запросы те же, что у
 * строки таблицы ({@link RosterRow}): те же колбэки и те же условия показа.
 */
export function RosterCards({
  members,
  caps,
  sort,
  order,
  onSort,
  busyPlayerIds,
  lockedPlayerIds,
  onChangeRole,
  onRemove,
  onTransfer,
  onTogglePriority,
}: {
  members: RosterMember[];
  caps: Capabilities;
  sort: SortField;
  order: 'asc' | 'desc';
  onSort: (key: string) => void;
  busyPlayerIds: ReadonlySet<string>;
  lockedPlayerIds: ReadonlySet<string>;
  onChangeRole: (playerId: string, role: string) => void;
  onRemove: (member: RosterMember) => void;
  onTransfer: (member: RosterMember) => void;
  onTogglePriority: (member: RosterMember, enabled: boolean) => void;
}) {
  const [roleFor, setRoleFor] = useState<RosterMember | null>(null);

  return (
    <div>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <div className="min-w-0 flex-1">
          <Select
            aria-label="Сортировка ростера"
            value={sort}
            onChange={(event) => onSort(event.target.value)}
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </div>
        <Button
          variant="secondary"
          aria-label={order === 'asc' ? 'По возрастанию' : 'По убыванию'}
          title={order === 'asc' ? 'По возрастанию' : 'По убыванию'}
          className="min-w-10 pointer-coarse:h-10"
          onClick={() => onSort(sort)}
        >
          <span aria-hidden="true">{order === 'asc' ? '↑' : '↓'}</span>
        </Button>
      </div>

      <ul aria-label="Участники клана" className="divide-y divide-line">
        {members.map((member) => (
          <li key={member.player_id}>
            <RosterCard
              member={member}
              caps={caps}
              busy={busyPlayerIds.has(member.player_id)}
              locked={lockedPlayerIds.has(member.player_id)}
              onEditRole={setRoleFor}
              onRemove={onRemove}
              onTransfer={onTransfer}
              onTogglePriority={onTogglePriority}
            />
          </li>
        ))}
      </ul>

      <Drawer
        open={roleFor !== null}
        onOpenChange={(open) => {
          if (!open) setRoleFor(null);
        }}
      >
        <DrawerContent>
          <DrawerHeader>
            <DrawerTitle>Роль участника</DrawerTitle>
            <DrawerDescription>{roleFor?.canonical_name}</DrawerDescription>
          </DrawerHeader>
          <div className="flex flex-col px-2">
            {EDITABLE_ROLES.map((role) => {
              const current = roleFor?.member_role === role.value;
              return (
                <button
                  key={role.value}
                  type="button"
                  aria-pressed={current}
                  className="flex h-11 items-center justify-between gap-2 rounded-ctl px-3 text-left text-sm text-ink hover:bg-raised"
                  onClick={() => {
                    if (roleFor && !current) onChangeRole(roleFor.player_id, role.value);
                    setRoleFor(null);
                  }}
                >
                  {role.label}
                  {current ? <Check aria-hidden="true" className="size-4 text-accent" /> : null}
                </button>
              );
            })}
          </div>
          <DrawerFooter>
            <DrawerClose className="h-10 rounded-ctl border border-line-2 text-sm text-ink">
              Отмена
            </DrawerClose>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>
    </div>
  );
}

function RosterCard({
  member,
  caps,
  busy,
  locked,
  onEditRole,
  onRemove,
  onTransfer,
  onTogglePriority,
}: {
  member: RosterMember;
  caps: Capabilities;
  busy: boolean;
  locked: boolean;
  onEditRole: (member: RosterMember) => void;
  onRemove: (member: RosterMember) => void;
  onTransfer: (member: RosterMember) => void;
  onTogglePriority: (member: RosterMember, enabled: boolean) => void;
}) {
  // Те же условия, что у строки таблицы (RosterRow).
  const isLeader = member.member_role === 'leader';
  const canEditThisRole = caps.canManageFull && !isLeader;
  const canRemoveThis =
    !isLeader && (caps.canManageFull || (caps.canRemoveMembers && member.member_role === 'member'));
  const canTogglePriorityThis =
    !member.reserve_from_role &&
    (caps.canManageFull || (caps.canTogglePriority && member.member_role === 'member'));

  const actions: RowAction[] = [];
  if (canEditThisRole) {
    actions.push({ label: 'Сменить роль…', disabled: busy, onSelect: () => onEditRole(member) });
  }
  if (canTogglePriorityThis) {
    actions.push({
      label: member.has_priority ? 'Снять приоритет' : 'Дать приоритет',
      disabled: busy || locked,
      onSelect: () => onTogglePriority(member, !member.has_priority),
    });
  }
  if (caps.canManageFull && !isLeader) {
    actions.push({
      label: 'Передать лидерство',
      disabled: busy,
      onSelect: () => onTransfer(member),
    });
  }
  if (canRemoveThis) {
    actions.push({
      label: 'Удалить из клана…',
      destructive: true,
      disabled: busy,
      onSelect: () => onRemove(member),
    });
  }

  const priority = member.reserve_from_role
    ? 'приоритет: роль'
    : member.has_priority
      ? 'приоритет: да'
      : null;

  return (
    <ListCard
      title={member.canonical_name}
      href={`/all-players/${member.player_id}`}
      status={
        isLeader ? (
          <Badge tone="warn">{memberRoleLabel(member.member_role)}</Badge>
        ) : (
          <Badge>{memberRoleLabel(member.member_role)}</Badge>
        )
      }
      meta={
        <>
          <span>вступил {formatDateTimeRu(member.joined_at).split(' ')[0]}</span>
          <span>
            был(а) <DateTime value={member.last_seen_at} />
          </span>
          <span>60 дн.: {formatOnlineDuration(member.online_60d_seconds)}</span>
          {priority ? <span>{priority}</span> : null}
        </>
      }
      actions={
        actions.length > 0 ? (
          <RowActions
            actions={actions}
            label={`Действия: ${member.canonical_name}`}
            title={member.canonical_name}
            cancelLabel="Отмена"
          />
        ) : undefined
      }
    />
  );
}
