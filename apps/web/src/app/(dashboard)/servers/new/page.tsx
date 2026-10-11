'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LogConsole } from '@/components/LogConsole';
import {
  Button,
  ButtonLink,
  Card,
  FieldRow,
  InlineBanner,
  PageContainer,
  PageHeader,
  SegmentedControl,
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

/**
 * Числовые поля мастера хранят сырую строку: `Number('')` равно 0, и пустое
 * поле уходило бы в API нулём. В число строки превращает {@link readNumbers}
 * при отправке.
 */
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
  game_port: ['Game (UDP)', 1024, 65_535],
  query_port: ['Query (UDP)', 1024, 65_535],
  beacon_port: ['Beacon (UDP)', 1024, 65_535],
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

const MODE_ITEMS = [
  { value: 'install', label: 'Установить на этом хосте' },
  { value: 'external', label: 'Подключить существующий' },
] as const;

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

  // Closes a still-open install-progress socket on unmount (route change,
  // back navigation) so it does not keep running against an unmounted page.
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
    // A close without a prior `done`/`error` frame (dropped connection, or the
    // backend replaying only a terminal snapshot) must not leave the wizard
    // stuck on "Установка…" with no way forward (#660).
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
    const nameProblem = displayNameProblem(form.display_name);
    if (nameProblem) {
      setError(nameProblem);
      return;
    }
    const numbers = readNumbers(form, INSTALL_NUMBER_SPECS);
    if (!numbers.ok) {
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
    const nameProblem = displayNameProblem(external.display_name);
    if (nameProblem) {
      setError(nameProblem);
      return;
    }
    const numbers = readNumbers(external, EXTERNAL_NUMBER_SPECS);
    if (!numbers.ok) {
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

  if (step === 'form') {
    return (
      <PageContainer width="form">
        <PageHeader
          title={
            mode === 'install'
              ? 'Установка нового Squad-сервера'
              : 'Подключение существующего сервера'
          }
          backHref="/servers"
          backLabel="К списку серверов"
        />
        {error && (
          <InlineBanner
            tone="crit"
            title={mode === 'install' ? 'Установка не начата' : 'Сервер не подключён'}
            description={error}
          />
        )}
        <SegmentedControl
          ariaLabel="Способ добавления сервера"
          items={[...MODE_ITEMS]}
          value={mode}
          onChange={(next) => {
            setMode(next as Mode);
            setError(null);
          }}
        />
        {mode === 'external' ? (
          <Card as="section">
            <form onSubmit={submitExternal} className="space-y-4">
              <p className="text-xs text-ink-3">
                Панель подключится к серверу по RCON и начнёт опрашивать игроков, отряды, карту и
                очередь; команды администрирования (кик, бан, предупреждение, смена карты,
                объявления) тоже пойдут через RCON. Хост сервера должен пропускать TCP-соединения с
                адреса панели на порт RCON.
              </p>
              <FieldRow label="Название" required>
                <TextInput
                  value={external.display_name}
                  onChange={(e) => {
                    const v = e.target.value;
                    const next: typeof external = { ...external, display_name: v };
                    if (!external.slug_touched) next.slug = nameToSlug(v);
                    setExternal(next);
                  }}
                  placeholder="RAAS/AAS #1"
                  required
                />
              </FieldRow>
              <FieldRow
                label="Идентификатор"
                hint="Только латиница, цифры и дефисы; первым символом — буква или цифра."
                required
              >
                <TextInput
                  value={external.slug}
                  onChange={(e) =>
                    setExternal({
                      ...external,
                      slug: sanitizeSlug(e.target.value),
                      slug_touched: true,
                    })
                  }
                  placeholder="raas-1"
                  pattern="^[a-z0-9][a-z0-9-]{0,63}$"
                  required
                />
              </FieldRow>
              <div className="grid grid-cols-2 gap-4">
                <FieldRow label="Адрес RCON" hint="Имя хоста или IP, без порта." required>
                  <TextInput
                    value={external.rcon_host}
                    onChange={(e) => setExternal({ ...external, rcon_host: e.target.value.trim() })}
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
              <div className="flex justify-end">
                <Button type="submit" variant="primary" loading={submitting}>
                  Подключить
                </Button>
              </div>
            </form>
          </Card>
        ) : (
          <Card as="section">
            <form onSubmit={submit} className="space-y-4">
              <FieldRow label="Название" required>
                <TextInput
                  value={form.display_name}
                  onChange={(e) => {
                    const v = e.target.value;
                    const next: typeof form = { ...form, display_name: v };
                    if (!form.slug_touched) next.slug = nameToSlug(v);
                    setForm(next);
                  }}
                  placeholder="My Squad Server"
                  required
                />
              </FieldRow>

              <FieldRow
                label="Идентификатор"
                hint="Только латиница, цифры и дефисы; первым символом — буква или цифра."
                required
              >
                <TextInput
                  value={form.slug}
                  onChange={(e) =>
                    setForm({ ...form, slug: sanitizeSlug(e.target.value), slug_touched: true })
                  }
                  placeholder="my-squad"
                  pattern="^[a-z0-9][a-z0-9-]{0,63}$"
                  required
                />
              </FieldRow>

              <div className="grid grid-cols-2 gap-4">
                <PortField
                  label="Game (UDP)"
                  value={form.game_port}
                  onChange={(v) => setForm({ ...form, game_port: v })}
                />
                <PortField
                  label="Query (UDP)"
                  value={form.query_port}
                  onChange={(v) => setForm({ ...form, query_port: v })}
                />
                <PortField
                  label="Beacon (UDP)"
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

              <div className="flex justify-end">
                <Button type="submit" variant="primary" loading={submitting}>
                  Установить
                </Button>
              </div>
            </form>
          </Card>
        )}
      </PageContainer>
    );
  }

  return (
    <PageContainer width="form">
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

/**
 * Числовое поле мастера: порт или предел игроков.
 *
 * Отдельный компонент остаётся ради пяти одинаковых полей подряд — вместе они
 * держат один формат ввода, и разъехаться им нельзя.
 */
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
