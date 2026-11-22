'use client';
import { RoleIcon, RoleName } from '@/components/RoleIcon';
import { buttonClassName, FlagIcon, UserIcon } from '@/components/ui';
import type { PlayerMark } from '@/lib/marks';
import { markToneClass, type ProfilePlayer } from './player-card-helpers';
import {
  formatTimeOnServer,
  kitIconSrc,
  kitLabel,
  type RosterPlayer,
  squadLabel,
  teamLabel,
} from './roster-format';
import { CrownGlyph } from './squad-crown';

/** Шапка: аватар/кит, имя с кланом и ролью, статусы под ником, активные метки справа. */
export function PlayerHeader({
  player,
  profile,
  clanTag,
  activeMarks,
  onOpenMarks,
}: {
  player: RosterPlayer;
  profile: ProfilePlayer | null;
  clanTag: string | null;
  activeMarks: PlayerMark[];
  onOpenMarks: () => void;
}) {
  return (
    <div className="flex items-center gap-3">
      <PlayerAvatar player={player} avatarUrl={profile?.avatar_url} />
      <PlayerTitle player={player} clanTag={clanTag} />
      <div className="flex shrink-0 flex-col items-end gap-1.5">
        {player.player_id ? (
          // Обычная <a>, а не ButtonLink: next/link внутри нативного
          // <dialog> не даёт переход — ссылка уходит полной навигацией.
          <a
            href={`/all-players/${player.player_id}`}
            className={buttonClassName({ className: 'no-underline' })}
          >
            Профиль
          </a>
        ) : null}
        {/* Активные метки — значки справа; клик ведёт на вкладку «Метки». */}
        <MarkBadges activeMarks={activeMarks} onOpenMarks={onOpenMarks} />
      </div>
    </div>
  );
}

function PlayerAvatar({
  player,
  avatarUrl,
}: {
  player: RosterPlayer;
  avatarUrl: string | null | undefined;
}) {
  const kit = kitLabel(player.role);
  return (
    <span className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-card border border-line bg-surface text-ink-2">
      {avatarUrl ? (
        // biome-ignore lint/performance/noImgElement: external avatar, small thumbnail
        <img
          src={avatarUrl}
          alt={player.name}
          width={64}
          height={64}
          className="size-16 object-cover"
        />
      ) : kitIconSrc(player.role) ? (
        // biome-ignore lint/performance/noImgElement: kit icon is a small static asset from public/
        <img
          src={kitIconSrc(player.role) ?? ''}
          alt={kit ?? player.role ?? ''}
          width={56}
          height={56}
          className="size-14 [filter:var(--kit-icon-filter)]"
        />
      ) : (
        <UserIcon className="size-8" />
      )}
    </span>
  );
}

function PlayerTitle({ player, clanTag }: { player: RosterPlayer; clanTag: string | null }) {
  const violations = player.violation_count ?? 0;
  return (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 className="truncate text-lg font-semibold text-ink">{player.name}</h3>
        {clanTag ? <span className="text-sm text-ink-3">[{clanTag}]</span> : null}
        {player.panel_role ? (
          <span className="inline-flex items-center gap-1.5 text-sm font-medium">
            <RoleIcon name={player.panel_role.name} color={player.panel_role.color} />
            <RoleName name={player.panel_role.name} color={player.panel_role.color} />
          </span>
        ) : null}
      </div>
      <PlayerStatusLine player={player} />
      {violations > 0 && (
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-2xs">
          <span className="rounded-sm bg-warn/15 px-1.5 py-0.5 font-medium text-warn-ink">
            Нарушений: {violations}
          </span>
        </div>
      )}
    </div>
  );
}

function PlayerStatusLine({ player }: { player: RosterPlayer }) {
  const kit = kitLabel(player.role);
  const where =
    player.team_id != null
      ? `Команда ${teamLabel(player.team_id)}${player.squad_id != null ? ` · Отряд ${squadLabel(player.squad_id)}` : ' · без отряда'}`
      : 'Без команды';
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-3">
      {kit ? <span>{kit}</span> : null}
      <span>{where}</span>
      {player.is_leader ? (
        <span className="inline-flex items-center gap-1 text-ink-2">
          <SquadLeaderMark /> командир
        </span>
      ) : null}
      {player.first_seen_at ? (
        <span className="text-good">
          на сервере {formatTimeOnServer(player.first_seen_at, Date.now())}
        </span>
      ) : null}
    </div>
  );
}

function MarkBadges({
  activeMarks,
  onOpenMarks,
}: {
  activeMarks: PlayerMark[];
  onOpenMarks: () => void;
}) {
  if (activeMarks.length === 0) return null;
  return (
    <div className="flex max-w-60 flex-wrap justify-end gap-1">
      {activeMarks.slice(0, 4).map((mark) => (
        <button
          key={mark.id}
          type="button"
          onClick={onOpenMarks}
          title={mark.comment ?? mark.mark_type.label_ru}
          className={`inline-flex items-center gap-1 rounded-sm border border-line border-l-2 bg-raised px-1.5 py-0.5 text-2xs font-medium ${markToneClass(mark.mark_type.severity)}`}
        >
          <FlagIcon className="size-3 shrink-0" />
          {mark.mark_type.label_ru}
        </button>
      ))}
      {activeMarks.length > 4 ? (
        <button
          type="button"
          onClick={onOpenMarks}
          className="rounded-sm bg-raised px-1.5 py-0.5 text-2xs text-ink-3"
        >
          +{activeMarks.length - 4}
        </button>
      ) : null}
    </div>
  );
}

function SquadLeaderMark() {
  return (
    <span role="img" aria-label="Командир отряда" className="inline-flex text-ink-2">
      <CrownGlyph className="size-4" />
    </span>
  );
}
