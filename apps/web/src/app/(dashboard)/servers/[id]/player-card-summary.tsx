'use client';
import type { ReactNode } from 'react';
import type { DossierSkill } from '@/components/dossier';
import { formatDateTimeRu } from '@/lib/format';
import { type DiscordState, formatKd, type ProfilePlayer } from './player-card-helpers';
import { kitIconSrc, kitLabel, type RosterPlayer } from './roster-format';

function describeVac(profile: ProfilePlayer | null): string {
  if (profile?.vac_banned == null) return '—';
  if (!profile.vac_banned) return 'нет';
  return `да${profile.vac_ban_count ? ` ×${profile.vac_ban_count}` : ''}`;
}

function describeDiscord(discord: DiscordState | undefined): string {
  if (!discord) return '—';
  if (!discord.linked) return 'нет';
  return discord.discord_username ?? 'привязан';
}

/** Идентификация: две колонки «метка — значение». */
export function PlayerIdentity({
  player,
  profile,
  discord,
  location,
  primetime,
}: {
  player: RosterPlayer;
  profile: ProfilePlayer | null;
  discord: DiscordState | undefined;
  location: string | null;
  primetime: string | null;
}) {
  const steamId = profile?.steam_id64 ?? player.steam_id64;
  const identRows: Array<{ label: string; value: ReactNode; title?: string }> = [
    { label: 'Steam ID', value: steamId ?? '—', title: steamId ?? undefined },
    { label: 'EOS', value: player.eos_id || '—', title: player.eos_id || undefined },
    {
      label: 'VAC',
      value: describeVac(profile),
    },
    { label: 'Discord', value: describeDiscord(discord) },
    { label: 'Локация', value: location ?? '—' },
    { label: 'Прайм-тайм', value: primetime ?? '—' },
    { label: 'Первый заход', value: formatDateTimeRu(profile?.first_seen_at ?? null) },
    { label: 'Последний заход', value: formatDateTimeRu(profile?.last_seen_at ?? null) },
  ];

  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-1 rounded-card border border-line bg-raised/50 p-3 text-xs sm:grid-cols-2">
      {identRows.map(({ label, value, title }) => (
        <div key={label} className="flex items-baseline gap-2">
          <dt className="w-24 shrink-0 text-ink-3">{label}</dt>
          <dd className="min-w-0 flex-1 truncate font-mono text-ink-2" title={title}>
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Боевая сводка — плитки в одну строку. */
export function CombatSummary({ skill, role }: { skill: DossierSkill; role: string | null }) {
  const kit = kitLabel(role);

  return (
    <dl className="grid grid-cols-3 gap-2 sm:grid-cols-5">
      {(
        [
          ['K/D', formatKd(skill.kd, skill.deaths), 'text-accent-ink'],
          ['Убийства', skill.kills, 'text-ink'],
          ['Смерти', skill.deaths, 'text-ink'],
          ['ТК', skill.teamkills, skill.teamkills > 0 ? 'text-crit' : 'text-ink'],
          [kit ?? 'Кит', kitIconSrc(role) ? null : (kit ?? '—'), 'text-ink'],
        ] as const
      ).map(([label, value, tone], i) => (
        <div
          key={label}
          className="rounded-ctl border border-line bg-raised px-2.5 py-2 text-center"
        >
          <dd className={`text-lg font-semibold tabular-nums ${tone}`}>
            {i === 4 && kitIconSrc(role) ? (
              // biome-ignore lint/performance/noImgElement: kit icon is a small static asset from public/
              <img
                src={kitIconSrc(role) ?? ''}
                alt={kit ?? ''}
                width={24}
                height={24}
                className="mx-auto size-6 [filter:var(--kit-icon-filter)]"
              />
            ) : (
              (value ?? '—')
            )}
          </dd>
          <dt className="text-2xs text-ink-3">{label}</dt>
        </div>
      ))}
    </dl>
  );
}
