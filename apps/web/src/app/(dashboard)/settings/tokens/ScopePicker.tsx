'use client';

import {
  PERMISSION_CATEGORIES,
  PERMISSIONS,
  type PermissionCategory,
  type PermissionDef,
} from '@squad/shared-config/permissions';
import { useMemo, useState } from 'react';
import { Checkbox, ChevronDownIcon, InlineBanner, WarningIcon } from '@/components/ui';
import { permissionLabel } from '../groups/permission-labels';
import { applyScopePreset, SCOPE_PRESETS, type ScopePresetId } from './scope-presets';

const CATEGORY_LABEL: Record<PermissionCategory, string> = {
  servers: 'Серверы',
  configs: 'Конфиги',
  players: 'Игроки',
  moderation: 'Модерация',
  admin_groups: 'Админ-группы',
  whitelist: 'Whitelist',
  host: 'Хост',
  audit: 'Аудит',
  events: 'События',
  users: 'Пользователи',
  roles: 'Роли',
  backup: 'Бэкапы',
  api_tokens: 'API-токены',
  discord: 'Discord',
  triggers: 'Авто-правила',
};

const CATALOG = new Map<string, PermissionDef>(
  (PERMISSIONS as readonly PermissionDef[]).map((def) => [def.key, def]),
);

interface Group {
  key: string;
  label: string;
  items: { key: string; label: string | null; dangerous: boolean }[];
}

/** Ваши права по доменам каталога; ключи вне каталога — в «Прочее». */
function groupScopes(held: readonly string[]): Group[] {
  const byCategory = new Map<string, Group>();
  for (const category of PERMISSION_CATEGORIES) {
    byCategory.set(category, { key: category, label: CATEGORY_LABEL[category], items: [] });
  }
  const other: Group = { key: 'other', label: 'Прочее', items: [] };
  for (const key of [...held].sort()) {
    const def = CATALOG.get(key);
    const group = def ? byCategory.get(def.category) : undefined;
    (group ?? other).items.push({
      key,
      // Подпись — из общего маппинга прав (как в «Группах и ролях»); ключ скоупа не меняется.
      label: def ? permissionLabel(def) : null,
      dangerous: def?.dangerous === true,
    });
  }
  return [...byCategory.values(), other].filter((group) => group.items.length > 0);
}

/**
 * Выбор скоупов токена (§2.G): пресеты сверху, ниже ваши права, сгруппированные по домену,
 * — раскрываемые группы с человеческой подписью и ключом mono справа, ⚠ у опасных.
 */
export function ScopePicker({
  held,
  selected,
  onChange,
}: {
  held: readonly string[];
  selected: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
}) {
  const groups = useMemo(() => groupScopes(held), [held]);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [preset, setPreset] = useState<{ id: ScopePresetId; skipped: number } | null>(null);

  const dangerousPicked = [...selected].filter((key) => CATALOG.get(key)?.dangerous).length;

  function pickPreset(id: ScopePresetId) {
    const def = SCOPE_PRESETS.find((p) => p.id === id);
    if (!def) return;
    const { scopes, skipped } = applyScopePreset(def, held);
    setPreset({ id, skipped });
    onChange(scopes);
  }

  function toggle(key: string) {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setPreset(null);
    onChange(next);
  }

  function toggleGroup(key: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  return (
    <div className="space-y-3">
      <fieldset className="space-y-1.5">
        <legend className="mb-1.5 text-xs font-medium text-ink-2">Пресет</legend>
        <div className="grid grid-cols-2 gap-1.5">
          {SCOPE_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={preset?.id === p.id}
              onClick={() => pickPreset(p.id)}
              className="flex flex-col items-start gap-0.5 rounded-ctl border border-line bg-surface px-3 py-2 text-left transition-colors duration-150 hover:border-ink-3 aria-pressed:border-accent aria-pressed:bg-raised"
            >
              <span className="text-[13px] font-medium text-ink">{p.label}</span>
              <span className="text-2xs text-ink-3">{p.hint}</span>
            </button>
          ))}
        </div>
        {preset && preset.skipped > 0 ? (
          <p className="text-2xs text-ink-3">{`Пропущено ${preset.skipped} — нет у вас`}</p>
        ) : null}
      </fieldset>

      {preset?.id === 'full' || dangerousPicked > 0 ? (
        <InlineBanner
          tone="warn"
          title={
            preset?.id === 'full'
              ? 'Токен сможет удалять серверы и менять роли'
              : `Отмечено опасных прав: ${dangerousPicked}`
          }
        />
      ) : null}

      <fieldset>
        <legend className="mb-1.5 text-xs font-medium text-ink-2">
          Скоупы ({selected.size} из {held.length})
        </legend>
        <ul className="divide-y divide-line rounded-ctl border border-line">
          {groups.map((group) => {
            const expanded = open.has(group.key);
            const picked = group.items.filter((item) => selected.has(item.key)).length;
            const panelId = `token-scopes-${group.key}`;
            return (
              <li key={group.key}>
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={panelId}
                  onClick={() => toggleGroup(group.key)}
                  className="flex min-h-9 w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-ink hover:bg-raised/40 pointer-coarse:min-h-10"
                >
                  <ChevronDownIcon
                    aria-hidden
                    className={`size-3.5 text-ink-4 transition-transform ${expanded ? '' : '-rotate-90'}`}
                  />
                  <span className="flex-1">{group.label}</span>
                  <span className="font-mono text-2xs text-ink-3 tabular-nums">
                    {picked}/{group.items.length}
                  </span>
                </button>
                {expanded ? (
                  <div id={panelId} className="space-y-1 px-3 pb-2.5 pl-8">
                    {group.items.map((item) => (
                      <Checkbox
                        key={item.key}
                        checked={selected.has(item.key)}
                        onChange={() => toggle(item.key)}
                        label={
                          <span className="flex w-full min-w-0 items-baseline gap-2">
                            <span className="min-w-0 flex-1 text-ink-2">
                              {item.dangerous ? (
                                <WarningIcon
                                  aria-label="опасное право"
                                  className="mr-1 inline size-3 text-warn"
                                />
                              ) : null}
                              {item.label ?? item.key}
                            </span>
                            <span className="shrink-0 font-mono text-2xs text-ink-4">
                              {item.key}
                            </span>
                          </span>
                        }
                      />
                    ))}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </fieldset>
    </div>
  );
}
