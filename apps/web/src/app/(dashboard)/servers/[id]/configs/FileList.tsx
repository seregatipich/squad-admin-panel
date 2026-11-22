'use client';
import { memo } from 'react';
import { Badge, type BadgeTone, Card, CardHeader } from '@/components/ui';
import type { DriftItem } from './DriftPanel';

export interface FileItem {
  name: string;
  size: number;
  sha256: string | null;
  behavior: 'hot_reload' | 'requires_restart' | 'rotation';
  /** The file is on disk. `false` with `unreadable` means the read failed, not that it is absent. */
  exists: boolean;
  /** The bridge could not read the file (outage, no access); absent in answers of older APIs. */
  unreadable?: boolean;
  /** `snapshot` for an external server: the copy its game host pushed. Absent for container servers. */
  source?: 'snapshot';
  /** When the latest push that carried the file arrived; external servers only. */
  snapshot_at?: string | null;
  /** `false` for an external server's files; absent (writable) for container servers. */
  writable?: boolean;
}

/**
 * Когда правка доедет до игры. Метка русская и короткая, а полное объяснение
 * живёт в `title`: длинная метка отнимала ширину у имени файла, и три
 * `LayerVoting*.cfg` обрезались до одинакового «LayerVoting…».
 */
export const BEHAVIOR_BADGE: Record<
  FileItem['behavior'],
  { label: string; hint: string; tone: BadgeTone }
> = {
  hot_reload: {
    label: 'на лету',
    hint: 'После сохранения панель сразу просит сервер перечитать конфиги (AdminReloadServerConfig)',
    tone: 'good',
  },
  rotation: {
    label: 'след. матч',
    hint: 'Правка применится, когда начнётся следующий матч',
    tone: 'accent',
  },
  requires_restart: {
    label: 'рестарт',
    hint: 'Правка применится только после перезапуска сервера',
    tone: 'warn',
  },
};

interface FileListProps {
  files: FileItem[];
  selected: string | null;
  driftItems: DriftItem[];
  onSelect: (name: string) => void;
  /** The files are a read-only copy from the game host: «нет файла» means the host did not send it. */
  readOnly?: boolean;
}

/**
 * Список файлов конфигурации с пометками «на лету»/«рестарт», дрейфа и состояния на диске:
 * «нет файла» (сохранение создаст его) и «не читается» (сбой чтения, а не отсутствие файла).
 * У внешнего сервера (`readOnly`) «нет файла» значит, что последняя копия с игрового хоста его
 * не содержала.
 *
 * Обёрнут в `memo`: при наборе текста в редакторе страница перерисовывается на
 * каждое нажатие, а пропсы списка не меняются, поэтому список (и поиск дрейфа
 * по каждому файлу) пропускается.
 */
export const FileList = memo(function FileList({
  files,
  selected,
  driftItems,
  onSelect,
  readOnly = false,
}: FileListProps) {
  return (
    <Card padding="none">
      {/* §2.B: легенда бейджей режима применения — в подсказке под заголовком. */}
      <CardHeader
        title="Файлы"
        count={files.length}
        description={
          <span
            title={Object.values(BEHAVIOR_BADGE)
              .map((b) => `${b.label} — ${b.hint}`)
              .join('\n')}
            className="cursor-help underline decoration-dotted underline-offset-2"
          >
            Когда применяется правка
          </span>
        }
      />
      <ul className="max-h-[70vh] divide-y divide-line overflow-y-auto">
        {files.map((f) => {
          const badge = BEHAVIOR_BADGE[f.behavior];
          return (
            <li key={f.name}>
              <button
                type="button"
                aria-current={selected === f.name || undefined}
                onClick={() => onSelect(f.name)}
                title={f.name}
                className={`flex min-h-9 w-full items-center pointer-coarse:min-h-10 justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors duration-150 hover:bg-raised/40 ${
                  selected === f.name ? 'bg-raised' : ''
                } ${f.exists ? '' : 'text-ink-3'}`}
              >
                <span className="min-w-0 break-all font-mono">{f.name}</span>
                <span className="flex shrink-0 items-center gap-1">
                  {f.unreadable ? (
                    <Badge tone="crit" size="sm" title="Панель не смогла прочитать файл с диска">
                      не читается
                    </Badge>
                  ) : !f.exists ? (
                    <Badge
                      tone="neutral"
                      size="sm"
                      title={
                        readOnly
                          ? 'Файла нет в последней копии с игрового хоста'
                          : 'Файла нет на диске; сохранение создаст его'
                      }
                    >
                      нет файла
                    </Badge>
                  ) : null}
                  {driftItems.some((d) => d.name === f.name) ? (
                    <span data-testid="file-drift-marker">
                      <Badge tone="crit" size="sm" title="Изменён на диске вне панели">
                        изменён
                      </Badge>
                    </span>
                  ) : null}
                  <Badge tone={badge.tone} size="sm" title={badge.hint}>
                    {badge.label}
                  </Badge>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
});
