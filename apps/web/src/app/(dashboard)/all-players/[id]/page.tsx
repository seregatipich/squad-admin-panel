'use client';

import { use, useCallback, useEffect, useState } from 'react';

import { BannedNameRuleModal } from '@/components/BannedNameRuleModal';
import { DirectMessageButton } from '@/components/DirectMessageModal';
import { DossierSection } from '@/components/DossierSection';
import { PlayerMarks } from '@/components/PlayerMarks';
import { RecentMatchesSection } from '@/components/RecentMatchesSection';
import {
  Button,
  ButtonLink,
  Collapsible,
  CopyIcon,
  DateTime,
  GroupedList,
  GroupedRow,
  IconButton,
  InlineBanner,
  PageContainer,
  PageHeader,
  Skeleton,
} from '@/components/ui';
import { describeLoadError } from '@/lib/load-error';
import { hasPermission, useMe } from '@/lib/me-context';
import { useApiResource } from '@/lib/use-polled-resource';
import { isUuid } from '@/lib/uuid';
import { AltsSection } from './AltsSection';
import { BonusSection } from './BonusSection';
import { ChatHistorySection } from './ChatHistorySection';
import { ClanWidget } from './ClanWidget';
import { DiscordLinkSection } from './DiscordLinkSection';
import { EvidenceSection } from './EvidenceSection';
import { ExternalBansSection } from './ExternalBansSection';
import { IssueLinksSection } from './IssueLinksSection';
import { LocationSection } from './LocationSection';
import { ModerationHistorySection } from './ModerationHistorySection';
import { NameHistorySection } from './NameHistorySection';
import { NickBanSection } from './NickBanSection';
import { NotesSection } from './NotesSection';
import { PanelAccessSection } from './PanelAccessSection';
import { PlayerAdminSummary } from './PlayerAdminSummary';
import { PlayerKillsSection } from './PlayerKillsSection';
import { PlayerTeamkillsSection } from './PlayerTeamkillsSection';
import { PlaysWithSection } from './PlaysWithSection';
import { PresenceSection } from './PresenceSection';
import { ProfileTabPanel, ProfileTabs } from './ProfileTabs';
import type { PlayerResponse } from './player-detail';
import { fmtDuration } from './presence';
import { QuickActionsRow } from './QuickActionsRow';
import { ReportPlayerSection } from './ReportPlayerSection';
import { ReportsSection } from './ReportsSection';
import { SeedContributionSection } from './SeedContributionSection';
import { SteamProfileSection } from './SteamProfileSection';
import { SubscriptionGrantSection } from './SubscriptionGrantSection';
import { WhitelistQuickAction } from './WhitelistQuickAction';

const BACK_TO_LIST = { backHref: '/all-players', backLabel: 'К списку игроков' } as const;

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
  const [banTarget, setBanTarget] = useState<string | null>(null);
  const [nickBanRefreshKey, setNickBanRefreshKey] = useState(0);
  // WhitelistQuickAction and PanelAccessSection each fetch the same player role; bumping this
  // after either mutates it makes both refetch, so neither shows a stale role.
  const [roleRefreshKey, setRoleRefreshKey] = useState(0);
  const onRoleChanged = useCallback(() => setRoleRefreshKey((key) => key + 1), []);
  const [evidenceRefreshKey, setEvidenceRefreshKey] = useState(0);
  const [eosCopied, setEosCopied] = useState(false);

  useEffect(() => {
    if (!eosCopied) return;
    const timer = setTimeout(() => setEosCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [eosCopied]);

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

  const { player, clan, names, ips, locations, ips_visible, geo_configured } = data;
  const canManageRoles = hasPermission(me, 'user:manage_roles');
  const canEditWhitelist = hasPermission(me, 'whitelist:edit');
  const canBan = me?.squad_permissions?.includes('ban') ?? false;
  const canChat = me?.squad_permissions?.includes('chat') ?? false;
  const canViewIps = hasPermission(me, 'player:view_ips');
  const canUnban = hasPermission(me, 'mod:unban');
  const canSetFlags = hasPermission(me, 'player:set_flags');
  const canAccessPanel = hasPermission(me, 'player:view');
  const canManageEconomy = me?.can_manage_economy ?? false;
  const canViewServers = hasPermission(me, 'server:view');
  const canViewEvents = hasPermission(me, 'events:view');
  const canViewCombat = me?.combat_view === true;

  async function copyEosId() {
    if (!player.eos_id) return;
    try {
      await navigator.clipboard.writeText(player.eos_id);
      setEosCopied(true);
    } catch {
      setEosCopied(false);
    }
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        {...BACK_TO_LIST}
        title={
          <span className="flex items-center gap-3">
            {player.avatar_url ? (
              // The manual route or periodic worker replaces the initials placeholder once a Steam avatar is stored.
              // Аватар декоративен — имя игрока стоит рядом в том же заголовке.
              // biome-ignore lint/performance/noImgElement: avatar_url is a stored external Steam URL, not optimizable by next/image
              <img
                data-testid="player-avatar"
                src={player.avatar_url}
                alt=""
                className="h-9 w-9 shrink-0 rounded-ctl bg-raised object-cover"
              />
            ) : (
              <span
                data-testid="player-avatar"
                aria-hidden="true"
                className="grid h-9 w-9 shrink-0 place-items-center rounded-ctl border border-line bg-raised font-mono text-[13px] font-medium text-ink-2"
              >
                {initials(player.canonical_name)}
              </span>
            )}
            {player.canonical_name}
          </span>
        }
        status={<ClanWidget clan={clan} />}
        actions={
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap">
            <QuickActionsRow
              playerId={playerId}
              name={player.canonical_name}
              permissions={me?.permissions ?? []}
              canBanNick={canBan}
              onBanNick={() => setBanTarget(player.canonical_name)}
            />
            <DirectMessageButton
              playerId={playerId}
              name={player.canonical_name}
              canChat={canChat}
              buttonSize="lg"
              buttonVariant="info"
            />
            <ButtonLink href={`/all-players/${playerId}/compare`} size="lg" variant="primary">
              Сравнить онлайн
            </ButtonLink>
          </div>
        }
      />

      <NickBanSection nick={player.canonical_name} refreshKey={nickBanRefreshKey} />

      <PlayerMarks playerId={playerId} canEdit={canSetFlags} />

      <WhitelistQuickAction
        playerId={playerId}
        canEdit={canEditWhitelist}
        canManageRoles={canManageRoles}
        roleRefreshKey={roleRefreshKey}
        onRoleChanged={onRoleChanged}
      />

      <ReportPlayerSection playerId={playerId} canViewServers={canViewServers} />

      <ProfileTabs>
        {/*
          История открывается первой: сверху сводка и то, по чему решает член администрации
          (наказания, тимкиллы, чат), снизу статистика.
        */}
        <ProfileTabPanel slug="history" label="История" tone="crit">
          <Collapsible defaultOpen>
            <PlayerAdminSummary playerId={playerId} />
          </Collapsible>

          <Collapsible defaultOpen>
            <ModerationHistorySection
              playerId={playerId}
              viewerPlayerId={me?.player_id ?? null}
              canUnban={canUnban}
              onEvidenceDetached={() => setEvidenceRefreshKey((key) => key + 1)}
            />
          </Collapsible>

          {canViewCombat ? (
            <Collapsible defaultOpen>
              <PlayerTeamkillsSection playerId={playerId} />
            </Collapsible>
          ) : null}

          {canViewEvents ? (
            <Collapsible defaultOpen>
              <ChatHistorySection playerId={playerId} />
            </Collapsible>
          ) : null}

          {canViewCombat ? (
            <Collapsible defaultOpen>
              <PlayerKillsSection playerId={playerId} />
            </Collapsible>
          ) : null}
        </ProfileTabPanel>

        <ProfileTabPanel slug="overview" label="Обзор" tone="accent">
          <Collapsible defaultOpen>
            <GroupedList title="Профиль">
              <GroupedRow
                label="SteamID64"
                control={
                  player.steam_id64 ? (
                    <a
                      href={`https://steamcommunity.com/profiles/${player.steam_id64}`}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-accent no-underline hover:brightness-110"
                    >
                      {player.steam_id64}
                    </a>
                  ) : (
                    <span className="text-ink-3">—</span>
                  )
                }
              />
              <GroupedRow
                label="EOS ID"
                control={
                  player.eos_id != null ? (
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <span className="font-mono">{player.eos_id}</span>
                      <IconButton
                        icon={<CopyIcon />}
                        label="Скопировать EOS ID"
                        onClick={copyEosId}
                      />
                      {eosCopied ? <span className="text-xs text-good">скопировано</span> : null}
                    </span>
                  ) : (
                    <span className="text-ink-3">—</span>
                  )
                }
              />
              <GroupedRow
                label="Впервые замечен"
                control={<DateTime value={player.first_seen_at} />}
              />
              <GroupedRow label="Был(а)" control={<DateTime value={player.last_seen_at} />} />
              <GroupedRow
                label="Наиграно"
                control={
                  <span className="font-mono tabular-nums">
                    {fmtDuration(player.total_time_played_seconds)}
                  </span>
                }
              />
            </GroupedList>
          </Collapsible>

          <Collapsible defaultOpen>
            <SteamProfileSection
              playerId={playerId}
              steamId64={player.steam_id64}
              snapshot={player}
            />
          </Collapsible>
        </ProfileTabPanel>

        <ProfileTabPanel slug="roles" label="Роли" tone="warn">
          <Collapsible defaultOpen>
            <PanelAccessSection
              playerId={playerId}
              canManage={canManageRoles}
              roleRefreshKey={roleRefreshKey}
              onRoleChanged={onRoleChanged}
            />
          </Collapsible>
        </ProfileTabPanel>

        <ProfileTabPanel slug="discord" label="Discord" tone="accent">
          <Collapsible defaultOpen>
            <DiscordLinkSection playerId={playerId} me={me} />
          </Collapsible>
        </ProfileTabPanel>

        <ProfileTabPanel slug="bonuses" label="Бонусы" tone="good">
          <Collapsible defaultOpen>
            <BonusSection
              playerId={playerId}
              canManage={canManageEconomy}
              canAssign={canManageRoles}
            />
          </Collapsible>

          <Collapsible defaultOpen>
            <SubscriptionGrantSection playerId={playerId} />
          </Collapsible>

          <Collapsible defaultOpen>
            <SeedContributionSection playerId={playerId} />
          </Collapsible>
        </ProfileTabPanel>

        <ProfileTabPanel slug="activity" label="Активность" tone="good">
          <Collapsible defaultOpen>
            <PresenceSection playerId={playerId} />
          </Collapsible>

          <Collapsible defaultOpen>
            <DossierSection playerId={playerId} />
          </Collapsible>

          <Collapsible defaultOpen>
            <RecentMatchesSection playerId={playerId} />
          </Collapsible>
        </ProfileTabPanel>

        <ProfileTabPanel slug="moderation" label="Модерация" tone="crit">
          <Collapsible defaultOpen>
            <ReportsSection playerId={playerId} />
          </Collapsible>

          <Collapsible defaultOpen>
            <IssueLinksSection playerId={playerId} />
          </Collapsible>

          <Collapsible defaultOpen>
            <EvidenceSection playerId={playerId} refreshKey={evidenceRefreshKey} />
          </Collapsible>

          <Collapsible defaultOpen>
            <ExternalBansSection playerId={playerId} canBan={canBan} />
          </Collapsible>
        </ProfileTabPanel>

        <ProfileTabPanel slug="notes" label="Заметки и ники" tone="accent">
          <Collapsible defaultOpen>
            <NotesSection playerId={playerId} me={me} />
          </Collapsible>

          <Collapsible defaultOpen>
            <NameHistorySection names={names} canBan={canBan} onBanName={setBanTarget} />
          </Collapsible>
        </ProfileTabPanel>

        <ProfileTabPanel slug="network" label="Сеть" tone="warn">
          <Collapsible defaultOpen>
            <LocationSection
              playerId={playerId}
              ips={ips}
              locations={locations}
              ipsVisible={ips_visible}
              geoConfigured={geo_configured}
            />
          </Collapsible>

          {canViewIps ? (
            <Collapsible defaultOpen>
              <AltsSection playerId={playerId} />
            </Collapsible>
          ) : null}

          {canAccessPanel ? (
            <Collapsible defaultOpen>
              <PlaysWithSection playerId={playerId} />
            </Collapsible>
          ) : null}
        </ProfileTabPanel>
      </ProfileTabs>

      <BannedNameRuleModal
        open={banTarget !== null}
        initial={{ pattern: banTarget ?? '', match_type: 'exact' }}
        onClose={() => setBanTarget(null)}
        onSaved={() => {
          setBanTarget(null);
          setNickBanRefreshKey((key) => key + 1);
        }}
      />
    </PageContainer>
  );
}

function initials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => Array.from(w)[0] ?? '')
    .join('')
    .toUpperCase();
}
