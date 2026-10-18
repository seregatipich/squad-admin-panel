'use client';
import {
  Badge,
  Button,
  CardHeader,
  DateTime,
  EmptyState,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '@/components/ui';
import type { Version } from './config-model';
import { MonacoDiff } from './monaco';

/**
 * История версий файла и сравнение версии с текущим содержимым.
 *
 * Самая новая версия, чей sha256 совпадает с файлом на диске, помечена «текущая»: сравнивать
 * её не с чем, а восстанавливать бессмысленно, поэтому кнопок у неё нет.
 *
 * @param currentSha sha256 файла на диске, из которого загружен редактор; `null`, если файла нет.
 * @param currentContent Сохранённый текст файла (без BOM, с единым EOL, как в редакторе);
 *   с ним сравнивается выбранная версия.
 */
export function HistoryView(props: {
  versions: Version[];
  currentSha: string | null;
  loading: boolean;
  diffFrom: string | null;
  diffFromContent: string;
  currentContent: string;
  onOpenDiff: (vid: string) => void;
  onCloseDiff: () => void;
  onRestore: (vid: string) => void;
  restoring: string | null;
  /** `false` прячет «Восстановить»: API отвечает 400 на restore этого файла. */
  canRestore: boolean;
}) {
  if (props.diffFrom) {
    return (
      <div>
        <CardHeader
          title={`Сравнение: версия ${props.diffFrom.slice(0, 8)} → текущая на диске`}
          actions={
            <Button size="sm" variant="ghost" onClick={props.onCloseDiff}>
              Закрыть сравнение
            </Button>
          }
        />
        <MonacoDiff
          height="65vh"
          language="ini"
          theme="vs-dark"
          original={props.diffFromContent}
          modified={props.currentContent}
          options={{
            readOnly: true,
            minimap: { enabled: false },
            fontSize: 13,
            renderSideBySide: true,
            scrollBeyondLastLine: false,
          }}
        />
      </div>
    );
  }

  if (props.loading && props.versions.length === 0) {
    return (
      <div className="p-4">
        <SkeletonTable rows={6} cols={5} label="Загружаем историю версий" />
      </div>
    );
  }

  if (props.versions.length === 0) {
    return (
      <EmptyState
        title="История пуста"
        description="Файл ещё ни разу не сохранялся через панель — первая версия появится после первого сохранения."
      />
    );
  }

  return (
    <Table dense maxHeight="68vh" ariaLabel="История версий файла">
      <TableHead>
        <TableRow>
          <Th>Когда</Th>
          <Th>Автор</Th>
          <Th>Сообщение</Th>
          <Th>SHA-256</Th>
          <Th align="right">Действия</Th>
        </TableRow>
      </TableHead>
      <TableBody>
        {props.versions.map((v, index) => {
          const isCurrent = index === 0 && v.sha256 === props.currentSha;
          return (
            <TableRow key={v.id}>
              <Td className="whitespace-nowrap tabular-nums">
                <DateTime value={v.created_at} />
              </Td>
              <Td>{v.author_canonical_name === 'system' ? 'панель' : v.author_canonical_name}</Td>
              <Td>{v.message ?? <span className="text-ink-3">без сообщения</span>}</Td>
              <Td className="font-mono text-ink-3">{v.sha256?.slice(0, 12)}</Td>
              <Td align="right">
                {isCurrent ? (
                  <Badge tone="good" size="sm" title="Эта версия сейчас лежит на диске">
                    текущая
                  </Badge>
                ) : (
                  <span className="flex items-center justify-end gap-1">
                    <Button size="sm" variant="plain" onClick={() => props.onOpenDiff(v.id)}>
                      Сравнить с текущей
                    </Button>
                    {props.canRestore ? (
                      <Button
                        size="sm"
                        loading={props.restoring === v.id}
                        disabled={props.restoring !== null}
                        onClick={() => props.onRestore(v.id)}
                      >
                        Восстановить
                      </Button>
                    ) : null}
                  </span>
                )}
              </Td>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
