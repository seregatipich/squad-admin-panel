'use client';

import { useId, useState } from 'react';
import { MarkTypeIcon } from '@/components/MarkTypeIcon';
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  InlineBanner,
  PageHeader,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  TextInput,
  Th,
} from '@/components/ui';
import { apiSend } from '@/lib/api';
import { describeKnownError } from '@/lib/api-error-text';
import { itemsOf, MARK_TYPES_PATH, type MarkItems, type MarkTypeView } from '@/lib/marks';
import { hasPermission, useMe } from '@/lib/me-context';
import { invalidateReadCache } from '@/lib/read-cache';
import { useApiResource } from '@/lib/use-polled-resource';

/** `CreateMarkType.code`: `[a-z0-9_.-]{1,64}`. */
const CODE_PATTERN = /^[a-z0-9_.-]{1,64}$/;

const ERROR_TEXT: Record<string, string> = {
  forbidden: 'Недостаточно прав для изменения типов меток.',
  mark_type_exists: 'Тип с таким кодом уже есть.',
  invalid_args: 'Проверьте код и название.',
  not_found: 'Типа уже нет — список обновлён.',
};

/**
 * Mark types (`GET/POST /mark-types`, `PATCH /mark-types/{code}`). garnison-backend keeps only
 * `{code, title, active}`: tone and icon come from the local dictionary (`components/mark-style.ts`),
 * there is no order, and a type is retired instead of deleted.
 */
export default function MarkTypesPage() {
  const { me } = useMe();
  const canEdit = hasPermission(me, 'role:edit');
  const read = useApiResource<MarkItems<MarkTypeView>>(MARK_TYPES_PATH);
  const types = itemsOf(read.data);
  const [code, setCode] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const codeId = useId();
  const titleId = useId();
  const codeValid = CODE_PATTERN.test(code);

  async function run(key: string, send: () => Promise<unknown>) {
    setBusy(key);
    setError(null);
    try {
      await send();
      invalidateReadCache(MARK_TYPES_PATH);
      await read.refresh();
      return true;
    } catch (e) {
      setError(describeKnownError(e, ERROR_TEXT));
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function create() {
    if (!codeValid || title.trim() === '') return;
    const ok = await run('create', () =>
      apiSend(MARK_TYPES_PATH, { method: 'POST', json: { code, title: title.trim() } }),
    );
    if (ok) {
      setCode('');
      setTitle('');
    }
  }

  const toggle = (type: MarkTypeView) =>
    run(type.code, () =>
      apiSend(`${MARK_TYPES_PATH}/${encodeURIComponent(type.code)}`, {
        method: 'PATCH',
        json: { active: !type.active },
      }),
    );

  return (
    <div className="space-y-4">
      <PageHeader
        title="Типы меток"
        subtitle="Код метки задаётся один раз; выведенный тип нельзя поставить, но старые метки с ним остаются."
      />
      {read.error ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить типы меток"
          description={read.errorMessage ?? undefined}
          action={
            <Button size="sm" onClick={() => void read.refresh()}>
              Повторить
            </Button>
          }
        />
      ) : null}
      {error ? (
        <InlineBanner
          tone="crit"
          title={error}
          onDismiss={() => setError(null)}
          dismissLabel="Скрыть сообщение"
        />
      ) : null}

      {canEdit ? (
        <Card>
          <CardHeader title="Новый тип" />
          <div className="flex flex-wrap items-end gap-2 p-3">
            <label htmlFor={codeId} className="flex flex-col gap-1 text-xs text-ink-3">
              Код
              <TextInput
                id={codeId}
                size="sm"
                value={code}
                onChange={(e) => setCode(e.target.value.trim().toLowerCase())}
                placeholder="aimbot"
                maxLength={64}
                aria-invalid={code !== '' && !codeValid ? true : undefined}
              />
            </label>
            <label htmlFor={titleId} className="flex flex-1 flex-col gap-1 text-xs text-ink-3">
              Название
              <TextInput
                id={titleId}
                size="sm"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Aimbot"
              />
            </label>
            <Button
              size="sm"
              variant="primary"
              disabled={!codeValid || title.trim() === '' || busy !== null}
              loading={busy === 'create'}
              onClick={() => void create()}
            >
              Создать
            </Button>
          </div>
          {code !== '' && !codeValid ? (
            <p className="px-3 pb-3 text-2xs text-crit">
              Код: латиница в нижнем регистре, цифры, «_», «.», «-», до 64 символов.
            </p>
          ) : null}
        </Card>
      ) : null}

      <Card padding="none">
        <CardHeader title="Типы" count={types.length} />
        {read.loading && !read.data ? (
          <div className="p-3">
            <SkeletonTable rows={6} cols={3} label="Загрузка типов меток" />
          </div>
        ) : types.length === 0 ? (
          read.error ? null : (
            <EmptyState title="Типов пока нет" />
          )
        ) : (
          <Table ariaLabel="Типы меток">
            <TableHead>
              <tr>
                <Th>Код</Th>
                <Th>Название</Th>
                <Th>Статус</Th>
                {canEdit ? (
                  <Th align="right">
                    <span className="sr-only">Действия</span>
                  </Th>
                ) : null}
              </tr>
            </TableHead>
            <TableBody>
              {types.map((type) => (
                <TableRow key={type.code}>
                  <Td className="whitespace-nowrap font-mono text-xs text-ink-2">
                    <span className="inline-flex items-center gap-1.5">
                      <MarkTypeIcon code={type.code} className="size-3.5" aria-hidden />
                      {type.code}
                    </span>
                  </Td>
                  <Td>{type.title}</Td>
                  <Td className="whitespace-nowrap text-ink-3">
                    {type.active ? 'используется' : 'выведен'}
                  </Td>
                  {canEdit ? (
                    <Td align="right">
                      <Button
                        size="sm"
                        disabled={busy !== null}
                        loading={busy === type.code}
                        onClick={() => void toggle(type)}
                      >
                        {type.active ? 'Вывести' : 'Вернуть'}
                      </Button>
                    </Td>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>
    </div>
  );
}
