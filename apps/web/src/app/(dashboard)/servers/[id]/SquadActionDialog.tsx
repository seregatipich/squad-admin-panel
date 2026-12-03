'use client';
import { useState } from 'react';
import { AlertDialog, InlineBanner } from '@/components/ui';
import { ApiError, apiFetch } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { invalidateReadCache } from '@/lib/read-cache';
import { squadLabel, teamLabel } from './roster-format';

/**
 * Действие над игроком или отрядом на живом ростере. Клиент передаёт то, что видел оператор
 * (команда, отряд, имя и создатель отряда): API откажет с 409, если игра уже изменилась, и
 * действие не попадёт «не в того». Тела запросов — `POST /api/v1/servers/:id/…`, см.
 * docs/components/api/api.md, раздел «Squad actions».
 */
export type SquadActionRequest =
  | {
      kind: 'team-change';
      serverId: string;
      player: { eosId: string; name: string; teamId: number };
    }
  | {
      kind: 'remove-from-squad';
      serverId: string;
      player: { eosId: string; name: string; teamId: number; squadId: number };
    }
  | {
      kind: 'disband';
      serverId: string;
      squad: {
        teamId: number;
        squadId: number;
        name: string;
        creatorEosId: string | null;
        memberCount: number;
      };
    };

/**
 * Тело успешного ответа API. `outcome: 'unconfirmed'` — команда отправлена, но ответ игры не
 * опознан, а ростер изменения не показал: повторять вслепую нельзя (повторная смена команды
 * вернёт игрока обратно). Старый ответ без `outcome` считается подтверждённым.
 */
interface ActionResult {
  outcome?: 'confirmed' | 'unconfirmed';
}

const UNCONFIRMED_NOTICE =
  'Команда отправлена, но игра не подтвердила её, и в ростере изменений не видно. Не повторяйте действие вслепую: обновите список и проверьте, что произошло.';

/** Тело отказа garnison-backend (`AppError`): `code` и английское `message`. */
interface ActionFailure {
  code?: string;
  message?: string;
}

const ERROR_LABEL: Record<string, string> = {
  forbidden: 'Недостаточно прав для этого действия.',
  not_found: 'Игрока или отряда уже нет на сервере.',
  command_failed: 'Игра отклонила команду.',
  timeout: 'Игровой сервер не ответил вовремя. Обновите список и проверьте, что произошло.',
};

const GAME_UNREACHABLE =
  'Не удалось передать команду игровому серверу. Действие не выполнено — проверьте связь и повторите.';

/** Русская причина отказа: по `error`/`code` из тела ответа, иначе по статусу. */
function describeFailure(error: unknown): string {
  if (!(error instanceof ApiError)) return describeLoadError(error);
  const body = error.jsonBody<ActionFailure>() ?? {};
  const known = ERROR_LABEL[body.code ?? ''];
  if (known) return known;
  if (error.status === 502) return GAME_UNREACHABLE;
  return `Не удалось выполнить действие (HTTP ${error.status}).`;
}

interface Presentation {
  title: string;
  confirmLabel: string;
  tone: 'default' | 'destructive';
  body: string;
  path: string;
  json: Record<string, unknown>;
}

function present(request: SquadActionRequest): Presentation {
  const base = `/api/v1/servers/${request.serverId}`;
  switch (request.kind) {
    case 'team-change': {
      const { eosId, name, teamId } = request.player;
      return {
        title: 'Перекинуть игрока в другую команду',
        confirmLabel: 'Перекинуть',
        tone: 'default',
        body: `${name} сейчас в команде ${teamLabel(teamId)}. Игра переведёт его в другую команду и уберёт из отряда.`,
        path: `${base}/players/${encodeURIComponent(eosId)}/team-change`,
        json: {},
      };
    }
    case 'remove-from-squad': {
      const { eosId, name, teamId, squadId } = request.player;
      return {
        title: 'Убрать игрока из отряда',
        confirmLabel: 'Убрать из отряда',
        tone: 'default',
        body: `${name} останется на сервере и в команде ${teamLabel(teamId)}, но выйдет из отряда ${squadLabel(squadId)}.`,
        path: `${base}/players/${encodeURIComponent(eosId)}/remove-from-squad`,
        json: {},
      };
    }
    case 'disband': {
      const { teamId, squadId, name, memberCount } = request.squad;
      return {
        title: 'Распустить отряд',
        confirmLabel: 'Распустить',
        tone: 'destructive',
        body: `Отряд ${squadLabel(squadId)} «${name}» (команда ${teamLabel(teamId)}, ${memberCount} в составе) будет распущен, его игроки останутся без отряда.`,
        path: `${base}/squads/${teamId}/${squadId}/disband`,
        json: {},
      };
    }
  }
}

/**
 * Окно подтверждения действия над игроком или отрядом. Закрывается только после успеха API;
 * при отказе остаётся открытым с причиной по-русски, чтобы оператор видел, что не получилось.
 *
 * @param request Действие; `null` — окно закрыто.
 * @param onClose Оператор отказался.
 * @param onDone Игра приняла команду: вызывающий обновляет ростер и закрывает окно. При
 * неподтверждённом результате окно остаётся с предупреждением и вызывает `onDone` по «Закрыть».
 */
export function SquadActionDialog({
  request,
  onClose,
  onDone,
}: {
  request: SquadActionRequest | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  // Ошибка прошлого окна не должна переехать на следующее: сбрасываем её при смене действия.
  const [seen, setSeen] = useState(request);
  if (seen !== request) {
    setSeen(request);
    setError(null);
    setUnconfirmed(false);
  }
  if (!request) return null;
  const shown = present(request);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const result = await apiFetch<ActionResult | undefined>(shown.path, {
        method: 'POST',
        json: shown.json,
      });
      invalidateReadCache();
      if (result?.outcome === 'unconfirmed') {
        setUnconfirmed(true);
        return;
      }
      onDone();
    } catch (failure) {
      setError(describeFailure(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AlertDialog
      open
      onClose={onClose}
      title={shown.title}
      confirmLabel={unconfirmed ? 'Закрыть' : shown.confirmLabel}
      tone={unconfirmed ? 'default' : shown.tone}
      busy={busy}
      onConfirm={unconfirmed ? onDone : submit}
      body={
        <div className="space-y-3">
          <p>{shown.body}</p>
          {unconfirmed ? <InlineBanner tone="warn" title={UNCONFIRMED_NOTICE} /> : null}
          {error ? <InlineBanner tone="crit" title={error} /> : null}
        </div>
      }
    />
  );
}
