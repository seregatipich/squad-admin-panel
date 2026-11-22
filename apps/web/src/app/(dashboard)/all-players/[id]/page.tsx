'use client';

import 'flag-icons/css/flag-icons.min.css';
import { use } from 'react';
import { Button, InlineBanner, PageContainer, PageHeader, Skeleton } from '@/components/ui';
import { describeLoadError } from '@/lib/load-error';
import { canBanNick, hasPermission, useMe } from '@/lib/me-context';
import { useApiResource, useCachedResource } from '@/lib/use-polled-resource';
import { isUuid } from '@/lib/uuid';
import { ActivityCard } from './ActivityCard';
import { ChatCard } from './ChatCard';
import { EvidenceSection } from './EvidenceSection';
import { CoplayCard, NotesCard, RolesCard } from './MainCards';
import { OnlineCard } from './OnlineCard';
import { ProfileHeader } from './ProfileHeader';
import {
  PLAYER_ROLE_TTL_MS,
  type PlayerResponse,
  playerRolePath,
  type SingleRole,
} from './player-detail';
import s from './profile.module.css';
import { type ActivityAction, activeBanLine, fmtHours, fmtShortDate } from './profile-format';
import { IdentityCard, NowPlayingCard } from './SideCards';

const BACK_TO_LIST = { backHref: '/all-players', backLabel: 'К списку игроков' } as const;

/** Moderation journal rows the profile reads: the activity card and the active-ban line. */
const ACTIONS_LIMIT = 50;

interface DossierSkill {
  skill: { matches: number; kd: number | null; winrate: number | null };
}

/**
 * Player profile (`/all-players/<id>`), laid out as the approved mockup: a header with the
 * moderation buttons, a wide main column (activity, roles, co-players, notes, chat, online)
 * and a narrow sticky side column (in-game status, identification).
 */
export default function PlayerDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id: playerId } = use(params);
  // The route segment arrives URL-decoded and every section builds API paths from it:
  // anything but a UUID is refused before a single request.
  const validPlayerId = isUuid(playerId);
  const {
    data,
    error: loadError,
    refresh: refreshPlayer,
  } = useApiResource<PlayerResponse>(validPlayerId ? `/api/v1/players/${playerId}` : null);
  const { me, refresh: refreshMe } = useMe({ enabled: validPlayerId });
  const actions = useApiResource<{ actions: ActivityAction[] }>(
    validPlayerId ? `/api/v1/players/${playerId}/moderation-actions?limit=${ACTIONS_LIMIT}` : null,
  );
  const dossier = useApiResource<DossierSkill>(
    validPlayerId ? `/api/v1/players/${playerId}/dossier` : null,
  );
  const role = useCachedResource<{ role: SingleRole | null }>(
    validPlayerId ? playerRolePath(playerId) : null,
    {
      ttlMs: PLAYER_ROLE_TTL_MS,
    },
  );

  /** «Повторить» повторяет ровно те же два запроса, что и загрузка при открытии. */
  const err = loadError ? describeLoadError(loadError) : null;
  const load = () => {
    void refreshPlayer();
    void refreshMe();
  };

  if (!validPlayerId) {
    return (
      <PageContainer width="wide">
        <PageHeader {...BACK_TO_LIST} title="Карточка игрока" />
        <InlineBanner
          tone="crit"
          title="Некорректный идентификатор игрока"
          description="Ссылка повреждена: откройте игрока из списка."
        />
      </PageContainer>
    );
  }

  if (err) {
    return (
      <PageContainer width="wide">
        <PageHeader {...BACK_TO_LIST} title="Карточка игрока" />
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить карточку игрока"
          description={err}
          action={
            <Button size="sm" onClick={load}>
              Повторить
            </Button>
          }
        />
      </PageContainer>
    );
  }

  if (!data) {
    return (
      <PageContainer width="wide">
        <PageHeader {...BACK_TO_LIST} title="Карточка игрока" />
        <Skeleton variant="card" count={3} label="Загрузка карточки игрока" />
      </PageContainer>
    );
  }

  const { player, names, ips, ips_visible } = data;
  const skill = dossier.data?.skill;
  const actionRows = actions.data?.actions;

  return (
    <div className={s.root}>
      <ProfileHeader
        playerId={playerId}
        name={player.canonical_name}
        steamId64={player.steam_id64}
        hasEosId={Boolean(player.eos_id)}
        avatarUrl={player.avatar_url ?? null}
        stats={{
          firstSeenLabel: fmtShortDate(player.first_seen_at),
          matches: skill ? skill.matches : null,
          serverHoursLabel: fmtHours(player.total_time_played_seconds),
          kd: skill?.kd ?? null,
          winratePercent: skill?.winrate == null ? null : Math.round(skill.winrate * 100),
        }}
        banLine={actionRows ? activeBanLine(actionRows) : null}
        permissions={me?.permissions ?? []}
        canBanNick={canBanNick(me)}
        canUnban={hasPermission(me, 'mod:unban')}
        canMessage={
          (me?.squad_permissions?.includes('chat') ?? false) && hasPermission(me, 'server:message')
        }
        onModerationChanged={() => void actions.refresh()}
      />
      <div className={s.mn}>
        <div className={s.center}>
          <ActivityCard
            playerId={playerId}
            playerName={player.canonical_name}
            actions={actionRows}
            actionsError={actions.errorMessage}
            isStaff={Boolean(role.data?.role)}
            canViewEvents={hasPermission(me, 'events:view')}
            canViewCombat={me?.combat_view === true}
          />
          <div className={s.duo}>
            <RolesCard playerId={playerId} />
            <CoplayCard playerId={playerId} />
          </div>
          <NotesCard playerId={playerId} />
          <EvidenceSection playerId={playerId} />
          {hasPermission(me, 'events:view') ? <ChatCard playerId={playerId} /> : null}
          <OnlineCard playerId={playerId} />
        </div>
        <div className={`${s.center} ${s.side}`}>
          <div className={s.nowSlot}>
            <NowPlayingCard
              playerId={playerId}
              steamId64={player.steam_id64}
              name={player.canonical_name}
            />
          </div>
          <div className={s.idSlot}>
            <IdentityCard
              steamId64={player.steam_id64}
              eosId={player.eos_id}
              currentName={player.canonical_name}
              steam={player}
              names={names}
              ips={ips}
              ipsVisible={ips_visible}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
