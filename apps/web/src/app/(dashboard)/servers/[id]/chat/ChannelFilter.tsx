'use client';

import { ToggleGroup, ToggleGroupItem } from '@/components/shadcn/toggle-group';
import { CHAT_FILTER_SCOPES, type ChatFilterScope } from '../chat-log';

const ALL_CHANNELS = 'all-channels';

/** «Общий» is the in-game all-chat, so it is not named «Все». */
const CHANNEL_FILTER_ITEMS = [
  { value: ALL_CHANNELS, label: 'Все каналы' },
  { value: 'all', label: 'Общий' },
  { value: 'team', label: 'Команда' },
  { value: 'squad', label: 'Отряд' },
  { value: 'admin', label: 'Админ' },
] as const;

export function asFilterScope(value: string): ChatFilterScope | null {
  return CHAT_FILTER_SCOPES.find((scope) => scope === value) ?? null;
}

/** Channel chips. One stays pressed; pressing the current chip does not clear it. */
export function ChannelFilter({
  scope,
  onChange,
}: {
  scope: ChatFilterScope | null;
  onChange: (scope: ChatFilterScope | null) => void;
}) {
  return (
    <div className="border-b border-line px-3 py-2">
      <fieldset className="min-w-0 border-0 p-0" aria-label="Канал чата">
        <ToggleGroup
          size="sm"
          variant="outline"
          spacing={1}
          value={[scope ?? ALL_CHANNELS]}
          onValueChange={(next) => {
            const value = next[0];
            if (!value) return;
            onChange(asFilterScope(value));
          }}
          className="flex w-full flex-wrap"
        >
          {CHANNEL_FILTER_ITEMS.map((item) => (
            <ToggleGroupItem
              key={item.value}
              value={item.value}
              className="h-7 rounded-ctl border border-line bg-surface px-2 text-2xs text-ink-2 hover:bg-raised pointer-coarse:h-10 pointer-coarse:px-3"
            >
              {item.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </fieldset>
    </div>
  );
}
