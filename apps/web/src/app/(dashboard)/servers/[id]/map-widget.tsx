'use client';
import { memo, type ReactNode, type RefObject, useEffect, useMemo, useState } from 'react';
import {
  AlertDialog,
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  InlineBanner,
  Modal,
  SearchField,
} from '@/components/ui';
import { apiFetch, apiResult } from '@/lib/api';
import { getServerState, type ServerStateResponse } from '@/lib/data/servers';
import { toServerLive } from '@/lib/server-model';
import { usePolledResource } from '@/lib/use-polled-resource';
import {
  describeMapError,
  describeMapSide,
  filterLayers,
  formatMatchElapsed,
  layerLabel,
} from './map-widget-helpers';

/** Опрос `/state`: бэкенд не шлёт событий о смене карты, снимок обновляется мостом. */
const REFRESH_INTERVAL_MS = 15_000;
/** Метка «идёт N мин» точна до минуты, чаще перерисовывать виджет незачем. */
const ELAPSED_TICK_MS = 30_000;

interface MapSide {
  layer: string;
  map: string | null;
  gamemode: string | null;
  version?: string | null;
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

/** Reads one side of the map card from a layer id such as `Narva_RAAS_v1`. */
function sideOf(layer: string | null | undefined): MapSide | null {
  if (!layer) return null;
  const [map, gamemode, version] = layer.split('_');
  return {
    layer,
    map: map ?? null,
    gamemode: gamemode ?? null,
    version: version ?? null,
  };
}

/** `GET /servers/{id}/state` → the card's current/next layer and match start. */
export function toMapResponse(body: ServerStateResponse, now = Date.now()): MapResponse {
  const live = toServerLive(body);
  if (!live) return { current: null, next: null, match_started_at: null };
  return {
    current: sideOf(live.layer),
    next: sideOf(live.next_layer),
    match_started_at: live.layer ? new Date(now - live.play_time_s * 1000).toISOString() : null,
  };
}

/** `GET /layers` pages (`Page<LayerDto>`, at most 200 per page), read until the end or 10 pages. */
async function loadLayerCatalog(signal: AbortSignal): Promise<CatalogLayer[]> {
  const rows: CatalogLayer[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 10; page += 1) {
    const query = new URLSearchParams({ limit: '200' });
    if (cursor) query.set('cursor', cursor);
    const body = await apiFetch<{ items?: unknown[]; next_cursor?: string | null }>(
      `/api/v1/layers?${query.toString()}`,
      { signal },
    );
    for (const item of body.items ?? []) {
      const dto = item as { code?: unknown; map?: unknown; game_mode?: unknown };
      if (typeof dto.code !== 'string') continue;
      rows.push({
        id: dto.code,
        name: dto.code,
        map: typeof dto.map === 'string' ? dto.map : '',
        gamemode: typeof dto.game_mode === 'string' ? dto.game_mode : '',
        version: dto.code.split('_')[2] ?? '',
      });
    }
    cursor = body.next_cursor ?? null;
    if (!cursor) break;
  }
  return rows;
}

/**
 * Current/next-map widget for the server detail page. Shows the current layer
 * (map/gamemode/elapsed match time) and the next layer, "По ротации" when Squad has none
 * queued. When `canChangeMap` (the `changemap` squad permission) is set, renders three gated
 * actions: queue a next layer, change the layer now (with a reset warning), and end the
 * current match, backed by `POST /api/v1/servers/:id/{set-next-map,change-map,end-match}`.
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
  // garnison-backend has no map endpoint: the live snapshot `GET /servers/{id}/state` carries the
  // current and next layer and the match play time.
  const mapResource = usePolledResource<MapResponse>(
    `server-map:${serverId}`,
    async (signal) => toMapResponse(await getServerState(serverId, { signal })),
    { intervalMs: REFRESH_INTERVAL_MS },
  );
  const data = mapResource.data ?? null;
  const err = mapResource.errorMessage;
  const load = mapResource.refresh;
  const [now, setNow] = useState<number>(() => Date.now());
  const [pickerMode, setPickerMode] = useState<PickerMode>(null);
  const [pickerQuery, setPickerQuery] = useState('');
  const [pickerSelected, setPickerSelected] = useState<CatalogLayer | null>(null);
  const [changeConfirmOpen, setChangeConfirmOpen] = useState(false);
  const [endMatchConfirmOpen, setEndMatchConfirmOpen] = useState(false);
  const [catalogWanted, setCatalogWanted] = useState(false);
  // Каталог слоёв большой: грузим его при первом открытии окна выбора.
  const catalogResource = usePolledResource<CatalogLayer[]>(
    canChangeMap && catalogWanted ? 'layers' : null,
    loadLayerCatalog,
  );
  const catalog = catalogResource.data ?? NO_LAYERS;
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ELAPSED_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const filteredCatalog = useMemo(() => filterLayers(catalog, pickerQuery), [catalog, pickerQuery]);

  function openPicker(mode: 'next' | 'change') {
    setCatalogWanted(true);
    setPickerMode(mode);
    setPickerQuery('');
    setPickerSelected(null);
    setFeedback(null);
  }

  function closePicker() {
    setPickerMode(null);
    setPickerSelected(null);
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
      // `LayerRequest` (moderation/types.rs:61) is `{ layer }` with deny_unknown_fields.
      const res = await apiResult<unknown>(
        `/api/v1/servers/${serverId}/${pickerMode === 'next' ? 'set-next-map' : 'change-map'}`,
        { method: 'POST', discardBody: true, json: { layer: pickerSelected.name } },
      );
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
      const res = await apiResult<unknown>(`/api/v1/servers/${serverId}/end-match`, {
        method: 'POST',
        discardBody: true,
        json: {},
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

  const canSubmit = pickerSelected !== null;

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
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-ctl border px-3 py-2 text-left text-[13px] transition-colors duration-150 ${
                      selected
                        ? 'border-accent bg-accent-dim text-ink'
                        : 'border-line bg-raised text-ink-2 hover:text-ink'
                    }`}
                  >
                    <span>{layerLabel(row)}</span>
                  </button>
                );
              })
            )}
          </div>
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
