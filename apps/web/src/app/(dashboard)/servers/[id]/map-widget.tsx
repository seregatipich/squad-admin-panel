'use client';
import {
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Checkbox,
  EmptyState,
  InlineBanner,
  Modal,
  SearchField,
} from '@/components/ui';
import { apiResult } from '@/lib/api';
import { announcesMatchBoundary } from '@/lib/live-bus';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { useApiResource } from '@/lib/use-polled-resource';
import {
  canSubmitLayer,
  describeMapError,
  describeMapSide,
  filterLayers,
  formatMatchElapsed,
  layerLabel,
} from './map-widget-helpers';

/** Резервный опрос: изменения карты приходят по live-шине, воркер обновляет статус раз в ~30 с. */
const REFRESH_INTERVAL_MS = 30_000;
/** Метка «идёт N мин» точна до минуты, чаще перерисовывать виджет незачем. */
const ELAPSED_TICK_MS = 30_000;

interface MapSide {
  layer: string;
  map: string | null;
  gamemode: string | null;
  version?: string | null;
  deprecated: boolean;
}

interface MapResponse {
  current: MapSide | null;
  next: MapSide | null;
  match_started_at: string | null;
}

interface CatalogLayer {
  id: string;
  /** Squad layer id (`Kohat_RAAS_v2`): what the game accepts and the API expects. */
  name: string;
  map: string;
  gamemode: string;
  version: string;
  deprecated: boolean;
}

type PickerMode = 'next' | 'change' | null;

export interface MapWidgetHandle {
  openChange: () => void;
  /** Тот же диалог «Завершить матч?», что у кнопки в карточке «Карта» (для desktop MatchBar). */
  openEndMatch: () => void;
}

const NO_LAYERS: CatalogLayer[] = [];

function MapSlot({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-ctl border border-line bg-raised p-3">
      <p className="text-2xs uppercase tracking-[0.06em] text-ink-3">{label}</p>
      {children}
    </div>
  );
}

/**
 * Current/next-map widget for the server detail page. Shows the current layer
 * (map/gamemode/elapsed match time) and the next layer, "По ротации" when Squad has none
 * queued. When `canChangeMap` (the `changemap` squad permission) is set, renders three gated
 * actions: queue a next layer, change the layer now (with a reset warning), and end the
 * current match, each backed by `POST /api/v1/servers/:serverId/map/{next,change,end-match}`.
 */
export const MapWidget = memo(function MapWidget({
  serverId,
  canChangeMap,
  actionsRef,
  showChrome = true,
}: {
  serverId: string;
  canChangeMap: boolean;
  /** Шапка матча вызывает смену карты, не монтируя второй виджет. */
  actionsRef?: RefObject<MapWidgetHandle | null>;
  /** Без карточки «Карта»: остаются модальные окна смены слоя и ref для MatchBar. */
  showChrome?: boolean;
}) {
  // Изменения карты приходят по live-шине; опрос — резервный.
  const mapResource = useApiResource<MapResponse>(`/api/v1/servers/${serverId}/map`, {
    intervalMs: REFRESH_INTERVAL_MS,
  });
  const data = mapResource.data ?? null;
  const err = mapResource.errorMessage;
  const load = mapResource.refresh;
  const [now, setNow] = useState<number>(() => Date.now());
  const [pickerMode, setPickerMode] = useState<PickerMode>(null);
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerSelected, setPickerSelected] = useState<CatalogLayer | null>(null);
  const [confirmDeprecated, setConfirmDeprecated] = useState(false);
  const [changeConfirmOpen, setChangeConfirmOpen] = useState(false);
  const [endMatchConfirmOpen, setEndMatchConfirmOpen] = useState(false);
  const [catalogWanted, setCatalogWanted] = useState(false);
  // Каталог слоёв большой: грузим его при первом открытии окна выбора.
  const catalogResource = useApiResource<{ rows: CatalogLayer[] }>('/api/v1/layers', {
    enabled: canChangeMap && catalogWanted,
  });
  const catalog = catalogResource.data?.rows ?? NO_LAYERS;
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ELAPSED_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const onMapChanged = useCallback(
    (event: { data: { server_id: string } }) => {
      if (event.data.server_id === serverId) void load();
    },
    [serverId, load],
  );
  useLiveSubscription('server.map.changed', onMapChanged);
  // `rcon.status` приходит часто и без смены карты: перезагрузка не должна
  // обрывать уже идущий запрос карты (как и на странице сервера).
  const onRconStatus = useCallback(
    (event: { data: { server_id: string } }) => {
      if (event.data.server_id === serverId) void load({ skipIfInFlight: true });
    },
    [serverId, load],
  );
  useLiveSubscription('rcon.status', onRconStatus);
  /*
   * There is no `match.started`/`match.ended` live-bus event: nothing publishes it. A match
   * starting or ending reaches the browser as a `server.events.appended` batch.
   */
  const onEventsAppended = useCallback(
    (event: { data: { server_id: string | null; kinds: string[] } }) => {
      if (announcesMatchBoundary(event.data, serverId)) void load();
    },
    [serverId, load],
  );
  useLiveSubscription('server.events.appended', onEventsAppended);

  const filteredCatalog = useMemo(() => filterLayers(catalog, pickerQuery), [catalog, pickerQuery]);

  function openPicker(mode: 'next' | 'change') {
    setCatalogWanted(true);
    setPickerMode(mode);
    setPickerQuery('');
    setPickerSelected(null);
    setConfirmDeprecated(false);
    setFeedback(null);
  }

  function closePicker() {
    setPickerMode(null);
    setPickerSelected(null);
    setConfirmDeprecated(false);
  }

  if (actionsRef) {
    actionsRef.current = {
      openChange: () => openPicker('change'),
      openEndMatch: () => setEndMatchConfirmOpen(true),
    };
  }

  async function submitPicker() {
    if (!pickerMode || !pickerSelected || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiResult<unknown>(`/api/v1/servers/${serverId}/map/${pickerMode}`, {
        method: 'POST',
        discardBody: true,
        json: {
          layer: pickerSelected.name,
          confirm_deprecated: confirmDeprecated,
        },
      });
      if (!res.ok) throw res.error;
      setFeedback({
        kind: 'ok',
        text: pickerMode === 'next' ? 'Следующая карта установлена' : 'Карта сменена',
      });
      setChangeConfirmOpen(false);
      closePicker();
      void load();
    } catch (e) {
      setFeedback({ kind: 'err', text: describeMapError(e) });
    } finally {
      setBusy(false);
    }
  }

  async function submitEndMatch() {
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiResult<unknown>(`/api/v1/servers/${serverId}/map/end-match`, {
        method: 'POST',
        discardBody: true,
      });
      if (!res.ok) throw res.error;
      setFeedback({ kind: 'ok', text: 'Матч завершён' });
      setEndMatchConfirmOpen(false);
      void load();
    } catch (e) {
      setFeedback({ kind: 'err', text: describeMapError(e) });
    } finally {
      setBusy(false);
    }
  }

  const dialogError =
    feedback?.kind === 'err' ? (
      <InlineBanner tone="crit" title="Не удалось выполнить действие" description={feedback.text} />
    ) : null;

  const canSubmit = canSubmitLayer(pickerSelected, confirmDeprecated);

  const dialogs = (
    <>
      <Modal
        open={pickerMode !== null}
        onClose={closePicker}
        title={pickerMode === 'change' ? 'Сменить карту сейчас' : 'Установить следующую карту'}
        closeLabel="Отмена"
        size="md"
        footer={
          <>
            <Button onClick={closePicker}>Отмена</Button>
            <Button
              variant="primary"
              disabled={!canSubmit}
              loading={busy}
              onClick={() => {
                if (pickerMode === 'change') setChangeConfirmOpen(true);
                else void submitPicker();
              }}
            >
              Применить
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {dialogError}
          {pickerMode === 'change' ? (
            <InlineBanner
              tone="warn"
              title="Текущий матч будет сброшен немедленно"
              description="Игроки увидят загрузку новой карты сразу после подтверждения."
            />
          ) : null}

          <SearchField
            value={pickerQuery}
            delay={0}
            onCommit={setPickerQuery}
            label="Поиск слоя"
            placeholder="напр. Yehorivka"
            clearLabel="Очистить поиск"
          />

          <div className="max-h-64 space-y-1 overflow-y-auto">
            {filteredCatalog.length === 0 ? (
              <EmptyState
                variant="filtered"
                title="Ничего не найдено"
                description="Ни один слой каталога не совпал с запросом."
                action={
                  <Button size="sm" onClick={() => setPickerQuery('')}>
                    Сбросить поиск
                  </Button>
                }
              />
            ) : (
              filteredCatalog.map((row) => {
                const selected = pickerSelected?.id === row.id;
                return (
                  <button
                    key={row.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setPickerSelected(row);
                      setConfirmDeprecated(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-ctl border px-3 py-2 text-left text-[13px] transition-colors duration-150 ${
                      selected
                        ? 'border-accent bg-accent-dim text-ink'
                        : 'border-line bg-raised text-ink-2 hover:text-ink'
                    }`}
                  >
                    <span>{layerLabel(row)}</span>
                    {row.deprecated ? (
                      <Badge tone="warn" size="sm">
                        устаревший
                      </Badge>
                    ) : null}
                  </button>
                );
              })
            )}
          </div>

          {pickerSelected?.deprecated ? (
            <Checkbox
              checked={confirmDeprecated}
              onChange={(event) => setConfirmDeprecated(event.target.checked)}
              label="Понимаю, слой устаревший"
            />
          ) : null}
        </div>
      </Modal>

      <AlertDialog
        open={changeConfirmOpen}
        onClose={() => setChangeConfirmOpen(false)}
        title="Сменить карту сейчас?"
        body={
          <>
            <p>{`Матч будет сброшен, и сервер загрузит «${pickerSelected ? layerLabel(pickerSelected) : ''}».`}</p>
            {dialogError}
          </>
        }
        confirmLabel="Сменить карту"
        tone="default"
        busy={busy}
        onConfirm={submitPicker}
      />

      <AlertDialog
        open={endMatchConfirmOpen}
        onClose={() => setEndMatchConfirmOpen(false)}
        title="Завершить матч?"
        body={
          <>
            <p>Текущий матч будет завершён немедленно. Игроки увидят экран итогов.</p>
            {dialogError}
          </>
        }
        confirmLabel="Завершить"
        tone="destructive"
        busy={busy}
        onConfirm={submitEndMatch}
      />
    </>
  );

  if (!showChrome) {
    return (
      <>
        <div className="sr-only">
          {feedback ? (
            <InlineBanner
              tone={feedback.kind === 'ok' ? 'good' : 'crit'}
              title={feedback.text}
              onDismiss={() => setFeedback(null)}
              dismissLabel="Скрыть сообщение"
            />
          ) : null}
        </div>
        {/* Диалоги вне `sr-only`: иначе они наследуют `white-space: nowrap` и текст обрезается. */}
        {dialogs}
      </>
    );
  }

  return (
    <Card padding="none" as="section">
      <CardHeader
        title="Карта"
        actions={
          canChangeMap ? (
            <>
              <Button size="sm" onClick={() => openPicker('next')}>
                Следующая
              </Button>
              <Button size="sm" onClick={() => openPicker('change')}>
                Сменить сейчас
              </Button>
              {/* Разрушительное действие: красный текст в outline, заливка — только в диалоге (§2.B, 4a.3). */}
              <Button size="sm" variant="destructive" onClick={() => setEndMatchConfirmOpen(true)}>
                Завершить матч
              </Button>
            </>
          ) : undefined
        }
      />

      <CardBody className="space-y-3">
        {err ? (
          <InlineBanner
            tone="crit"
            title="Не удалось загрузить карту"
            description={err}
            action={
              <Button size="sm" onClick={() => void load()}>
                Повторить
              </Button>
            }
          />
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <MapSlot label="Текущая карта">
            {data?.current ? (
              <>
                <p className="mt-1 text-[17px] font-semibold text-ink">
                  {describeMapSide(data.current).title}
                </p>
                <p className="mt-1 text-xs text-ink-3">{describeMapSide(data.current).detail}</p>
                <p className="mt-1 text-xs text-ink-2">
                  идёт {formatMatchElapsed(data.match_started_at, now)}
                </p>
              </>
            ) : (
              <p className="mt-1 text-[17px] font-semibold text-ink-3">—</p>
            )}
          </MapSlot>

          <MapSlot label="Следующая карта">
            {data?.next ? (
              <>
                <p className="mt-1 text-[17px] font-semibold text-ink">
                  {describeMapSide(data.next).title}
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-3">
                  <span>{describeMapSide(data.next).detail}</span>
                  {data.next.deprecated ? (
                    <Badge tone="warn" size="sm">
                      устаревший
                    </Badge>
                  ) : null}
                </p>
              </>
            ) : (
              <p className="mt-1 text-[17px] font-semibold text-ink-3">По ротации</p>
            )}
          </MapSlot>
        </div>

        {feedback ? (
          <InlineBanner
            tone={feedback.kind === 'ok' ? 'good' : 'crit'}
            title={feedback.text}
            onDismiss={() => setFeedback(null)}
            dismissLabel="Скрыть сообщение"
          />
        ) : null}
      </CardBody>

      {dialogs}
    </Card>
  );
});
