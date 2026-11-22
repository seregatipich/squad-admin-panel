'use client';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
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
  Textarea,
  TextInput,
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
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // На телефоне и планшете шаблон стоит под списком: после тапа прокручиваем к нему (ревью П5 W9).
  const detailRef = useRef<HTMLDivElement>(null);
  const scrollToDetailRef = useRef(false);
  useEffect(() => {
    if (selectedId === null || !scrollToDetailRef.current) return;
    scrollToDetailRef.current = false;
    if (typeof window.matchMedia !== 'function') return;
    if (!window.matchMedia('(max-width: 1023px)').matches) return;
    detailRef.current?.scrollIntoView?.({ block: 'start' });
  }, [selectedId]);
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

  /** Выбранный в списке шаблон; по умолчанию — первый, пока выбор не сделан или шаблон удалён. */
  const selected = templates.find((template) => template.id === selectedId) ?? templates[0] ?? null;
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
          {/* Split-view (§2.G): слева список по категориям, справа выбранный шаблон с превью и композер. */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-start">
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
                <nav aria-label="Шаблоны сообщений" className="pb-2">
                  {MESSAGE_TEMPLATE_CATEGORIES.map((category) => {
                    const group = templates.filter((template) => template.category === category);
                    if (group.length === 0) return null;
                    return (
                      <section key={category} aria-label={CATEGORY_LABELS[category]}>
                        <h3 className="px-4 pt-3 pb-1 text-2xs font-medium uppercase tracking-wide text-ink-3">
                          {CATEGORY_LABELS[category]}
                        </h3>
                        <ul>
                          {group.map((template) => {
                            const active = template.id === selected?.id;
                            return (
                              <li key={template.id}>
                                <button
                                  type="button"
                                  aria-pressed={active}
                                  onClick={() => {
                                    scrollToDetailRef.current = true;
                                    setSelectedId(template.id);
                                  }}
                                  className={`flex w-full items-center gap-3 px-4 py-2 text-left transition-colors duration-150 hover:bg-raised pointer-coarse:min-h-11 ${
                                    active
                                      ? 'bg-raised shadow-[inset_2px_0_0_var(--color-accent)]'
                                      : ''
                                  }`}
                                >
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm text-ink">
                                      {template.title}
                                    </span>
                                    <span
                                      className="block truncate text-xs text-ink-3"
                                      title={template.body}
                                    >
                                      {template.body.split('\n')[0]}
                                    </span>
                                  </span>
                                  <span className="shrink-0 text-2xs text-ink-3">
                                    {LOCALE_LABELS[template.locale]}
                                  </span>
                                  <Badge tone={template.is_enabled ? 'good' : 'neutral'} size="sm">
                                    {template.is_enabled ? 'включён' : 'отключён'}
                                  </Badge>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </section>
                    );
                  })}
                </nav>
              )}
            </Card>

            <div
              ref={detailRef}
              className="flex min-w-0 scroll-mt-16 flex-col gap-4 lg:sticky lg:top-[calc(var(--chrome-h,48px)+1rem)]"
            >
              {selected ? (
                <Card padding="none" as="section" aria-label="Выбранный шаблон">
                  <CardHeader
                    title={selected.title}
                    description={`${CATEGORY_LABELS[selected.category]} · ${LOCALE_LABELS[selected.locale]} · порядок ${selected.sort_order}`}
                    actions={
                      canEdit ? (
                        <div className="flex items-center gap-2">
                          <Switch
                            label={`Включить шаблон ${selected.title}`}
                            checked={selected.is_enabled}
                            disabled={busy}
                            onChange={(next) => void setTemplateEnabled(selected, next)}
                          />
                          <Button size="sm" disabled={busy} onClick={() => startEdit(selected)}>
                            Изменить
                          </Button>
                          <IconButton
                            icon={<TrashIcon />}
                            label={`Удалить шаблон ${selected.title}`}
                            size="sm"
                            tone="destructive"
                            disabled={busy}
                            onClick={() => setPendingDelete(selected)}
                          />
                        </div>
                      ) : undefined
                    }
                  />
                  <CardBody className="space-y-3">
                    <p className="whitespace-pre-wrap break-words text-sm text-ink-2">
                      {selected.body}
                    </p>
                    <div className="rounded-ctl border border-line bg-raised px-3 py-2">
                      <p className="text-2xs uppercase tracking-wide text-ink-3">Предпросмотр</p>
                      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-ink">
                        {substituteTokens(selected.body, sampleContext)}
                      </p>
                      {describeTemplateAudience(selected.body) ? (
                        <p className="mt-1 text-xs text-ink-3">
                          {describeTemplateAudience(selected.body)}
                        </p>
                      ) : null}
                    </div>
                  </CardBody>
                </Card>
              ) : null}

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
                        placeholder="Выберите шаблон в списке…"
                      />
                    </FieldRow>
                  </div>
                </CardBody>
              </Card>
            </div>
          </div>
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
