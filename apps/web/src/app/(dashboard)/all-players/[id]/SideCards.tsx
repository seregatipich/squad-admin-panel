'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useApiResource } from '@/lib/use-polled-resource';
import type { RosterResponse } from '../../servers/[id]/roster-format';
import type { IpHistory, NameHistory } from './player-detail';
import type { PresenceResponse } from './presence';
import s from './profile.module.css';
import { flagCode, fmtHm, fmtHours, fmtShortDate, otherAccountsLabel } from './profile-format';
import { CheckGlyph, CopyGlyph, ExternalGlyph, WarnGlyph } from './profile-icons';
import type { SteamSnapshot } from './SteamProfileSection';

/** How long a copy control shows its «copied» state. */
const COPIED_MS = 1200;

/** `true` for {@link COPIED_MS} after `flash()`; drives the green «copied» state. */
function useCopyFlash(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  return [
    copied,
    (text: string) => {
      void navigator.clipboard
        ?.writeText(text)
        .then(() => setCopied(true))
        .catch(() => setCopied(false));
    },
  ];
}

/** Длинный ID обрезается посередине: `e0500…0001` (§1.2); полное значение — в `title` и копии. */
function middleTruncate(value: string, head = 5, tail = 4): string {
  return value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
}

function CopyChip({
  value,
  label,
  truncate = false,
}: {
  value: string;
  label: string;
  truncate?: boolean;
}) {
  const [copied, copy] = useCopyFlash();
  return (
    <button
      className={`${s.chip}${copied ? ` ${s.ok}` : ''}`}
      type="button"
      aria-label={`Копировать ${label}`}
      title={truncate ? value : undefined}
      onClick={() => copy(value)}
    >
      <span>{truncate ? middleTruncate(value) : value}</span>
      {copied ? <CheckGlyph /> : <CopyGlyph />}
    </button>
  );
}

function CopyIconButton({ value }: { value: string }) {
  const [copied, copy] = useCopyFlash();
  return (
    <button
      className={`${s.cp}${copied ? ` ${s.ok}` : ''}`}
      type="button"
      aria-label={`Копировать ${value}`}
      onClick={() => copy(value)}
    >
      {copied ? <CheckGlyph /> : <CopyGlyph />}
    </button>
  );
}

/**
 * «Сейчас в игре»: shown only while the player has an open session — server, time in the
 * session, squad and kit role from the server's live roster (`—` while unknown), and a button
 * that copies the admin teleport command.
 */
export function NowPlayingCard({
  playerId,
  steamId64,
  name,
  onLiveChange,
}: {
  playerId: string;
  steamId64: string | null;
  name: string;
  /** Есть ли открытая сессия — для бейджа «в игре» у ника; из того же ответа, без нового запроса. */
  onLiveChange?: (live: boolean) => void;
}) {
  const read = useApiResource<PresenceResponse>(
    `/api/v1/players/${encodeURIComponent(playerId)}/presence`,
    {
      intervalMs: 60_000,
    },
  );
  const [copied, copy] = useCopyFlash();
  const session = read.data?.sessions.find((row) => row.disconnected_at === null);
  const live = read.data ? Boolean(session) : null;
  useEffect(() => {
    if (live !== null) onLiveChange?.(live);
  }, [live, onLiveChange]);
  const roster = useApiResource<RosterResponse>(
    session?.server_id ? `/api/v1/servers/${session.server_id}/roster` : null,
    { intervalMs: 60_000 },
  );
  if (!session) return null;
  const entry = roster.data?.players.find((row) => row.player_id === playerId);
  const squad =
    entry?.squad_id == null
      ? null
      : (roster.data?.squads?.find(
          (row) => row.team_id === entry.team_id && row.squad_id === entry.squad_id,
        )?.name ?? `Squad ${entry.squad_id}`);
  const elapsed = (Date.now() - new Date(session.connected_at).getTime()) / 1000;
  const command = `AdminTeleportToPlayer ${steamId64 ?? name}`;

  return (
    <section aria-label="Сейчас в игре" className={s.card}>
      <div className={s.chd}>
        <h2 className={s.ttl}>
          <span aria-hidden="true" className={s.liveDot} />
          Сейчас в игре <span className={s.sub}>{fmtHm(elapsed)}</span>
        </h2>
        <button className={`${s.b} ${s.bSm}`} type="button" onClick={() => copy(command)}>
          {copied ? 'Скопировано' : 'Копировать телепорт'}
        </button>
      </div>
      <div className={`${s.nowl} ${s.nowl3}`}>
        <span>
          <span className={s.k}>Сервер</span>{' '}
          <b>{session.server_name ?? session.server_slug ?? '—'}</b>
        </span>
        <span>
          <span className={s.k}>Сквад</span> <b>{squad ?? '—'}</b>
        </span>
        <span>
          <span className={s.k}>Роль</span> <b>{entry?.role ?? '—'}</b>
        </span>
      </div>
    </section>
  );
}

/**
 * Identification block: SteamID64 and EOS ID as copy chips, the Steam account date with the
 * VAC state, Squad hours from Steam, the known names (current one green) and, when the viewer
 * may see them, the IP addresses with country flags, the latest one marked «последний».
 */
export function IdentityCard({
  steamId64,
  eosId,
  currentName,
  steam,
  names,
  ips,
  ipsVisible,
}: {
  steamId64: string | null;
  eosId: string | null;
  currentName: string;
  steam: SteamSnapshot;
  names: NameHistory[];
  ips: IpHistory[];
  ipsVisible: boolean;
}) {
  const otherNames = [...names]
    .sort((a, b) => b.last_seen_at.localeCompare(a.last_seen_at))
    .map((entry) => entry.name)
    .filter((entry, index, all) => entry !== currentName && all.indexOf(entry) === index);
  const sortedIps = [...ips].sort((a, b) => b.last_seen_at.localeCompare(a.last_seen_at));
  const vacBanned = steam.vac_banned === true || (steam.vac_ban_count ?? 0) > 0;
  const steamChecked = Boolean(steam.steam_checked_at);

  return (
    <section aria-label="Ключевые данные" className={`${s.card} ${s.idcard}`}>
      <dl className={s.idl}>
        <div className={s.kvr}>
          <dt>SteamID64</dt>
          <dd>
            {steamId64 ? (
              <CopyChip value={steamId64} label="SteamID64" />
            ) : (
              <span className={s.nil}>—</span>
            )}
          </dd>
        </div>
        <div className={s.kvr}>
          <dt>EOS ID</dt>
          <dd>
            {eosId ? (
              <CopyChip value={eosId} label="EOS ID" truncate />
            ) : (
              <span className={s.nil}>—</span>
            )}
          </dd>
        </div>
        <div className={s.kvr}>
          <dt>Steam</dt>
          <dd>
            <span className={s.mono}>
              {steam.steam_account_created_at
                ? `создан ${fmtShortDate(steam.steam_account_created_at)}`
                : '—'}
            </span>
            {steamChecked ? (
              vacBanned ? (
                <span className={`${s.bdg} ${s.tgBan}`}>VAC-бан</span>
              ) : (
                <span className={`${s.bdg} ${s.tgOk}`}>
                  <CheckGlyph size={11} strokeWidth={3} />
                  Без VAC-банов
                </span>
              )
            ) : null}
            {steamId64 ? (
              <a
                className={s.extlk}
                href={`https://steamcommunity.com/profiles/${steamId64}`}
                target="_blank"
                rel="noopener noreferrer"
                title="Профиль в Steam"
              >
                Открыть в Steam
                <ExternalGlyph />
                <span className={s.sr}> — откроется в новой вкладке</span>
              </a>
            ) : null}
          </dd>
        </div>
        <div className={s.kvr}>
          <dt>Squad</dt>
          <dd>
            <span className={s.mono}>
              {steam.steam_playtime_minutes == null
                ? '—'
                : fmtHours(steam.steam_playtime_minutes * 60)}
            </span>
          </dd>
        </div>
        <div className={s.kvr}>
          <dt>Ники</dt>
          <dd>
            <span className={`${s.nk} ${s.nkCur}`} title="Текущий ник">
              {currentName}
              <span className={s.sr}> (текущий)</span>
            </span>
            {otherNames.map((entry) => (
              <span key={entry} className={s.nk}>
                {entry}
              </span>
            ))}
          </dd>
        </div>
      </dl>
      {ipsVisible && sortedIps.length > 0 ? (
        <div className={s.ipsec}>
          <h2 className={s.iph}>
            IP адреса <span className={s.mono}>{sortedIps.length}</span>
          </h2>
          <ul className={s.ipl}>
            {sortedIps.map((entry, index) => {
              const code = flagCode(entry.country_code);
              const others = entry.other_accounts ?? 0;
              return (
                <li key={entry.ip} className={`${s.ipr}${others > 0 ? ` ${s.iprAlt}` : ''}`}>
                  <span
                    className={s.flag}
                    title={entry.country_name ?? undefined}
                    aria-hidden="true"
                  >
                    {code ? <span className={`fi fi-${code}`} /> : null}
                  </span>
                  <span className={`${s.mono} ${s.ipv}`}>{entry.ip}</span>
                  <CopyIconButton value={entry.ip} />
                  {index === 0 ? <span className={`${s.bdg} ${s.tgOk}`}>последний</span> : null}
                  {others > 0 && entry.other_player_id ? (
                    <Link
                      className={`${s.bdg} ${s.tgTk}`}
                      href={`/all-players/${entry.other_player_id}`}
                      title="Другие аккаунты с этим IP"
                    >
                      <WarnGlyph />
                      {otherAccountsLabel(others)}
                    </Link>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
