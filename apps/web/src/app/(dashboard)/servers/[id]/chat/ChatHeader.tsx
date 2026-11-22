'use client';

import { MoreHorizontalIcon } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/shadcn/dropdown-menu';
import { StatusDot } from '@/components/ui';
import { buildQueryString, EMPTY_FILTERS } from '../../../chat/helpers';

const SHOW_TIME_KEY = 'sq-chat-show-time';

function readShowTime(): boolean {
  try {
    return localStorage.getItem(SHOW_TIME_KEY) !== '0';
  } catch {
    return true;
  }
}

/** Clock column. The first paint is on, then the stored choice applies (no hydration mismatch). */
export function useShowChatTime(): [boolean, (next: boolean) => void] {
  const [showTime, setShowTime] = useState(true);
  useEffect(() => {
    setShowTime(readShowTime());
  }, []);
  function update(next: boolean) {
    setShowTime(next);
    try {
      localStorage.setItem(SHOW_TIME_KEY, next ? '1' : '0');
    } catch {
      // A private window can refuse the write; the choice still holds for this visit.
    }
  }
  return [showTime, update];
}

export function ChatHeaderMenu({
  serverId,
  showTime,
  onShowTime,
}: {
  serverId: string;
  showTime: boolean;
  onShowTime: (next: boolean) => void;
}) {
  const archiveHref = `/chat?${buildQueryString({ ...EMPTY_FILTERS, serverIds: [serverId] })}`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Меню чата"
        className="inline-flex size-7 items-center justify-center rounded-ctl text-ink-3 hover:bg-raised hover:text-ink pointer-coarse:size-10"
      >
        <MoreHorizontalIcon className="size-4" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuCheckboxItem checked={showTime} onCheckedChange={onShowTime}>
          Показывать время
        </DropdownMenuCheckboxItem>
        <DropdownMenuItem render={<Link href={archiveHref} />}>Открыть архив чата</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ChatLiveStatus({ connected }: { connected: boolean }) {
  return (
    <StatusDot
      state={connected ? 'good' : 'idle'}
      label={connected ? 'в эфире' : 'нет связи'}
      size="sm"
      pulse={connected}
    />
  );
}
