'use client';

import { useEffect, useState } from 'react';
import type { LiveServer, PlayerIp, PlayerName, SteamProfile } from '@/lib/data/dto';
import s from './profile.module.css';
import { flagCode, fmtHours, fmtShortDate } from './profile-format';
import { CheckGlyph, CopyGlyph, ExternalGlyph } from './profile-icons';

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
 * «Сейчас в игре»: the player's live entry on the first readable server (`Dossier.live`, the
 * `/players/{id}/live` snapshot): server, squad and kit, plus the teleport command to copy.
 */
export function NowPlayingCard({
  live,
  serverName,
  steamId64,
  name,
}: {
  live: LiveServer | null;
  serverName: string | null;
  steamId64: string | null;
  name: string;
}) {
  const [copied, copy] = useCopyFlash();
  if (!live) return null;
  const { player } = live;
  const command = `AdminTeleportToPlayer ${steamId64 ?? name}`;

  return (
    <section aria-label="Сейчас в игре" className={s.card}>
      <div className={s.chd}>
        <h2 className={s.ttl}>
          <span aria-hidden="true" className={s.liveDot} />
          Сейчас в игре
          {live.stale ? <span className={s.sub}>данные могут отставать</span> : null}
        </h2>
        <button className={`${s.b} ${s.bSm}`} type="button" onClick={() => copy(command)}>
          {copied ? 'Скопировано' : 'Копировать телепорт'}
        </button>
      </div>
      <div className={`${s.nowl} ${s.nowl3}`}>
        <span>
          <span className={s.k}>Сервер</span> <b>{serverName ?? '—'}</b>
        </span>
        <span>
          <span className={s.k}>Сквад</span>{' '}
          <b>{player.squad_id == null ? '—' : `Squad ${player.squad_id}`}</b>
          {player.is_squad_leader ? <span className={s.sub}> · командир</span> : null}
        </span>
        <span>
          <span className={s.k}>Кит</span> <b>{player.kit ?? '—'}</b>
        </span>
      </div>
    </section>
  );
}

/**
 * Identification block: SteamID64 and EOS ID as copy chips, the Steam account date with its VAC
 * state and Squad hours (`Dossier.steam`, once fetched), the known names (current one green) and,
 * for `players:view_ip`, the IP addresses with country flags, the latest one marked «последний».
 */
export function IdentityCard({
  steamId64,
  eosId,
  currentName,
  steam,
  names,
  ips,
}: {
  steamId64: string | null;
  eosId: string | null;
  currentName: string;
  steam: SteamProfile | null;
  names: PlayerName[];
  /** `null` while unknown or without `players:view_ip`. */
  ips: PlayerIp[] | null;
}) {
  const otherNames = [...names]
    .sort((a, b) => b.last_seen_at.localeCompare(a.last_seen_at))
    .map((entry) => entry.name)
    .filter((entry, index, all) => entry !== currentName && all.indexOf(entry) === index);
  const sortedIps = [...(ips ?? [])].sort((a, b) => b.last_seen_at.localeCompare(a.last_seen_at));
  const vacBanned = (steam?.vac_bans ?? 0) > 0;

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
              {steam?.account_created_at ? `создан ${fmtShortDate(steam.account_created_at)}` : '—'}
            </span>
            {steam ? (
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
              {steam?.squad_minutes == null ? '—' : fmtHours(steam.squad_minutes * 60)}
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
      {sortedIps.length > 0 ? (
        <div className={s.ipsec}>
          <h2 className={s.iph}>
            IP адреса <span className={s.mono}>{sortedIps.length}</span>
          </h2>
          <ul className={s.ipl}>
            {sortedIps.map((entry, index) => {
              const code = flagCode(entry.country);
              return (
                <li key={entry.ip} className={s.ipr}>
                  <span
                    className={s.flag}
                    title={[entry.city, entry.country].filter(Boolean).join(', ') || undefined}
                    aria-hidden="true"
                  >
                    {code ? <span className={`fi fi-${code}`} /> : null}
                  </span>
                  <span className={`${s.mono} ${s.ipv}`}>{entry.ip}</span>
                  <CopyIconButton value={entry.ip} />
                  {index === 0 ? <span className={`${s.bdg} ${s.tgOk}`}>последний</span> : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
