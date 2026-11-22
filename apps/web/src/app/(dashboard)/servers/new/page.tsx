'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LogConsole } from '@/components/LogConsole';
import {
  Button,
  ButtonLink,
  Card,
  CardHeader,
  FieldRow,
  GroupedRow,
  InlineBanner,
  PageContainer,
  PageHeader,
  TextInput,
} from '@/components/ui';
import { type ApiError, apiResult } from '@/lib/api';
import { isRecord } from '@/lib/json-guards';
import { type ParsedNumber, parseWholeNumber } from '../form-numbers';
import { describeServerApiError, serverErrorMessage } from '../server-errors';
import { nameToSlug, sanitizeSlug } from './_slug';

interface ProgressLine {
  ts: string;
  step: string;
  stream?: 'stdout' | 'stderr';
  message: string;
}

/** A non-empty `step`/`message`/`ts` frame, as `/install/ws` sends for each progress line. */
function isProgressLine(value: unknown): value is ProgressLine {
  return (
    isRecord(value) &&
    typeof value.step === 'string' &&
    value.step !== '' &&
    typeof value.message === 'string' &&
    value.message !== '' &&
    typeof value.ts === 'string' &&
    value.ts !== ''
  );
}

interface CreateResponse {
  id: string;
  status: string;
}

/** Числовые поля мастера хранят сырую строку (`Number('')` равно 0); в числа её превращает {@link readNumbers} при отправке. */
const DEFAULT_PORTS = {
  game_port: '7787',
  query_port: '27165',
  beacon_port: '15000',
  rcon_port: '21114',
};

const DISPLAY_NAME_MAX = 120;

/** Подпись и допустимый диапазон числового поля мастера. */
type NumberSpec = readonly [label: string, min: number, max: number];

const INSTALL_NUMBER_SPECS = {
  game_port: ['Игровой порт (UDP)', 1024, 65_535],
  query_port: ['Порт запросов (UDP)', 1024, 65_535],
  beacon_port: ['Порт beacon (UDP)', 1024, 65_535],
  rcon_port: ['RCON (TCP)', 1024, 65_535],
  max_players: ['Макс. игроков', 1, 100],
} as const satisfies Record<string, NumberSpec>;

const EXTERNAL_NUMBER_SPECS = {
  rcon_port: ['Порт RCON (TCP)', 1, 65_535],
  query_port: ['Порт запросов (UDP, A2S)', 1, 65_535],
  game_port: ['Игровой порт (UDP)', 1, 65_535],
  max_players: ['Макс. игроков', 1, 100],
} as const satisfies Record<string, NumberSpec>;

/**
 * Превращает строки числовых полей в числа.
 *
 * @returns Числа по ключам или русское сообщение о первом неверном поле.
 */
function readNumbers<K extends string>(
  raw: Record<NoInfer<K>, string>,
  specs: Record<K, NumberSpec>,
): { ok: true; values: Record<K, number> } | { ok: false; message: string } {
  const values = {} as Record<K, number>;
  for (const key of Object.keys(specs) as K[]) {
    const [label, min, max] = specs[key];
    const parsed: ParsedNumber = parseWholeNumber(raw[key], label, min, max);
    if (!parsed.ok) return parsed;
    values[key] = parsed.value;
  }
  return { ok: true, values };
}

/** Проверка названия на стороне клиента: те же правила, что в схеме API. */
function displayNameProblem(name: string): string | null {
  if (name.trim() === '' || name.length > DISPLAY_NAME_MAX) {
    return `Название обязательно и не длиннее ${DISPLAY_NAME_MAX} символов.`;
  }
  if (/[\r\n"]/.test(name)) return 'Название не должно содержать кавычек и переводов строки.';
  return null;
}

/**
 * Сообщение об отказе API при создании сервера: сначала код `error`, затем
 * поле, на которое пожаловалась валидация схемы; английский `message` API
 * оператору не показывается.
 */
function creationErrorMessage(error: ApiError): string {
  const body = error.jsonBody<{ message?: string; error?: string }>();
  const known = serverErrorMessage(body?.error);
  if (known) return known;
  const msg = body?.message ?? '';
  if (msg.includes('body/slug')) {
    return 'Идентификатор должен начинаться с латинской буквы или цифры (a-z, 0-9, дефис).';
  }
  if (msg.includes('body/display_name')) {
    return `Название обязательно, не длиннее ${DISPLAY_NAME_MAX} символов и не содержит кавычек и переводов строки.`;
  }
  if (msg.includes('body/rcon_host')) return 'Адрес RCON — имя хоста или IP без схемы и порта.';
  if (msg.includes('must all be distinct')) return serverErrorMessage('duplicate_ports') ?? msg;
  return describeServerApiError(error);
}

/** Заголовок шага установки. Порядок ключей — порядок шагов мастера. */
const STAGE_TITLE = {
  installing: 'Установка…',
  done: 'Готово',
  error: 'Ошибка установки',
} as const;

/**
 * Два способа добавить сервер: развернуть контейнер на хосте панели или
 * подключить уже работающий сервер по RCON. У второго нет установки — панель
 * лишь сохраняет адрес и пароль, а worker-rcon начинает опрос сам.
 */
type Mode = 'install' | 'external';

const MODE_OPTIONS = [
  {
    value: 'install',
    title: 'Установить на этом хосте',
    body: 'Панель скачает файлы игры и поднимет контейнер. Нужны четыре свободных порта.',
  },
  {
    value: 'external',
    title: 'Подключить существующий',
    body: 'Сервер уже работает. Панель подключится по RCON: игроки, карта, кик, бан и смена карты.',
  },
] as const;

/** Порядок подписей — порядок шагов мастера до экрана установки. */
const WIZARD_LABELS = ['Способ', 'Имя', 'Сеть', 'Проверка'] as const;

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Заголовок текущего шага: один вопрос, без списка всех полей сразу. */
function wizardTitle(mode: Mode, index: number): string {
  if (index === 0) return 'Как добавить сервер?';
  if (index === 1) return 'Как назвать сервер?';
  if (index === 2) return mode === 'install' ? 'Какие порты открыть?' : 'Как подключиться по RCON?';
  return 'Проверьте перед созданием';
}

/** Короткое пояснение под вопросом шага. */
function wizardLead(mode: Mode, index: number): string {
  if (index === 0) {
    return 'Один вопрос на шаг. К предыдущим шагам можно вернуться до подтверждения.';
  }
  if (index === 1) {
    return 'Название видно операторам. Идентификатор попадает в пути на хосте: латиница, цифры и дефис.';
  }
  if (index === 2 && mode === 'install') {
    return 'Порты должны быть свободны и отличаться друг от друга. Для первого сервера на хосте оставьте значения по умолчанию.';
  }
  if (index === 2) {
    return 'Хост сервера должен принимать TCP с адреса панели на порт RCON. Пароль берётся из Rcon.cfg и хранится зашифрованным.';
  }
  if (mode === 'install') {
    return 'После подтверждения панель создаст запись и начнёт установку. Это может занять несколько минут.';
  }
  return 'После подтверждения панель сохранит подключение и откроет страницу сервера. Игровой процесс не прерывается.';
}

/** Название и идентификатор: те же правила, что у схемы API, до ухода с шага «Имя». */
function identityProblem(displayName: string, slug: string): string | null {
  const name = displayNameProblem(displayName);
  if (name) return name;
  if (!SLUG_PATTERN.test(slug)) {
    return 'Идентификатор должен начинаться с латинской буквы или цифры (a-z, 0-9, дефис).';
  }
  return null;
}

const EXTERNAL_DEFAULTS = {
  rcon_host: '',
  rcon_port: '21114',
  rcon_password: '',
  query_port: '27165',
  game_port: '7787',
  max_players: '100',
};

export default function NewServerWizard() {
  const router = useRouter();
  // `?retry=<server id>` re-runs the install of a pending or failed server
  // (linked from the server list and the settings page).
  const retryId = useSearchParams().get('retry');
  const retryStarted = useRef(false);
  const [mode, setMode] = useState<Mode>('install');
  /** Индекс шага мастера: способ → имя → сеть → проверка. Установка — уже `step`, не этот индекс. */
  const [formStep, setFormStep] = useState(0);
  /** Дальше этого индекса шаги ещё закрыты: вперёд только через «Далее». */
  const [unlocked, setUnlocked] = useState(0);
  const [step, setStep] = useState<'form' | 'installing' | 'done' | 'error'>('form');
  const [external, setExternal] = useState({
    display_name: '',
    slug: '',
    slug_touched: false,
    ...EXTERNAL_DEFAULTS,
  });
  const [form, setForm] = useState({
    display_name: '',
    slug: '',
    slug_touched: false,
    ...DEFAULT_PORTS,
    max_players: '20',
  });
  const [serverId, setServerId] = useState<string | null>(null);
  const [lines, setLines] = useState<ProgressLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);

  // Closes a still-open install-progress socket on unmount.
  useEffect(() => {
    return () => {
      wsRef.current?.close();
    };
  }, []);

  /**
   * Запускает (или повторяет) установку уже созданного сервера и подключает
   * сокет прогресса. Повтор возможен, пока сервер в статусе `pending` или
   * `failed`: API не даёт переустановить уже установленный.
   */
  const startInstall = useCallback(async (id: string) => {
    wsRef.current?.close();
    wsRef.current = null;
    setError(null);
    setLines([]);
    setStep('installing');
    let install: Awaited<ReturnType<typeof apiResult<unknown>>>;
    try {
      install = await apiResult<unknown>(`/api/v1/servers/${id}/install`, {
        method: 'POST',
        json: {},
        discardBody: true,
      });
    } catch (err) {
      setError(`Не удалось запустить установку: ${describeServerApiError(err)}`);
      setStep('error');
      return;
    }
    if (!install.ok) {
      const body = install.error.jsonBody<{ error?: string }>();
      setError(
        body?.error === 'depot_update_in_progress'
          ? 'Сервер создан, но установка не запущена: сейчас идёт обновление файлов игры. Дождитесь его окончания.'
          : `Не удалось запустить установку: ${describeServerApiError(install.error)}`,
      );
      setStep('error');
      return;
    }
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${window.location.host}/api/v1/servers/${id}/install/ws`);
    wsRef.current = ws;
    let done = false;
    ws.onmessage = (ev) => {
      if (wsRef.current !== ws) return;
      try {
        const frame: unknown = JSON.parse(ev.data as string);
        if (!isRecord(frame)) return;
        if (frame.done) {
          done = true;
          setStep(frame.final === 'done' ? 'done' : 'error');
          ws.close();
          return;
        }
        if (frame.error) {
          done = true;
          setError(String(frame.error));
          setStep('error');
          ws.close();
          return;
        }
        if (isProgressLine(frame)) {
          setLines((prev) => [...prev, frame]);
        }
      } catch {
        // ignore bad frame
      }
    };
    ws.onerror = () => {
      if (wsRef.current !== ws) return;
      setError('Потеряно соединение с API');
      setStep('error');
    };
    // A close without a prior `done`/`error` frame (dropped connection, terminal-only replay) must not leave the wizard stuck on "Установка…".
    ws.onclose = () => {
      if (done || wsRef.current !== ws) return;
      setError('Соединение с установкой закрылось раньше отчёта о завершении');
      setStep('error');
    };
  }, []);

  useEffect(() => {
    if (!retryId || retryStarted.current) return;
    retryStarted.current = true;
    setServerId(retryId);
    void startInstall(retryId);
  }, [retryId, startInstall]);

  async function submit(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      await createAndInstall();
    } catch (err) {
      setError(`Не удалось создать сервер: ${describeServerApiError(err)}`);
      setSubmitting(false);
    }
  }

  async function createAndInstall() {
    setError(null);
    const nameProblem = identityProblem(form.display_name, form.slug);
    if (nameProblem) {
      setFormStep(1);
      setError(nameProblem);
      return;
    }
    const numbers = readNumbers(form, INSTALL_NUMBER_SPECS);
    if (!numbers.ok) {
      setFormStep(2);
      setError(numbers.message);
      return;
    }
    setSubmitting(true);
    const { slug_touched: _slugTouched, ...rest } = form;
    const payload = { ...rest, ...numbers.values };
    const res = await apiResult<CreateResponse>('/api/v1/servers', {
      method: 'POST',
      json: payload,
    });
    if (!res.ok) {
      setError(`Не удалось создать сервер: ${creationErrorMessage(res.error)}`);
      setSubmitting(false);
      return;
    }
    setServerId(res.data.id);
    setSubmitting(false);
    await startInstall(res.data.id);
  }

  async function submitExternal(e: React.SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      await connectExternal();
    } catch (err) {
      setError(`Не удалось подключить сервер: ${describeServerApiError(err)}`);
      setSubmitting(false);
    }
  }

  async function connectExternal() {
    setError(null);
    const nameProblem = identityProblem(external.display_name, external.slug);
    if (nameProblem) {
      setFormStep(1);
      setError(nameProblem);
      return;
    }
    if (external.rcon_host.trim() === '') {
      setFormStep(2);
      setError('Адрес RCON — имя хоста или IP без схемы и порта.');
      return;
    }
    if (external.rcon_password === '') {
      setFormStep(2);
      setError('Укажите пароль RCON.');
      return;
    }
    const numbers = readNumbers(external, EXTERNAL_NUMBER_SPECS);
    if (!numbers.ok) {
      setFormStep(2);
      setError(numbers.message);
      return;
    }
    setSubmitting(true);
    const { slug_touched: _slugTouched, ...rest } = external;
    const payload = { ...rest, ...numbers.values };
    const res = await apiResult<CreateResponse>('/api/v1/servers/external', {
      method: 'POST',
      json: payload,
    });
    if (!res.ok) {
      setError(`Не удалось подключить сервер: ${creationErrorMessage(res.error)}`);
      setSubmitting(false);
      return;
    }
    router.push(`/servers/${res.data.id}`);
  }

  const draft = mode === 'install' ? form : external;

  function problemAt(index: number): string | null {
    if (index === 1) return identityProblem(draft.display_name, draft.slug);
    if (index !== 2) return null;
    if (mode === 'external') {
      if (external.rcon_host.trim() === '') {
        return 'Адрес RCON — имя хоста или IP без схемы и порта.';
      }
      if (external.rcon_password === '') return 'Укажите пароль RCON.';
      const numbers = readNumbers(external, EXTERNAL_NUMBER_SPECS);
      return numbers.ok ? null : numbers.message;
    }
    const numbers = readNumbers(form, INSTALL_NUMBER_SPECS);
    return numbers.ok ? null : numbers.message;
  }

  function openStep(index: number) {
    if (index < 0 || index > unlocked) return;
    if (index > formStep) {
      const problem = problemAt(formStep);
      if (problem) {
        setError(problem);
        return;
      }
    }
    setError(null);
    setFormStep(index);
  }

  function goNext(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = problemAt(formStep);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    const next = Math.min(WIZARD_LABELS.length - 1, formStep + 1);
    setUnlocked((open) => Math.max(open, next));
    setFormStep(next);
  }

  function onWizardSubmit(event: React.SubmitEvent<HTMLFormElement>) {
    if (formStep < WIZARD_LABELS.length - 1) {
      goNext(event);
      return;
    }
    if (mode === 'install') {
      void submit(event);
      return;
    }
    void submitExternal(event);
  }

  function setDisplayName(value: string) {
    if (mode === 'install') {
      setForm((prev) => {
        const next = { ...prev, display_name: value };
        if (!prev.slug_touched) next.slug = nameToSlug(value);
        return next;
      });
      return;
    }
    setExternal((prev) => {
      const next = { ...prev, display_name: value };
      if (!prev.slug_touched) next.slug = nameToSlug(value);
      return next;
    });
  }

  function setSlug(value: string) {
    const slug = sanitizeSlug(value);
    if (mode === 'install') setForm((prev) => ({ ...prev, slug, slug_touched: true }));
    else setExternal((prev) => ({ ...prev, slug, slug_touched: true }));
  }

  const networkRows =
    mode === 'install'
      ? [
          { label: 'Игровой порт (UDP)', value: form.game_port },
          { label: 'Порт запросов (UDP)', value: form.query_port },
          { label: 'Порт beacon (UDP)', value: form.beacon_port },
          { label: 'RCON (TCP)', value: form.rcon_port },
          { label: 'Макс. игроков', value: form.max_players },
        ]
      : [
          { label: 'Адрес RCON', value: external.rcon_host || '—' },
          { label: 'Порт RCON (TCP)', value: external.rcon_port },
          { label: 'Пароль RCON', value: external.rcon_password ? 'задан, скрыт' : 'не задан' },
          { label: 'Порт запросов (UDP, A2S)', value: external.query_port },
          { label: 'Игровой порт (UDP)', value: external.game_port },
          { label: 'Макс. игроков', value: external.max_players },
        ];

  if (step === 'form') {
    return (
      <PageContainer width="reading">
        <PageHeader
          title={wizardTitle(mode, formStep)}
          backHref="/servers"
          backLabel="К списку серверов"
        />
        {error && (
          <InlineBanner
            tone="crit"
            title={
              formStep < WIZARD_LABELS.length - 1
                ? 'Проверьте шаг'
                : mode === 'install'
                  ? 'Установка не начата'
                  : 'Сервер не подключён'
            }
            description={error}
          />
        )}
        <WizardTrack current={formStep} unlocked={unlocked} onSelect={openStep} />
        <form noValidate onSubmit={onWizardSubmit} className="space-y-4">
          {formStep < 3 ? (
            <Card as="section" className="space-y-4">
              <p className="text-xs text-ink-3">{wizardLead(mode, formStep)}</p>
              {formStep === 0 && (
                <fieldset className="m-0 min-w-0 space-y-2 border-0 p-0">
                  <legend className="sr-only">Способ добавления сервера</legend>
                  {MODE_OPTIONS.map((option) => {
                    const selected = mode === option.value;
                    return (
                      <label
                        key={option.value}
                        className={`flex cursor-pointer items-start gap-3 rounded-card border p-3 ${
                          selected
                            ? 'border-accent bg-accent/10'
                            : 'border-line bg-bg hover:bg-raised'
                        }`}
                      >
                        <input
                          type="radio"
                          name="server-mode"
                          value={option.value}
                          checked={selected}
                          onChange={() => {
                            setMode(option.value);
                            setError(null);
                          }}
                          className="mt-0.5"
                        />
                        <span>
                          <span className="block text-sm font-medium text-ink">{option.title}</span>
                          <span className="mt-0.5 block text-xs text-ink-3">{option.body}</span>
                        </span>
                      </label>
                    );
                  })}
                </fieldset>
              )}
              {formStep === 1 && (
                <>
                  <FieldRow label="Название" required>
                    <TextInput
                      value={draft.display_name}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder={mode === 'install' ? 'My Squad Server' : 'RAAS/AAS #1'}
                      required
                    />
                  </FieldRow>
                  <FieldRow
                    label="Идентификатор"
                    hint="Только латиница, цифры и дефисы; первым символом — буква или цифра."
                    required
                  >
                    <TextInput
                      value={draft.slug}
                      onChange={(e) => setSlug(e.target.value)}
                      placeholder={mode === 'install' ? 'my-squad' : 'raas-1'}
                      required
                    />
                  </FieldRow>
                </>
              )}
              {formStep === 2 && mode === 'install' && (
                <>
                  <div className="grid grid-cols-2 gap-4">
                    <PortField
                      label="Игровой порт (UDP)"
                      value={form.game_port}
                      onChange={(v) => setForm({ ...form, game_port: v })}
                    />
                    <PortField
                      label="Порт запросов (UDP)"
                      value={form.query_port}
                      onChange={(v) => setForm({ ...form, query_port: v })}
                    />
                    <PortField
                      label="Порт beacon (UDP)"
                      value={form.beacon_port}
                      onChange={(v) => setForm({ ...form, beacon_port: v })}
                    />
                    <PortField
                      label="RCON (TCP)"
                      value={form.rcon_port}
                      onChange={(v) => setForm({ ...form, rcon_port: v })}
                    />
                  </div>
                  <PortField
                    label="Макс. игроков"
                    value={form.max_players}
                    onChange={(v) => setForm({ ...form, max_players: v })}
                  />
                </>
              )}
              {formStep === 2 && mode === 'external' && (
                <>
                  <div className="grid grid-cols-2 gap-4">
                    <FieldRow label="Адрес RCON" hint="Имя хоста или IP, без порта." required>
                      <TextInput
                        value={external.rcon_host}
                        onChange={(e) =>
                          setExternal({ ...external, rcon_host: e.target.value.trim() })
                        }
                        placeholder="203.0.113.10"
                        autoComplete="off"
                        required
                      />
                    </FieldRow>
                    <PortField
                      label="Порт RCON (TCP)"
                      value={external.rcon_port}
                      onChange={(v) => setExternal({ ...external, rcon_port: v })}
                    />
                  </div>
                  <FieldRow
                    label="Пароль RCON"
                    hint="Из Rcon.cfg сервера; хранится зашифрованным."
                    required
                  >
                    <TextInput
                      type="password"
                      value={external.rcon_password}
                      onChange={(e) => setExternal({ ...external, rcon_password: e.target.value })}
                      autoComplete="new-password"
                      required
                    />
                  </FieldRow>
                  <div className="grid grid-cols-2 gap-4">
                    <PortField
                      label="Порт запросов (UDP, A2S)"
                      value={external.query_port}
                      onChange={(v) => setExternal({ ...external, query_port: v })}
                    />
                    <PortField
                      label="Игровой порт (UDP)"
                      value={external.game_port}
                      onChange={(v) => setExternal({ ...external, game_port: v })}
                    />
                  </div>
                  <PortField
                    label="Макс. игроков"
                    value={external.max_players}
                    onChange={(v) => setExternal({ ...external, max_players: v })}
                  />
                </>
              )}
              <WizardActions
                divided
                showBack={formStep > 0}
                submitLabel="Далее"
                loading={false}
                onBack={() => openStep(formStep - 1)}
              />
            </Card>
          ) : (
            <>
              <p className="text-xs text-ink-3">{wizardLead(mode, formStep)}</p>
              <ReviewBlock
                title="Способ"
                editLabel="Изменить способ"
                onEdit={() => openStep(0)}
                rows={[
                  {
                    label: 'Как добавить',
                    value: MODE_OPTIONS.find((option) => option.value === mode)?.title ?? '',
                  },
                ]}
              />
              <ReviewBlock
                title="Имя"
                editLabel="Изменить имя"
                onEdit={() => openStep(1)}
                rows={[
                  { label: 'Название', value: draft.display_name },
                  { label: 'Идентификатор', value: draft.slug, mono: true },
                ]}
              />
              <ReviewBlock
                title="Сеть"
                editLabel="Изменить сеть"
                onEdit={() => openStep(2)}
                rows={networkRows.map((row) => ({ ...row, mono: true }))}
              />
              <WizardActions
                showBack
                submitLabel={mode === 'install' ? 'Установить' : 'Подключить'}
                loading={submitting}
                onBack={() => openStep(formStep - 1)}
              />
            </>
          )}
        </form>
      </PageContainer>
    );
  }

  return (
    <PageContainer width="reading">
      <PageHeader
        title={STAGE_TITLE[step]}
        backHref="/servers"
        backLabel="К списку серверов"
        meta={serverId ? <span className="font-mono">ID сервера: {serverId}</span> : undefined}
      />
      {error && <InlineBanner tone="crit" title="Ошибка установки" description={error} />}
      <LogConsole
        lines={lines}
        height="24rem"
        live={step === 'installing'}
        showStep
        emptyText="Ожидание первого сообщения…"
      />
      {step === 'done' && serverId ? (
        <div className="flex justify-end">
          <Button variant="primary" onClick={() => router.push(`/servers/${serverId}`)}>
            Открыть сервер
          </Button>
        </div>
      ) : null}
      {step === 'error' && serverId ? (
        <div className="flex justify-end gap-2">
          <ButtonLink href={`/servers/${serverId}`} variant="plain">
            Открыть сервер
          </ButtonLink>
          <Button variant="primary" onClick={() => void startInstall(serverId)}>
            Повторить установку
          </Button>
        </div>
      ) : null}
    </PageContainer>
  );
}

/** Числовое поле мастера: порт или предел игроков. Пять одинаковых полей держат один формат ввода. */
function PortField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <FieldRow label={label}>
      <TextInput type="number" value={value} onChange={(e) => onChange(e.target.value)} />
    </FieldRow>
  );
}

/** Нумерация шагов и полоса прогресса. Закрытый шаг нельзя выбрать, пока до него не дошли «Далее». */
function WizardTrack({
  current,
  unlocked,
  onSelect,
}: {
  current: number;
  unlocked: number;
  onSelect: (index: number) => void;
}) {
  return (
    <nav aria-label="Шаги создания сервера" className="space-y-2">
      {/* «Шаг N из 4» и степпер — одна строка (§2.B, P3): счётчик слева, шаги кружками справа. */}
      <div className="flex items-center gap-3">
        <span className="shrink-0 text-xs tabular-nums text-ink-3">
          {`Шаг ${current + 1} из ${WIZARD_LABELS.length}`}
        </span>
        <ol className="flex min-w-0 flex-1 items-center justify-end gap-1">
          {WIZARD_LABELS.map((label, index) => {
            const open = index <= unlocked;
            const currentStep = index === current;
            const circle = currentStep
              ? 'bg-accent text-bg'
              : open
                ? 'border border-accent text-accent'
                : 'border border-line text-ink-4';
            const body = (
              <>
                <span
                  className={`grid size-6 shrink-0 place-items-center rounded-full text-2xs font-medium ${circle}`}
                >
                  {index + 1}
                </span>
                {/* На телефоне подпись только у текущего шага, остальные — кружки. */}
                <span
                  className={`text-2xs ${currentStep ? 'font-medium text-ink' : 'text-ink-3 max-sm:sr-only'}`}
                >
                  {label}
                </span>
              </>
            );
            return (
              <li key={label} className="flex min-w-0 items-center gap-1">
                {index > 0 ? <span aria-hidden="true" className="h-px w-3 bg-line sm:w-5" /> : null}
                {open ? (
                  <button
                    type="button"
                    onClick={() => onSelect(index)}
                    aria-current={currentStep ? 'step' : undefined}
                    className="flex items-center gap-1.5 rounded-ctl px-1 py-1 hover:bg-raised pointer-coarse:min-h-10"
                  >
                    {body}
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5 px-1 py-1">{body}</div>
                )}
              </li>
            );
          })}
        </ol>
      </div>
      <div
        className="h-0.5 overflow-hidden rounded-full bg-line"
        role="progressbar"
        aria-valuemin={1}
        aria-valuemax={WIZARD_LABELS.length}
        aria-valuenow={current + 1}
        aria-label="Прогресс создания сервера"
      >
        <div
          className="h-full bg-accent transition-[width] duration-200"
          style={{ width: `${((current + 1) / WIZARD_LABELS.length) * 100}%` }}
        />
      </div>
    </nav>
  );
}

function WizardActions({
  showBack,
  submitLabel,
  loading,
  onBack,
  divided = false,
}: {
  showBack: boolean;
  submitLabel: string;
  loading: boolean;
  onBack: () => void;
  /** Линия над кнопками, когда они живут внутри карточки шага. */
  divided?: boolean;
}) {
  return (
    <div
      className={`flex items-center justify-between gap-2 ${divided ? 'border-t border-line pt-4' : ''}`}
    >
      {showBack ? (
        <Button type="button" variant="secondary" onClick={onBack}>
          Назад
        </Button>
      ) : (
        <span />
      )}
      <Button type="submit" variant="primary" loading={loading}>
        {submitLabel}
      </Button>
    </div>
  );
}

/** Блок сводки: заголовок с правкой и строки «подпись — значение». */
function ReviewBlock({
  title,
  editLabel,
  onEdit,
  rows,
}: {
  title: string;
  editLabel: string;
  onEdit: () => void;
  rows: ReadonlyArray<{ label: string; value: string; mono?: boolean }>;
}) {
  return (
    <Card padding="none" as="section">
      <CardHeader
        title={title}
        actions={
          <Button type="button" variant="plain" size="sm" aria-label={editLabel} onClick={onEdit}>
            Изменить
          </Button>
        }
      />
      {rows.map((row) => (
        <GroupedRow
          key={row.label}
          label={row.label}
          control={
            <span
              className={`max-w-[16rem] truncate text-right text-xs text-ink ${row.mono ? 'font-mono' : ''}`}
            >
              {row.value}
            </span>
          }
        />
      ))}
    </Card>
  );
}
