'use client';

import { type ReactNode, useEffect, useState } from 'react';
import { Badge, Button, Card, IconButton } from '@/components/ui';
import type { LiveServer, PlayerIp, PlayerName, SteamProfile } from '@/lib/data/dto';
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
      className={`inline-flex items-center gap-2 font-mono text-xs transition-colors ${
        copied ? 'text-good-ink' : 'text-ink hover:text-ink-2'
      }`}
      type="button"
      aria-label={`Копировать ${label}`}
      title={truncate ? value : undefined}
      onClick={() => copy(value)}
    >
      <span>{truncate ? middleTruncate(value) : value}</span>
      <span className={copied ? 'text-good' : 'text-ink-3'}>
        {copied ? <CheckGlyph /> : <CopyGlyph />}
      </span>
    </button>
  );
}

function CopyIconButton({ value }: { value: string }) {
  const [copied, copy] = useCopyFlash();
  return (
    <IconButton
      icon={copied ? <CheckGlyph /> : <CopyGlyph />}
      label={`Копировать ${value}`}
      className={copied ? 'text-good' : 'text-ink-3'}
      onClick={() => copy(value)}
    />
  );
}

/**
 * «Сейчас в игре»: the player's live entry on the first readable server (`Dossier.live`, the
 * `/players/{id}/live` snapshot): server, squad and kit in one row, plus the teleport command to copy.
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
  const fact = (label: string, value: ReactNode, mono = false) => (
    <span className="flex items-baseline gap-2 text-xs text-ink-3">
      {label}
      <b className={`font-normal text-ink ${mono ? 'font-mono text-xs' : 'text-[13px]'}`}>
        {value}
      </b>
    </span>
  );

  return (
    <section
      aria-label="Сейчас в игре"
      className="flex min-h-11 flex-wrap items-center gap-x-6 gap-y-1 rounded-card border border-line bg-surface py-1.5 pl-4 pr-2"
    >
      <h2 className="flex items-center gap-2 text-[13px] font-medium text-ink">
        <span aria-hidden="true" className="size-2 animate-pulse rounded-full bg-good" />
        Сейчас в игре
        {live.stale ? (
          <span className="text-xs font-normal text-ink-4">данные могут отставать</span>
        ) : null}
      </h2>
      {fact('Сервер', serverName ?? '—')}
      <span className="flex items-baseline gap-2 text-xs text-ink-3">
        Сквад
        <span className="text-[13px] text-ink">
          <b className="font-normal">
            {player.squad_id == null ? '—' : `Squad ${player.squad_id}`}
          </b>
          {player.is_squad_leader ? <span> · командир</span> : null}
        </span>
      </span>
      {fact('Кит', player.kit ?? '—', true)}
      <Button size="sm" className="ml-auto" onClick={() => copy(command)}>
        {copied ? 'Скопировано' : 'Копировать телепорт'}
      </Button>
    </section>
  );
}

const ROW =
  'grid min-h-9 grid-cols-[84px_minmax(0,1fr)] items-center gap-3 border-b border-line px-4 py-1.5 last:border-b-0';
const TERM = 'text-xs text-ink-3';
const VALUE = 'flex min-w-0 flex-wrap items-center gap-2';
const NIL = 'text-ink-4';

/**
 * Identification block: SteamID64 and EOS ID as copy chips, the Steam account date with its VAC
 * state and Squad hours (`Dossier.steam`, once fetched), the known names (current one accented)
 * and, for `players:view_ip`, the IP addresses with country flags, the latest one marked «последний».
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
    <Card as="section" padding="none">
      <dl>
        <div className={ROW}>
          <dt className={TERM}>SteamID64</dt>
          <dd className={VALUE}>
            {steamId64 ? (
              <CopyChip value={steamId64} label="SteamID64" />
            ) : (
              <span className={NIL}>—</span>
            )}
          </dd>
        </div>
        <div className={ROW}>
          <dt className={TERM}>EOS ID</dt>
          <dd className={VALUE}>
            {eosId ? (
              <CopyChip value={eosId} label="EOS ID" truncate />
            ) : (
              <span className={NIL}>—</span>
            )}
          </dd>
        </div>
        <div className={ROW}>
          <dt className={TERM}>Steam</dt>
          <dd className={VALUE}>
            <span className="font-mono text-xs text-ink">
              {steam?.account_created_at ? `создан ${fmtShortDate(steam.account_created_at)}` : '—'}
            </span>
            {steam ? (
              vacBanned ? (
                <Badge tone="crit" size="sm">
                  VAC-бан
                </Badge>
              ) : (
                <Badge tone="good" size="sm">
                  <CheckGlyph size={11} strokeWidth={3} />
                  Без VAC-банов
                </Badge>
              )
            ) : null}
            {steamId64 ? (
              <a
                className="inline-flex items-center gap-1 text-xs font-medium text-accent no-underline hover:brightness-110"
                href={`https://steamcommunity.com/profiles/${steamId64}`}
                target="_blank"
                rel="noopener noreferrer"
                title="Профиль в Steam"
              >
                Открыть в Steam
                <ExternalGlyph />
                <span className="sr-only"> — откроется в новой вкладке</span>
              </a>
            ) : null}
          </dd>
        </div>
        <div className={ROW}>
          <dt className={TERM}>Squad</dt>
          <dd className={VALUE}>
            <span className="font-mono text-xs text-ink">
              {steam?.squad_minutes == null ? '—' : fmtHours(steam.squad_minutes * 60)}
            </span>
          </dd>
        </div>
        <div className={ROW}>
          <dt className={TERM}>Ники</dt>
          <dd className={VALUE}>
            <span title="Текущий ник">
              <Badge tone="accent" size="sm">
                {currentName}
                <span className="sr-only"> (текущий)</span>
              </Badge>
            </span>
            {otherNames.map((entry) => (
              <Badge key={entry} size="sm">
                {entry}
              </Badge>
            ))}
          </dd>
        </div>
      </dl>
      {sortedIps.length > 0 ? (
        <div className="border-t border-line pb-1">
          <h2 className="flex items-baseline gap-1.5 px-4 pb-1 pt-2 text-2xs uppercase tracking-[0.1em] text-ink-3">
            IP адреса <span className="font-mono text-xs tracking-normal">{sortedIps.length}</span>
          </h2>
          <ul>
            {sortedIps.map((entry, index) => {
              const code = flagCode(entry.country);
              return (
                <li key={entry.ip} className="flex h-8 items-center gap-2 px-4">
                  <span
                    className="inline-flex w-4 shrink-0 text-xs leading-none"
                    title={[entry.city, entry.country].filter(Boolean).join(', ') || undefined}
                    aria-hidden="true"
                  >
                    {code ? <span className={`fi fi-${code}`} /> : null}
                  </span>
                  <span className="font-mono text-xs text-ink">{entry.ip}</span>
                  <CopyIconButton value={entry.ip} />
                  {index === 0 ? (
                    <span className="ml-auto">
                      <Badge size="sm">последний</Badge>
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </Card>
  );
}
