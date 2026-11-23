'use client';

import 'flag-icons/css/flag-icons.min.css';
import { use, useState } from 'react';
import { RoleBadge } from '@/components/RoleBadge';
import {
  Button,
  InlineBanner,
  PageContainer,
  PageHeader,
  Skeleton,
  StatusBadge,
} from '@/components/ui';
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
import { PROFILE_ANCHOR, type ProfileSection, ProfileSectionNav } from './ProfileSectionNav';
import {
  PLAYER_ROLE_TTL_MS,
  type PlayerResponse,
  playerRolePath,
  type SingleRole,
} from './player-detail';
import s from './profile.module.css';
import { type ActivityAction, activeBanLine, fmtHours, fmtShortDate } from './profile-format';
import { IdentityCard, NowPlayingCard } from './SideCards';

/** Якоря блоков профиля: `#notes` уже ведут сюда из ленты заметок. */
const ANCHOR = {
  overview: 'overview',
  punishments: 'punishments',
  notes: 'notes',
  evidence: 'evidence',
  chat: 'chat',
  online: 'online',
} as const;

/** Ряд «вкладок» профиля (§2.C); «Чат» — только с правом читать события, как и сам блок. */
function profileSections(
  canViewChat: boolean,
  counts: { notes?: number; evidence?: number },
): ProfileSection[] {
  // §2.C / review-pkg4 W4в: порядок как в спеке, у заметок и доказательств — счётчики.
  return [
    { id: ANCHOR.overview, label: 'Обзор' },
    { id: ANCHOR.punishments, label: 'Наказания' },
    ...(canViewChat ? [{ id: ANCHOR.chat, label: 'Чат' }] : []),
    { id: ANCHOR.online, label: 'Онлайн' },
    { id: ANCHOR.notes, label: 'Заметки', count: counts.notes },
    { id: ANCHOR.evidence, label: 'Доказательства', count: counts.evidence },
  ];
}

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
  // Счётчики вкладок «Заметки» и «Доказательства» приходят от самих карточек (W4в).
  const [notesTotal, setNotesTotal] = useState<number | undefined>(undefined);
  const [evidenceCount, setEvidenceCount] = useState<number | undefined>(undefined);
  const [live, setLive] = useState(false);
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
  const nowPlaying = (
    <NowPlayingCard
      playerId={playerId}
      steamId64={player.steam_id64}
      name={player.canonical_name}
      onLiveChange={setLive}
    />
  );
  const playerRole = role.data?.role ?? null;
  const skill = dossier.data?.skill;
  const actionRows = actions.data?.actions;

  return (
    <div className={s.root}>
      <ProfileHeader
        back={{ href: BACK_TO_LIST.backHref, label: BACK_TO_LIST.backLabel }}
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
        badges={
          playerRole || live ? (
            <span className="inline-flex flex-wrap items-center gap-1.5">
              {playerRole ? <RoleBadge name={playerRole.name} color={playerRole.color} /> : null}
              {live ? <StatusBadge state="good" size="sm" pulse label="в игре" /> : null}
            </span>
          ) : null
        }
      />
      {/* §2.C: «Сейчас в игре» — полосой сразу под шапкой, до вкладок, на любой ширине (review-pkg4 W2). */}
      <div className={s.nowTop}>{nowPlaying}</div>
      <ProfileSectionNav
        sections={profileSections(hasPermission(me, 'events:view'), {
          notes: notesTotal,
          evidence: evidenceCount,
        })}
      />
      <div id={ANCHOR.overview} className={`${s.mn} ${PROFILE_ANCHOR}`}>
        <div className={s.center}>
          <div id={ANCHOR.punishments} className={PROFILE_ANCHOR}>
            <ActivityCard
              playerId={playerId}
              playerName={player.canonical_name}
              actions={actionRows}
              actionsError={actions.errorMessage}
              isStaff={Boolean(role.data?.role)}
              canViewEvents={hasPermission(me, 'events:view')}
              canViewCombat={me?.combat_view === true}
            />
          </div>
          <div className={s.duo}>
            <RolesCard playerId={playerId} />
            <CoplayCard playerId={playerId} />
          </div>
          {hasPermission(me, 'events:view') ? (
            <div id={ANCHOR.chat} className={PROFILE_ANCHOR}>
              <ChatCard playerId={playerId} />
            </div>
          ) : null}
          <div id={ANCHOR.online} className={PROFILE_ANCHOR}>
            <OnlineCard playerId={playerId} />
          </div>
          <div id={ANCHOR.notes} className={PROFILE_ANCHOR}>
            <NotesCard playerId={playerId} onTotal={setNotesTotal} />
          </div>
          <div id={ANCHOR.evidence} className={PROFILE_ANCHOR}>
            <EvidenceSection playerId={playerId} onCount={setEvidenceCount} />
          </div>
        </div>
        <div className={`${s.center} ${s.side}`}>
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
