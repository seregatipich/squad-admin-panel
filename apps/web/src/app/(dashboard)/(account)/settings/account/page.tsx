'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DossierSection } from '@/components/DossierSection';
import { LoadMoreFooter } from '@/components/ListControls';
import { RecentMatchesSection } from '@/components/RecentMatchesSection';
import { ListCard, ResponsiveList } from '@/components/templates';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  CardHeader,
  DateTime,
  GroupedList,
  GroupedRow,
  InlineBanner,
  PageContainer,
  PageHeader,
  SegmentedControl,
  Skeleton,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '@/components/ui';
import { apiFetch, apiSend } from '@/lib/api';
import { formatDateOrDash } from '@/lib/format';
import type { LiveEvent } from '@/lib/live-bus';
import { describeLoadError } from '@/lib/load-error';
import { useMe } from '@/lib/me-context';
import { useLatestRequest } from '@/lib/use-latest-request';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { AccountIdentity } from './AccountIdentity';
import {
  type AccountNames,
  describeDevice,
  formatPermissionCount,
  formatRelative,
} from './helpers';

type SessionRevokedEvent = Extract<LiveEvent, { type: 'session.revoked' }>;

const POLL_MS = 30_000;

interface ActiveSession {
  id: string;
  ip: string | null;
  user_agent: string | null;
  last_activity_at: string;
  expires_at: string;
  current: boolean;
}

/** Какую сессию оператор попросил завершить: одну конкретную или все сразу. */
type PendingRevoke = { kind: 'one'; id: string } | { kind: 'all' };

type AccountTab = 'stats' | 'profile';

const SESSIONS_PAGE = 20;

export default function AccountSettings() {
  const [tab, setTab] = useState<AccountTab>('stats');
  const [permsOpen, setPermsOpen] = useState(false);
  const { me } = useMe();
  const [names, setNames] = useState<AccountNames | null>(null);
  const [sessions, setSessions] = useState<ActiveSession[]>([]);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  // Список уже загружен целиком; показываем его порциями, текущая сессия всегда первой (§1.3).
  const [sessionLimit, setSessionLimit] = useState(SESSIONS_PAGE);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [revokingAll, setRevokingAll] = useState(false);
  const [pendingRevoke, setPendingRevoke] = useState<PendingRevoke | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  // Растёт при каждой мутации списка сессий; loadSessions отбрасывает ответ, если ревизия сменилась.
  const sessionsRevisionRef = useRef(0);
  // Какой запрос упал последним: «Повторить» повторяет именно его.
  const lastFailedRef = useRef<'profile' | 'sessions' | null>(null);

  const onSessionRevoked = useCallback((event: SessionRevokedEvent) => {
    // Редирект своей вкладки делает <ForcedLogout /> в layout; здесь только убираем строку.
    setSessions((prev) => prev.filter((s) => s.id !== event.data.session_id));
  }, []);
  useLiveSubscription('session.revoked', onSessionRevoked);

  // История ников не меняется в пределах визита: грузится один раз.
  const startProfileRequest = useLatestRequest();
  const loadProfile = useCallback(async () => {
    const request = startProfileRequest();
    try {
      const loaded = await apiFetch<AccountNames>('/api/v1/me/names', request);
      if (request.signal.aborted) return;
      setNames(loaded);
      // Снимается только ошибка ЭТОГО же запроса; «Сессия завершена» опрос не стирает.
      if (lastFailedRef.current === 'profile') {
        lastFailedRef.current = null;
        setMsg((prev) => (prev?.kind === 'err' ? null : prev));
      }
    } catch (e) {
      if (request.signal.aborted) return;
      lastFailedRef.current = 'profile';
      setMsg({ kind: 'err', text: describeLoadError(e) });
    }
  }, [startProfileRequest]);

  const startSessionsRequest = useLatestRequest();
  const loadSessions = useCallback(async () => {
    const revision = sessionsRevisionRef.current;
    const request = startSessionsRequest();
    try {
      const data = await apiFetch<ActiveSession[]>('/api/v1/me/sessions', request);
      if (request.signal.aborted || sessionsRevisionRef.current !== revision) return;
      setSessions(data);
      setSessionsLoaded(true);
      if (lastFailedRef.current === 'sessions') {
        lastFailedRef.current = null;
        setMsg((prev) => (prev?.kind === 'err' ? null : prev));
      }
    } catch (e) {
      if (request.signal.aborted || sessionsRevisionRef.current !== revision) return;
      setSessionsLoaded(true);
      lastFailedRef.current = 'sessions';
      setMsg({ kind: 'err', text: describeLoadError(e) });
    }
  }, [startSessionsRequest]);

  const retry = useCallback(() => {
    if (lastFailedRef.current === 'sessions') void loadSessions();
    else void loadProfile();
  }, [loadProfile, loadSessions]);

  useEffect(() => {
    void loadProfile();
    void loadSessions();
  }, [loadProfile, loadSessions]);

  useEffect(() => {
    const t = setInterval(() => {
      // Список обновляется событием session.revoked; опрос в скрытой вкладке не нужен.
      if (document.visibilityState !== 'visible') return;
      void loadSessions();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [loadSessions]);

  async function revokeOne(id: string) {
    setBusyId(id);
    setMsg(null);
    try {
      await apiSend(`/api/v1/me/sessions/${id}`, { method: 'DELETE' });
      sessionsRevisionRef.current++;
      setSessions((prev) => prev.filter((s) => s.id !== id));
      setMsg({ kind: 'ok', text: 'Сессия завершена.' });
    } catch (e) {
      setMsg({ kind: 'err', text: describeLoadError(e) });
    } finally {
      setBusyId(null);
      setPendingRevoke(null);
    }
  }

  async function revokeAll() {
    setRevokingAll(true);
    setMsg(null);
    try {
      await apiSend('/api/v1/me/sessions', { method: 'DELETE' });
      window.location.href = '/login';
    } catch (e) {
      setMsg({ kind: 'err', text: describeLoadError(e) });
      setRevokingAll(false);
      setPendingRevoke(null);
    }
  }

  const revokeBusy = pendingRevoke?.kind === 'all' ? revokingAll : busyId !== null;

  const orderedSessions = [
    ...sessions.filter((session) => session.current),
    ...sessions.filter((session) => !session.current),
  ];
  const visibleSessions = orderedSessions.slice(0, sessionLimit);

  return (
    <>
      {/* Ширина `full`, а не `reading` раздела «Настройки»: страница давно
          переросла профиль и вход — на ней таблицы оружия, техники и матчей,
          которым колонка в 768px тесна. Ради этого маршрут и вынесен в группу
          `(account)`: адрес прежний, каркас настроек подключён в его layout
          с `wide` — навигатор тот же, ширина своя. */}
      <PageContainer width="full">
        {/* Ник стоит в `actions`, у правого края строки заголовка: слева на этой
          странице всего одно слово, и оператор, у которого открыто несколько
          панелей, по нему не поймёт, под каким аккаунтом смотрит. */}
        <PageHeader title="Аккаунт" actions={<AccountIdentity names={names} />} />

        {msg ? (
          <InlineBanner
            tone={msg.kind === 'ok' ? 'good' : 'crit'}
            title={msg.kind === 'ok' ? msg.text : 'Не удалось выполнить запрос'}
            description={msg.kind === 'ok' ? undefined : msg.text}
            action={
              msg.kind === 'err' ? (
                <Button size="sm" onClick={retry}>
                  Повторить
                </Button>
              ) : undefined
            }
            onDismiss={() => setMsg(null)}
            dismissLabel="Скрыть сообщение"
          />
        ) : null}

        {/* §2.G: две вкладки вместо простыни. Статистика — первая и открыта
          по умолчанию намеренно: SteamID64 и число ключей оператор смотрит раз
          в жизни, а свои цифры — постоянно. Обе панели смонтированы (запросы
          прежние), неактивная скрыта. */}
        <SegmentedControl
          ariaLabel="Разделы аккаунта"
          value={tab}
          onChange={(value) => setTab(value as AccountTab)}
          items={[
            { value: 'stats', label: 'Моя игровая статистика' },
            { value: 'profile', label: 'Профиль и вход' },
          ]}
        />

        {/* Блоки те же, что и на карточке игрока: маршрут досье пропускает
          владельца сессии без `combat:view`, а «Последние матчи» и так открыты
          любому, у кого есть доступ в панель. */}
        {me === null ? null : (
          <div hidden={tab !== 'stats'} className="space-y-4">
            <DossierSection
              playerId={me.player_id}
              title="Игровая статистика"
              serverFilter={false}
            />
            <RecentMatchesSection playerId={me.player_id} />
          </div>
        )}

        <div hidden={tab !== 'profile'} className="space-y-4">
          {me === null ? (
            <Skeleton variant="card" count={2} label="Загрузка профиля" />
          ) : (
            <GroupedList title="Профиль">
              <GroupedRow
                label="SteamID64"
                control={
                  <span className="font-mono text-xs text-ink-2">{me.steam_id64 ?? '—'}</span>
                }
              />
              <GroupedRow
                label="Права"
                description={
                  permsOpen
                    ? 'Набор ключей, которые даёт выданная вам роль. Нажмите, чтобы свернуть.'
                    : 'Набор ключей, которые даёт выданная вам роль. Нажмите, чтобы раскрыть список.'
                }
                onClick={() => setPermsOpen((v) => !v)}
                control={
                  <span className="inline-flex items-center gap-1 text-xs tabular-nums text-ink-2">
                    {formatPermissionCount(me.permissions.length)}
                    {me.permissions.length > 0 ? (
                      <span aria-hidden className="text-ink-4">
                        {permsOpen ? '▴' : '▾'}
                      </span>
                    ) : null}
                  </span>
                }
              />
              {permsOpen && me.permissions.length > 0 ? (
                <GroupedRow
                  label="Ключи прав"
                  description={
                    <span className="flex flex-wrap gap-1 pt-1">
                      {[...me.permissions].sort().map((key) => (
                        <code
                          key={key}
                          className="rounded-ctl border border-line bg-raised px-1.5 py-0.5 font-mono text-2xs text-ink-2"
                        >
                          {key}
                        </code>
                      ))}
                    </span>
                  }
                />
              ) : null}
            </GroupedList>
          )}

          <Card padding="none">
            <CardHeader
              title="Активные сессии"
              count={sessions.length > 0 ? sessions.length : undefined}
              description="Устройства, с которых сейчас открыта панель."
              actions={
                /* «Завершить все» разлогинивает устройства, но ничего не разрушает
               безвозвратно — войти можно снова, поэтому кнопка вторичная (§5). */
                <Button
                  disabled={revokingAll || sessions.length <= 1}
                  onClick={() => setPendingRevoke({ kind: 'all' })}
                >
                  Завершить все
                </Button>
              }
            />
            {!sessionsLoaded ? (
              <div className="p-3">
                <SkeletonTable rows={3} cols={5} label="Загрузка списка сессий" />
              </div>
            ) : (
              // На телефоне сессии — карточками (§1.3): устройство, IP и сроки, справа действие.
              <ResponsiveList
                label="Активные сессии"
                framed={false}
                items={visibleSessions}
                getKey={(s) => s.id}
                renderCard={(s) => (
                  <ListCard
                    title={describeDevice(s.user_agent)}
                    status={
                      s.current ? (
                        <Badge tone="good" size="sm">
                          текущая
                        </Badge>
                      ) : undefined
                    }
                    subtitle={
                      <span className="font-mono text-[11px] text-ink-3">{s.ip ?? '—'}</span>
                    }
                    meta={
                      <>
                        <span>{`активна: ${formatDateOrDash(s.last_activity_at)}`}</span>
                        <span>{`срок: ${formatRelative(s.expires_at)}`}</span>
                      </>
                    }
                    actions={
                      s.current ? undefined : (
                        <Button
                          size="sm"
                          loading={busyId === s.id}
                          onClick={() => setPendingRevoke({ kind: 'one', id: s.id })}
                        >
                          Завершить
                        </Button>
                      )
                    }
                  />
                )}
                table={
                  <Table ariaLabel="Активные сессии">
                    <TableHead>
                      <tr>
                        <Th>IP</Th>
                        <Th>Устройство</Th>
                        <Th>Последнее действие</Th>
                        <Th>Истекает</Th>
                        <Th align="right" width="9rem">
                          Действие
                        </Th>
                      </tr>
                    </TableHead>
                    <TableBody>
                      {visibleSessions.map((s) => (
                        <TableRow key={s.id} interactive>
                          <Td className="font-mono text-xs">{s.ip ?? '—'}</Td>
                          <Td className="text-xs text-ink-3">{describeDevice(s.user_agent)}</Td>
                          <Td className="text-xs text-ink-3">
                            <DateTime value={s.last_activity_at} />
                          </Td>
                          <Td className="text-xs text-ink-3">
                            <DateTime value={s.expires_at} />{' '}
                            <span className="text-ink-4">({formatRelative(s.expires_at)})</span>
                          </Td>
                          <Td align="right">
                            {s.current ? (
                              <Badge tone="good" size="sm">
                                текущая
                              </Badge>
                            ) : (
                              <Button
                                size="sm"
                                loading={busyId === s.id}
                                onClick={() => setPendingRevoke({ kind: 'one', id: s.id })}
                              >
                                Завершить
                              </Button>
                            )}
                          </Td>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                }
              />
            )}
            {sessionsLoaded ? (
              <LoadMoreFooter
                bordered
                hasMore={orderedSessions.length > visibleSessions.length}
                loadingMore={false}
                onLoadMore={() => setSessionLimit((n) => n + SESSIONS_PAGE)}
              />
            ) : null}
          </Card>
        </div>
      </PageContainer>

      {/* Завершение сессии обратимо — оператор входит заново тем же Steam-логином, —
          поэтому подтверждение обычное, а не критическое (дизайн-система, §5).
          Раньше и одна сессия, и все сразу завершались вообще без вопроса. */}
      <AlertDialog
        open={pendingRevoke !== null}
        onClose={() => {
          if (revokeBusy) return;
          setPendingRevoke(null);
        }}
        title={pendingRevoke?.kind === 'all' ? 'Завершить все сессии' : 'Завершить сессию'}
        body={
          pendingRevoke?.kind === 'all'
            ? 'Все устройства, включая это, выйдут из панели. Вам придётся войти заново.'
            : 'Устройство выйдет из панели. Войти с него можно будет заново.'
        }
        confirmLabel={pendingRevoke?.kind === 'all' ? 'Завершить все' : 'Завершить сессию'}
        tone="default"
        busy={revokeBusy}
        onConfirm={() => {
          if (!pendingRevoke) return;
          if (pendingRevoke.kind === 'all') void revokeAll();
          else void revokeOne(pendingRevoke.id);
        }}
      />
    </>
  );
}
