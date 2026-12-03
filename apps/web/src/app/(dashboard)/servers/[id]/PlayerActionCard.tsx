'use client';
import { useState } from 'react';
import { Modal } from '@/components/ui';
import type { BanView } from '@/lib/data/bans';
import type { Page } from '@/lib/data/dto';
import {
  isActiveMark,
  itemsOf,
  MARK_TYPES_PATH,
  type MarkItems,
  type MarkTypeView,
  type MarkView,
  markTitles,
  playerMarksPath,
  playerMarksPrefix,
} from '@/lib/marks';
import { parseDailyPresence } from '@/lib/presence-daily';
import { invalidateReadCache } from '@/lib/read-cache';
import { useCachedResource } from '@/lib/use-polled-resource';
import { PlayerActions } from './player-card-actions';
import { PlayerActivity } from './player-card-activity';
import { BanNotices, UnbanDialog } from './player-card-bans';
import { PlayerHeader } from './player-card-header';
import {
  type DossierBody,
  type PlayerProfileBody,
  type PresenceRange,
  pickActiveBan,
  toProfilePlayer,
} from './player-card-helpers';
import { activeBansPath, PRESENCE_DEFAULT_RANGE, presenceRangePath } from './player-card-prefetch';
import { CombatSummary, PlayerIdentity } from './player-card-summary';
import { type CardTab, PlayerTabs } from './player-card-tabs';
import type { QuickRequest, quickAbilities } from './QuickModerationDialog';
import type { RosterPlayer } from './roster-format';
import type { SquadActionRequest } from './SquadActionDialog';
import { useUnbanFlow } from './use-unban-flow';

interface PlayerActionCardProps {
  player: RosterPlayer | null;
  /** Сервер, с ростера которого открыта карточка, — для приоритета бана этого сервера. */
  serverId: string;
  canChat: boolean;
  /** Squad `forceteamchange`: «Перекинуть в другую команду» и «Убрать из отряда». */
  canSquadActions?: boolean;
  onSquadAction?: (request: SquadActionRequest) => void;
  abilities: ReturnType<typeof quickAbilities>;
  /**
   * Панельные ключи из `GET /api/v1/me` (`permissions`, без фильтра `mod:`):
   * редактор меток смотрит `player:set_flags`, вкладка чата — `events:view`.
   */
  panelPermissions?: readonly string[];
  /**
   * Флаг роли `combat_view` из `GET /api/v1/me`: без него вкладки «Фраги»,
   * «Смерти» и «Тимкиллы» скрыты и их три запроса не уходят (API ответил бы 403).
   */
  canViewCombat?: boolean;
  onClose: () => void;
  onQuickAction: (request: QuickRequest) => void;
  onMessage: (player: RosterPlayer) => void;
}

/**
 * Карточка игрока по клику в живом составе: крупные действия с подписями, метки, боевая
 * сводка и последние наказания с автором. Сама карточка действий не выполняет:
 * предупреждение/кик/бан передаёт выше в `QuickModerationDialog`, сообщение — в
 * `DirectMessageModal`, чтобы вся модерация шла по одному проверенному пути.
 *
 * Досье, метки и журнал догружаются лениво и по отдельности: секция, не сумевшая загрузиться,
 * просто не показывается. Боевые вкладки без флага роли `combat_view` не показываются и не
 * запрашиваются.
 *
 * Игрок приходит из живого ростера, а не снимком с момента клика: после смены команды карточка
 * показывает новую команду и отряд, и действия уходят с ними. Состояние карточки (вкладка,
 * диапазон графика, окно разбана с причиной) принадлежит игроку и сбрасывается при смене
 * `eos_id`, поэтому текст, набранный для одного игрока, не переходит к следующему.
 */
export function PlayerActionCard({ player, ...props }: PlayerActionCardProps) {
  if (!player) return null;
  return <PlayerCard key={player.eos_id} player={player} {...props} />;
}

function PlayerCard({
  player,
  serverId,
  canChat,
  canSquadActions = false,
  onSquadAction,
  abilities,
  panelPermissions = [],
  canViewCombat = false,
  onClose,
  onQuickAction,
  onMessage,
}: PlayerActionCardProps & { player: RosterPlayer }) {
  const playerId = player.player_id;
  const [tab, setTab] = useState<CardTab>('history');
  const [presenceRange, setPresenceRange] = useState<PresenceRange>(PRESENCE_DEFAULT_RANGE);
  const [historyVersion, setHistoryVersion] = useState(0);
  const canFlags = panelPermissions.includes('player:set_flags');
  const canViewEvents = panelPermissions.includes('events:view');
  const canUnban = panelPermissions.includes('mod:unban');

  // Досье, метки и журнал грузятся лениво и по-отдельности через общий кэш
  // (его греет hover-префетч ростера); сбой секции не ломает остальные.
  const playerPath = playerId ? `/api/v1/players/${playerId}` : null;
  const marksRead = useCachedResource<MarkItems<MarkView>>(playerId && playerMarksPath(playerId));
  const markTypes = useCachedResource<MarkItems<MarkTypeView>>(playerId && MARK_TYPES_PATH).data;
  const activeBanRead = useCachedResource<Page<BanView>>(playerId && activeBansPath(playerId));
  const dossier = useCachedResource<DossierBody>(playerPath && `${playerPath}/dossier`).data;
  const profileBody = useCachedResource<PlayerProfileBody>(playerPath).data;
  // График активности грузится отдельным запросом на каждый диапазон:
  // переключатель 30/90/365 не должен перетягивать остальные секции.
  const presenceRead = useCachedResource<unknown>(
    playerId && presenceRangePath(playerId, presenceRange),
  );

  const marks = itemsOf(marksRead.data);
  const combat = dossier?.combat ?? null;
  const profile = toProfilePlayer(profileBody, dossier);
  const presenceRows = parseDailyPresence(presenceRead.data);
  const presence = presenceRows ?? [];
  const presenceDrifted = presenceRead.data != null && presenceRows === null;
  const online = (profileBody?.online_servers?.length ?? 0) > 0;
  const activeBan = pickActiveBan(activeBanRead.data?.items, serverId);
  const unban = useUnbanFlow({
    playerId,
    activeBan,
    onSettled: () => {
      setHistoryVersion((version) => version + 1);
      void activeBanRead.refresh();
    },
  });
  const activeMarks = marks.filter(isActiveMark);
  const showUnban = canUnban && activeBan !== null;
  const canBanNick = panelPermissions.includes('mod:ban_perm');

  return (
    <Modal
      open
      onClose={onClose}
      size="2xl"
      position="end"
      title={player.name}
      closeLabel="Закрыть"
    >
      <div className="space-y-3">
        <PlayerHeader
          player={player}
          profile={profile}
          activeMarks={activeMarks}
          markTitles={markTitles(itemsOf(markTypes))}
          onOpenMarks={() => setTab('marks')}
        />

        <PlayerActions
          player={player}
          serverId={serverId}
          abilities={abilities}
          canChat={canChat}
          canBanNick={canBanNick}
          canSquadActions={canSquadActions}
          showUnban={showUnban}
          onSquadAction={onSquadAction}
          onQuickAction={onQuickAction}
          onMessage={onMessage}
          onUnban={unban.begin}
        />

        <BanNotices
          checkFailed={activeBanRead.error !== null}
          onRetry={() => void activeBanRead.refresh()}
          serverId={serverId}
          activeBan={activeBan}
        />

        <PlayerIdentity player={player} profile={profile} />

        {/* Плашки онлайна и график активности — по умолчанию за 30 дней. */}
        <PlayerActivity
          profile={profile}
          matches={combat ? combat.matches : null}
          online={online}
          series={presence}
          range={presenceRange}
          failed={presenceRead.error !== null || presenceDrifted}
          onRetry={() => void presenceRead.refresh()}
          onRangeChange={(value) => setPresenceRange(value as PresenceRange)}
        />

        {combat ? <CombatSummary skill={combat} role={player.role} /> : null}

        {playerId ? (
          <PlayerTabs
            playerId={playerId}
            tab={tab}
            onTabChange={setTab}
            canViewEvents={canViewEvents}
            canViewCombat={canViewCombat}
            canFlags={canFlags}
            marks={marks}
            marksFailed={marksRead.error !== null}
            activeMarkCount={activeMarks.length}
            onMarksChanged={() => {
              // Метки изменены действием — свежий ответ не должен прийти из кэша, который грел hover-префетч.
              invalidateReadCache(playerMarksPrefix(playerId));
              void marksRead.refresh();
            }}
            historyVersion={historyVersion}
          />
        ) : null}
      </div>
      <UnbanDialog
        playerName={player.name}
        activeBan={activeBan}
        serverId={serverId}
        unban={unban}
      />
    </Modal>
  );
}
