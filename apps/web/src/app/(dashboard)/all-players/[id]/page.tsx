'use client';

import 'flag-icons/css/flag-icons.min.css';
import type { ServerListResponse } from '@squad/shared-types';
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
import type { Dossier, Page, PlayerIp } from '@/lib/data/dto';
import type { ActionView } from '@/lib/data/moderation';
import { playerDossierPath, playerIpsPath, playerLabel } from '@/lib/data/players';
import { isFeatureEnabled } from '@/lib/features';
import { parsePlayerId } from '@/lib/ids';
import { describeLoadError } from '@/lib/load-error';
import { canBanNick, hasPermission, useMe } from '@/lib/me-context';
import { useApiResource, useCachedResource } from '@/lib/use-polled-resource';
import { ActivityCard } from './ActivityCard';
import { ChatCard } from './ChatCard';
import { EvidenceSection } from './EvidenceSection';
import { CoplayCard, NotesCard, RolesCard } from './MainCards';
import { OnlineCard } from './OnlineCard';
import { ProfileHeader } from './ProfileHeader';
import { PROFILE_ANCHOR, type ProfileSection, ProfileSectionNav } from './ProfileSectionNav';
import s from './profile.module.css';
import { activeBanLine, fmtHours, fmtShortDate } from './profile-format';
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
  return [
    { id: ANCHOR.overview, label: 'Обзор' },
    { id: ANCHOR.punishments, label: 'Наказания' },
    ...(canViewChat ? [{ id: ANCHOR.chat, label: 'Чат' }] : []),
    { id: ANCHOR.online, label: 'Онлайн' },
    { id: ANCHOR.notes, label: 'Заметки', count: counts.notes },
    ...(isFeatureEnabled('playerEvidence')
      ? [{ id: ANCHOR.evidence, label: 'Доказательства', count: counts.evidence }]
      : []),
  ];
}

const BACK_TO_LIST = { backHref: '/all-players', backLabel: 'К списку игроков' } as const;

/** Moderation journal rows the profile reads: the activity card and the active-ban line. */
const ACTIONS_LIMIT = 50;

/**
 * Player profile (`/all-players/<players.id>`): one `GET /players/{id}/dossier` feeds the header,
 * the in-game strip, roles and identification; the journal, chat, online, notes and evidence
 * cards load their own routes. A wide main column and a narrow sticky side column.
 */
export default function PlayerDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id: rawId } = use(params);
  // The route segment arrives URL-decoded and every section builds API paths from it: anything
  // but a positive `players.id` is refused before a single request.
  const id = parsePlayerId(rawId);
  const playerId = id === null ? '' : String(id);
  const dossier = useApiResource<Dossier>(id === null ? null : playerDossierPath(id));
  const { me, refresh: refreshMe } = useMe({ enabled: id !== null });
  const canViewIps = hasPermission(me, 'player:view_ips');
  const ips = useApiResource<PlayerIp[]>(id !== null && canViewIps ? playerIpsPath(id) : null);
  const servers = useCachedResource<ServerListResponse>(id === null ? null : '/api/v1/servers');
  const [notesTotal, setNotesTotal] = useState<number | undefined>(undefined);
  const [evidenceCount, setEvidenceCount] = useState<number | undefined>(undefined);
  const actions = useApiResource<Page<ActionView>>(
    id === null ? null : `/api/v1/players/${id}/moderation-actions?limit=${ACTIONS_LIMIT}`,
  );

  const err = dossier.error ? describeLoadError(dossier.error) : null;
  const load = () => {
    void dossier.refresh();
    void refreshMe();
  };

  if (id === null) {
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

  if (!dossier.data) {
    return (
      <PageContainer width="wide">
        <PageHeader {...BACK_TO_LIST} title="Карточка игрока" />
        <Skeleton variant="card" count={3} label="Загрузка карточки игрока" />
      </PageContainer>
    );
  }

  const { profile, steam, combat, presence, live, roles, bans: profileBans } = dossier.data;
  const name = playerLabel(profile);
  const serverNames = new Map(
    (servers.data?.items ?? []).map((server) => [server.id, server.display_name] as const),
  );
  const serverName = (serverId: string) => serverNames.get(serverId) ?? null;
  const activeBanIds = new Set((profileBans ?? []).map((ban) => ban.id));
  const liveEntry = live[0] ?? null;
  const actionRows = actions.data?.items;
  const roleNames = roles?.map((role) => role.role) ?? [];

  return (
    <div className={s.root}>
      <ProfileHeader
        back={{ href: BACK_TO_LIST.backHref, label: BACK_TO_LIST.backLabel }}
        playerId={playerId}
        name={name}
        steamId64={profile.steam_id}
        onlineServerId={profile.online_servers[0] ?? null}
        avatarUrl={steam?.avatar_url ?? null}
        stats={{
          firstSeenLabel: fmtShortDate(profile.first_seen_at),
          matches: combat.matches,
          serverHoursLabel: fmtHours(presence.play_minutes * 60),
          kd: combat.kd,
          winratePercent: null,
        }}
        banLine={activeBanLine(profileBans)}
        permissions={me?.permissions ?? []}
        canBanNick={canBanNick(me)}
        canUnban={hasPermission(me, 'mod:unban')}
        canMessage={
          (me?.squad_permissions?.includes('chat') ?? false) && hasPermission(me, 'server:message')
        }
        onModerationChanged={() => {
          void actions.refresh();
          void dossier.refresh();
        }}
        badges={
          roleNames.length > 0 || liveEntry ? (
            <span className="inline-flex flex-wrap items-center gap-1.5">
              {roleNames.map((role) => (
                <RoleBadge key={role} name={role} color="neutral" />
              ))}
              {liveEntry ? <StatusBadge state="good" size="sm" pulse label="в игре" /> : null}
            </span>
          ) : null
        }
      />
      {/* §2.C: «Сейчас в игре» — полосой сразу под шапкой, до вкладок, на любой ширине. */}
      <div className={s.nowTop}>
        <NowPlayingCard
          live={liveEntry}
          serverName={liveEntry ? serverName(liveEntry.server_id) : null}
          steamId64={profile.steam_id}
          name={name}
        />
      </div>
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
              playerName={name}
              actions={actionRows}
              actionsError={actions.errorMessage}
              activeBanIds={activeBanIds}
              serverNames={serverNames}
              isStaff={roleNames.length > 0}
              canViewEvents={hasPermission(me, 'events:view')}
            />
          </div>
          <div className={s.duo}>
            <RolesCard roles={roles} />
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
          {isFeatureEnabled('playerEvidence') ? (
            <div id={ANCHOR.evidence} className={PROFILE_ANCHOR}>
              <EvidenceSection playerId={playerId} onCount={setEvidenceCount} />
            </div>
          ) : null}
        </div>
        <div className={`${s.center} ${s.side}`}>
          <div className={s.idSlot}>
            <IdentityCard
              steamId64={profile.steam_id}
              eosId={profile.eos_id}
              currentName={name}
              steam={steam}
              names={profile.names}
              ips={ips.data ?? null}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
