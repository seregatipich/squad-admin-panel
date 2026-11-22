'use client';
import { useId, useMemo, useState } from 'react';
import { TemplatePicker } from '@/components/TemplatePicker';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  FieldRow,
  IconButton,
  InlineBanner,
  Modal,
  PageHeader,
  Select,
  Skeleton,
  Switch,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Textarea,
  TextInput,
  Th,
  TrashIcon,
} from '@/components/ui';
import { apiFetch, apiSend } from '@/lib/api';
import { describeKnownError } from '@/lib/api-error-text';
import { describeLoadError } from '@/lib/load-error';
import { hasPermission, useMe } from '@/lib/me-context';
import {
  CATEGORY_LABELS,
  describeTemplateAudience,
  LOCALE_LABELS,
  MESSAGE_BODY_MAX,
  MESSAGE_TEMPLATE_CATEGORIES,
  MESSAGE_TEMPLATE_LOCALES,
  type MessageTemplate,
  type MessageTemplateCategory,
  type MessageTemplateLocale,
  substituteTokens,
} from '@/lib/messageTemplates';
import { useApiResource } from '@/lib/use-polled-resource';

interface DraftForm {
  title: string;
  body: string;
  category: MessageTemplateCategory;
  locale: MessageTemplateLocale;
  sortOrder: number;
}

const EMPTY_DRAFT: DraftForm = {
  title: '',
  body: '',
  category: 'warn',
  locale: 'ru',
  sortOrder: 0,
};

/** Upper bound of `sort_order` accepted by the API (`z.number().int().min(0).max(100000)`). */
const SORT_ORDER_MAX = 100_000;

/** Russian text for the machine codes the message-templates API answers with. */
const TEMPLATE_ERROR_TEXT: Record<string, string> = {
  template_not_found: 'Шаблон не найден — возможно, его уже удалили.',
  insert_failed: 'Шаблон не удалось сохранить.',
  forbidden: 'Недостаточно прав.',
  unauthenticated: 'Сессия истекла, войдите заново.',
};

const NO_TEMPLATES: MessageTemplate[] = [];

export default function MessageTemplatesPage() {
  const templatesRead = useApiResource<MessageTemplate[]>('/api/v1/message-templates');
  const { setData: setTemplates } = templatesRead;
  const templates = templatesRead.data ?? NO_TEMPLATES;
  const loading = templatesRead.loading;
  const { me } = useMe();
  const [draft, setDraft] = useState<DraftForm>(EMPTY_DRAFT);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionMsg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [samplePlayer, setSamplePlayer] = useState('Игрок42');
  const [sampleServer, setSampleServer] = useState('Squad #1');
  const [composed, setComposed] = useState('');
  const [pendingDelete, setPendingDelete] = useState<MessageTemplate | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const formId = useId();

  const canEdit = hasPermission(me, 'message_template:manage');
  const msg: typeof actionMsg = templatesRead.error
    ? { kind: 'err', text: describeKnownError(templatesRead.error, TEMPLATE_ERROR_TEXT) }
    : actionMsg;
  const sampleContext = useMemo(
    () => ({ player: samplePlayer, server: sampleServer }),
    [samplePlayer, sampleServer],
  );

  async function loadTemplates() {
    setTemplates(await apiFetch<MessageTemplate[]>('/api/v1/message-templates'));
  }

  function resetDraft() {
    setDraft(EMPTY_DRAFT);
    setEditingId(null);
    setFormOpen(false);
  }

  function openCreate() {
    setDraft(EMPTY_DRAFT);
    setEditingId(null);
    setMsg(null);
    setFormOpen(true);
  }

  function startEdit(template: MessageTemplate) {
    setEditingId(template.id);
    setDraft({
      title: template.title,
      body: template.body,
      category: template.category,
      locale: template.locale,
      sortOrder: template.sort_order,
    });
    setMsg(null);
    setFormOpen(true);
  }

  async function submitDraft(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!draft.title.trim()) {
      setMsg({ kind: 'err', text: 'Укажите название шаблона.' });
      return;
    }
    if (!draft.body.trim()) {
      setMsg({ kind: 'err', text: 'Текст шаблона не может быть пустым.' });
      return;
    }
    if (draft.body.length > MESSAGE_BODY_MAX) {
      setMsg({ kind: 'err', text: `Текст длиннее ${MESSAGE_BODY_MAX} символов.` });
      return;
    }
    if (
      !Number.isInteger(draft.sortOrder) ||
      draft.sortOrder < 0 ||
      draft.sortOrder > SORT_ORDER_MAX
    ) {
      setMsg({ kind: 'err', text: `Порядок — целое число от 0 до ${SORT_ORDER_MAX}.` });
      return;
    }
    setBusy(true);
    setMsg(null);
    const payload = {
      title: draft.title.trim(),
      body: draft.body,
      category: draft.category,
      locale: draft.locale,
      sort_order: draft.sortOrder,
    };
    try {
      await apiSend(
        editingId ? `/api/v1/message-templates/${editingId}` : '/api/v1/message-templates',
        { method: editingId ? 'PATCH' : 'POST', json: payload },
      );
    } catch (e) {
      setMsg({ kind: 'err', text: describeKnownError(e, TEMPLATE_ERROR_TEXT) });
      setBusy(false);
      return;
    }
    // The write is committed: clear the form before the reload, so a failed
    // reload cannot leave the filled draft behind to be submitted twice.
    resetDraft();
    try {
      await loadTemplates();
      setMsg({ kind: 'ok', text: editingId ? 'Шаблон обновлён.' : 'Шаблон создан.' });
    } catch (e) {
      setMsg({
        kind: 'err',
        text: `${editingId ? 'Шаблон обновлён' : 'Шаблон создан'}, но список не обновился: ${describeLoadError(e)}`,
      });
    } finally {
      setBusy(false);
    }
  }

  async function setTemplateEnabled(template: MessageTemplate, isEnabled: boolean) {
    setBusy(true);
    setMsg(null);
    try {
      await apiSend(`/api/v1/message-templates/${template.id}`, {
        method: 'PATCH',
        json: { is_enabled: isEnabled },
      });
      await loadTemplates();
    } catch (e) {
      setMsg({ kind: 'err', text: describeKnownError(e, TEMPLATE_ERROR_TEXT) });
    } finally {
      setBusy(false);
    }
  }

  async function deleteTemplate(template: MessageTemplate) {
    setBusy(true);
    setMsg(null);
    try {
      await apiSend(`/api/v1/message-templates/${template.id}`, { method: 'DELETE' });
      if (editingId === template.id) resetDraft();
      await loadTemplates();
      setMsg({ kind: 'ok', text: 'Шаблон удалён.' });
    } catch (e) {
      setMsg({ kind: 'err', text: describeKnownError(e, TEMPLATE_ERROR_TEXT) });
    } finally {
      setBusy(false);
      setPendingDelete(null);
    }
  }

  const bodyPreview = substituteTokens(draft.body, sampleContext);
  const bodyAudience = describeTemplateAudience(draft.body);

  return (
    <>
      <PageHeader
        title="Шаблоны сообщений"
        subtitle={
          <span title="Токены {player} и {server} подставляются при выборе шаблона в окне отправки; шаблон с подстановкой, которой в окне нет (например, {player} в объявлении), там не предлагается. Отключённые шаблоны не показываются.">
            Заготовленные фразы для модерации с подстановкой{' '}
            <code className="rounded-ctl bg-raised px-1 font-mono">{'{player}'}</code> и{' '}
            <code className="rounded-ctl bg-raised px-1 font-mono">{'{server}'}</code>.
          </span>
        }
        actions={
          canEdit && !loading ? (
            <Button variant="primary" onClick={openCreate}>
              Новый шаблон
            </Button>
          ) : undefined
        }
      />

      {msg && !formOpen ? (
        <InlineBanner tone={msg.kind === 'ok' ? 'good' : 'crit'} title={msg.text} />
      ) : null}

      {loading ? (
        <Card>
          <Skeleton variant="row" count={5} label="Загрузка шаблонов сообщений" />
        </Card>
      ) : (
        <>
          <Card padding="none" as="section">
            <CardHeader
              title="Шаблоны"
              count={templates.length > 0 ? templates.length : undefined}
            />
            {templates.length === 0 ? (
              <EmptyState
                title="Шаблонов пока нет"
                description={
                  canEdit
                    ? 'Создайте первый шаблон кнопкой «Новый шаблон» — он сразу появится в композере.'
                    : 'Шаблоны создаёт администратор с правом изменения ролей.'
                }
              />
            ) : (
              <Table ariaLabel="Шаблоны сообщений">
                <TableHead>
                  <tr>
                    <Th>Название</Th>
                    <Th>Категория</Th>
                    <Th>Язык</Th>
                    <Th>Текст</Th>
                    <Th align="right">Порядок</Th>
                    <Th>Состояние</Th>
                    {canEdit ? <Th align="right">Действия</Th> : null}
                  </tr>
                </TableHead>
                <TableBody>
                  {templates.map((template) => (
                    <TableRow key={template.id}>
                      <Td>{template.title}</Td>
                      <Td className="text-ink-2">{CATEGORY_LABELS[template.category]}</Td>
                      <Td className="text-ink-2">{LOCALE_LABELS[template.locale]}</Td>
                      <Td className="max-w-md text-ink-2">
                        {/* Одна строка вместо 5–8 (§2.G): полный текст — в подсказке и в редакторе. */}
                        <span className="block truncate" title={template.body}>
                          {template.body}
                        </span>
                      </Td>
                      <Td numeric className="text-ink-3">
                        {template.sort_order}
                      </Td>
                      <Td>
                        <Badge tone={template.is_enabled ? 'good' : 'neutral'} size="sm">
                          {template.is_enabled ? 'включён' : 'отключён'}
                        </Badge>
                      </Td>
                      {canEdit ? (
                        <Td align="right">
                          <div className="flex items-center justify-end gap-2">
                            <Switch
                              label={`Включить шаблон ${template.title}`}
                              checked={template.is_enabled}
                              disabled={busy}
                              onChange={(next) => void setTemplateEnabled(template, next)}
                            />
                            <Button size="sm" disabled={busy} onClick={() => startEdit(template)}>
                              Изменить
                            </Button>
                            <IconButton
                              icon={<TrashIcon />}
                              label={`Удалить шаблон ${template.title}`}
                              size="sm"
                              tone="destructive"
                              disabled={busy}
                              onClick={() => setPendingDelete(template)}
                            />
                          </div>
                        </Td>
                      ) : null}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Card>

          <Card padding="none" as="section">
            <CardHeader
              title="Пробный композер"
              description="Выбор шаблона подставляет токены и заполняет поле. Отключённые шаблоны здесь не показываются."
            />
            <CardBody className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <FieldRow label="Имя игрока — {player}">
                  <TextInput
                    value={samplePlayer}
                    onChange={(e) => setSamplePlayer(e.target.value)}
                  />
                </FieldRow>
                <FieldRow label="Название сервера — {server}">
                  <TextInput
                    value={sampleServer}
                    onChange={(e) => setSampleServer(e.target.value)}
                  />
                </FieldRow>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="max-h-80 overflow-y-auto pr-1">
                  <TemplatePicker
                    templates={templates}
                    context={sampleContext}
                    onSelect={setComposed}
                  />
                </div>
                <FieldRow label="Итоговое сообщение">
                  <Textarea
                    value={composed}
                    onChange={(e) => setComposed(e.target.value)}
                    rows={6}
                    placeholder="Выберите шаблон слева…"
                  />
                </FieldRow>
              </div>
            </CardBody>
          </Card>
        </>
      )}

      {canEdit && formOpen ? (
        <Modal
          open
          onClose={() => {
            if (!busy) resetDraft();
          }}
          title={editingId ? 'Редактировать шаблон' : 'Новый шаблон'}
          size="md"
          mobileFullscreen
          closeLabel="Закрыть окно"
          footer={
            <>
              <Button onClick={resetDraft} disabled={busy}>
                Отмена
              </Button>
              <Button type="submit" form={formId} variant="primary" loading={busy}>
                {editingId ? 'Сохранить' : 'Создать'}
              </Button>
            </>
          }
        >
          <form id={formId} onSubmit={submitDraft} className="space-y-4">
            {msg ? (
              <InlineBanner tone={msg.kind === 'ok' ? 'good' : 'crit'} title={msg.text} />
            ) : null}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
              <FieldRow label="Название" className="sm:col-span-2">
                <TextInput
                  value={draft.title}
                  onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
                  maxLength={120}
                />
              </FieldRow>
              <FieldRow label="Категория">
                <Select
                  value={draft.category}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      category: e.target.value as MessageTemplateCategory,
                    }))
                  }
                >
                  {MESSAGE_TEMPLATE_CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {CATEGORY_LABELS[category]}
                    </option>
                  ))}
                </Select>
              </FieldRow>
              <FieldRow label="Язык">
                <Select
                  value={draft.locale}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      locale: e.target.value as MessageTemplateLocale,
                    }))
                  }
                >
                  {MESSAGE_TEMPLATE_LOCALES.map((locale) => (
                    <option key={locale} value={locale}>
                      {LOCALE_LABELS[locale]}
                    </option>
                  ))}
                </Select>
              </FieldRow>
            </div>

            <FieldRow
              label="Текст"
              hint={
                <>
                  <span className={draft.body.length > MESSAGE_BODY_MAX ? 'text-crit' : ''}>
                    {draft.body.length} / {MESSAGE_BODY_MAX}
                  </span>
                  {draft.body ? (
                    <>
                      {' · Предпросмотр: '}
                      <span className="text-ink-2">{bodyPreview}</span>
                    </>
                  ) : null}
                  {bodyAudience ? <span className="block">{bodyAudience}</span> : null}
                </>
              }
            >
              <Textarea
                value={draft.body}
                onChange={(e) => setDraft((d) => ({ ...d, body: e.target.value }))}
                maxLength={MESSAGE_BODY_MAX}
                rows={3}
                placeholder="{player}, освободите технику без экипажа на {server}."
              />
            </FieldRow>

            <FieldRow label="Порядок" className="max-w-[8rem]">
              <TextInput
                type="number"
                min={0}
                max={SORT_ORDER_MAX}
                step={1}
                value={draft.sortOrder}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, sortOrder: Number(e.target.value) || 0 }))
                }
              />
            </FieldRow>
          </form>
        </Modal>
      ) : null}

      <AlertDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title="Удалить шаблон"
        body={
          pendingDelete
            ? `Шаблон «${pendingDelete.title}» будет удалён без возможности восстановления и пропадёт из композера.`
            : ''
        }
        confirmLabel="Удалить шаблон"
        busy={busy && pendingDelete !== null}
        onConfirm={() => {
          if (pendingDelete) void deleteTemplate(pendingDelete);
        }}
      />
    </>
  );
}
