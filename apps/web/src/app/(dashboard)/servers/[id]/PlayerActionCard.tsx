'use client';
import type { ReactNode } from 'react';
import { useId, useState } from 'react';
import type { DossierSkill } from '@/components/dossier';
import {
  BookIcon,
  CalendarIcon,
  ChatIcon,
  CrosshairIcon,
  FlagIcon,
  Modal,
  SkullIcon,
  SwordsIcon,
} from '@/components/ui';
import { handleTablistKeyDown } from '@/components/ui/roving-tabs';
import type { PlayerMark } from '@/lib/marks';
import { invalidateReadCache } from '@/lib/read-cache';
import { useCachedResource } from '@/lib/use-polled-resource';
import { PlayerActions } from './player-card-actions';
import { PlayerActivity } from './player-card-activity';
import { BanNotices, UnbanDialog } from './player-card-bans';
import { PlayerHeader } from './player-card-header';
import {
  type DiscordState,
  type ModerationActionRow,
  type PresenceDay,
  type PresenceRange,
  type ProfilePlayer,
  pickActiveBan,
} from './player-card-helpers';
import { MarksPanel } from './player-card-marks';
import { ChatPanel, CombatPanel, HistoryPanel, JoinsPanel } from './player-card-panels';
import { activeBansPath, PRESENCE_DEFAULT_RANGE, presenceDailyPath } from './player-card-prefetch';
import { CombatSummary, PlayerIdentity } from './player-card-summary';
import type { QuickRequest, quickAbilities } from './QuickModerationDialog';
import type { RosterPlayer } from './roster-format';
import type { SquadActionRequest } from './SquadActionDialog';
import { useUnbanFlow } from './use-unban-flow';

type CardTab = 'marks' | 'chat' | 'frags' | 'deaths' | 'teamkills' | 'joins' | 'history';

const TABS: ReadonlyArray<{ id: CardTab; label: string; icon: typeof ChatIcon }> = [
  { id: 'marks', label: 'Метки', icon: FlagIcon },
  { id: 'chat', label: 'Чат', icon: ChatIcon },
  { id: 'frags', label: 'Фраги', icon: SwordsIcon },
  { id: 'deaths', label: 'Смерти', icon: SkullIcon },
  { id: 'teamkills', label: 'Тимкиллы', icon: CrosshairIcon },
  { id: 'joins', label: 'Заходы', icon: CalendarIcon },
  { id: 'history', label: 'История', icon: BookIcon },
];

/** Вкладки, которые API отдаёт только с флагом роли `combat_view`. */
const COMBAT_TABS: ReadonlySet<CardTab> = new Set<CardTab>(['frags', 'deaths', 'teamkills']);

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
  const tabsId = useId();
  const canFlags = panelPermissions.includes('player:set_flags');
  const canViewEvents = panelPermissions.includes('events:view');
  const canUnban = panelPermissions.includes('mod:unban');

  // Досье, метки и журнал грузятся лениво и по-отдельности через общий кэш
  // (его греет hover-префетч ростера); сбой секции не ломает остальные.
  const playerPath = playerId ? `/api/v1/players/${playerId}` : null;
  const marksRead = useCachedResource<{ items?: PlayerMark[] }>(
    playerPath && `${playerPath}/marks?include_cleared=true`,
  );
  const activeBanRead = useCachedResource<{ actions?: ModerationActionRow[] }>(
    playerId && activeBansPath(playerId),
  );
  const dossier = useCachedResource<{ skill?: DossierSkill }>(
    playerPath && `${playerPath}/dossier`,
  ).data;
  const profileBody = useCachedResource<{
    player?: ProfilePlayer;
    clan?: { name: string; tags: string[] } | null;
    locations?: Array<{ country_code: string; country_name: string | null }>;
  }>(playerPath).data;
  const discord = useCachedResource<DiscordState>(playerPath && `${playerPath}/discord`).data;
  const primetimeBody = useCachedResource<{ primetime?: { label: string } | null }>(
    playerPath && `${playerPath}/primetime`,
  ).data;
  // График активности грузится отдельным запросом на каждый диапазон:
  // переключатель 30/90/365 не должен перетягивать остальные секции.
  const presenceRead = useCachedResource<{
    series?: PresenceDay[];
    live?: { online: boolean; since: string | null };
  }>(playerId && presenceDailyPath(playerId, presenceRange));

  const marks = marksRead.data?.items ?? [];
  const skill = dossier?.skill ?? null;
  const profile = profileBody?.player ?? null;
  const clanTag = profileBody?.clan ? (profileBody.clan.tags[0] ?? profileBody.clan.name) : null;
  const firstLocation = profileBody?.locations?.[0];
  const location = firstLocation
    ? (firstLocation.country_name ?? firstLocation.country_code)
    : null;
  const primetime = primetimeBody?.primetime?.label ?? null;
  const presence = presenceRead.data?.series ?? [];
  const liveSince = presenceRead.data?.live?.online ? (presenceRead.data.live.since ?? null) : null;
  const activeBan = pickActiveBan(activeBanRead.data?.actions, serverId);
  const unban = useUnbanFlow({
    playerId,
    activeBan,
    onSettled: () => {
      setHistoryVersion((version) => version + 1);
      void activeBanRead.refresh();
    },
  });
  const activeMarks = marks.filter((m) => m.active);
  const showUnban = canUnban && activeBan !== null;
  const canBanNick = panelPermissions.includes('mod:ban_perm');
  const visibleTabs = TABS.filter((t) => {
    if (t.id === 'chat') return canViewEvents;
    if (COMBAT_TABS.has(t.id)) return canViewCombat;
    return true;
  });

  function renderPanel(id: CardTab, panelPlayerId: string): ReactNode {
    switch (id) {
      case 'marks':
        return (
          <MarksPanel
            playerId={panelPlayerId}
            marks={marks}
            failed={marksRead.error !== null}
            canEdit={canFlags}
            onChanged={() => {
              // Метки изменены действием — свежий ответ не должен прийти из кэша, который грел hover-префетч.
              invalidateReadCache(`/api/v1/players/${panelPlayerId}/marks`);
              void marksRead.refresh();
            }}
          />
        );
      case 'chat':
        return <ChatPanel playerId={panelPlayerId} />;
      case 'joins':
        return <JoinsPanel playerId={panelPlayerId} />;
      case 'history':
        return <HistoryPanel playerId={panelPlayerId} reloadToken={historyVersion} />;
      case 'frags':
      case 'deaths':
      case 'teamkills':
        return <CombatPanel playerId={panelPlayerId} kind={id} />;
    }
  }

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
          clanTag={clanTag}
          activeMarks={activeMarks}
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
          notice={unban.notice}
          onDismissNotice={unban.dismissNotice}
          activeBan={activeBan}
        />

        <PlayerIdentity
          player={player}
          profile={profile}
          discord={discord}
          location={location}
          primetime={primetime}
        />

        {/* Плашки онлайна и график активности — по умолчанию за 30 дней. */}
        <PlayerActivity
          profile={profile}
          matches={skill ? skill.matches : null}
          liveSince={liveSince}
          series={presence}
          range={presenceRange}
          failed={presenceRead.error !== null}
          onRetry={() => void presenceRead.refresh()}
          onRangeChange={(value) => setPresenceRange(value as PresenceRange)}
        />

        {skill ? <CombatSummary skill={skill} role={player.role} /> : null}

        {/* Горизонтальная лента вкладок под общим блоком. */}
        {playerId ? (
          <div>
            <div
              role="tablist"
              aria-label="Разделы карточки игрока"
              onKeyDown={(event) =>
                handleTablistKeyDown(
                  event,
                  visibleTabs.map((t) => t.id),
                  tab,
                  setTab,
                )
              }
              className="-mx-1 flex gap-1 overflow-x-auto border-b border-line px-1"
            >
              {visibleTabs.map(({ id, label, icon: TabIcon }) => {
                const selected = tab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    id={`${tabsId}-tab-${id}`}
                    aria-selected={selected}
                    aria-controls={`${tabsId}-panel-${id}`}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => setTab(id)}
                    className={`-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition ${
                      selected
                        ? 'border-accent text-ink'
                        : 'border-transparent text-ink-3 hover:text-ink-2'
                    }`}
                  >
                    <TabIcon className="size-3.5" />
                    {label}
                    {id === 'marks' && activeMarks.length > 0 ? (
                      <span className="rounded-sm bg-warn/15 px-1 text-2xs text-warn-ink">
                        {activeMarks.length}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            {/* Неактивные вкладки остаются смонтированными (hidden): переключение
                между «фрагами» и «тимкиллами» не должно перезапрашивать API. */}
            <div className="pt-3">
              {visibleTabs.map(({ id }) => (
                <div
                  key={id}
                  role="tabpanel"
                  id={`${tabsId}-panel-${id}`}
                  aria-labelledby={`${tabsId}-tab-${id}`}
                  hidden={tab !== id}
                >
                  {renderPanel(id, playerId)}
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
      <UnbanDialog playerName={player.name} activeBan={activeBan} unban={unban} />
    </Modal>
  );
}
