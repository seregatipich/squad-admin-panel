'use client';

import Link from 'next/link';
import { type MouseEvent, type ReactNode, useEffect, useState } from 'react';
import { CheckIcon, CopyIcon } from '@/components/ui/icons';
import { flashToast } from '@/lib/flash-toast';

/**
 * Игрок в списке: ник первой строкой, идентификатор (SteamID64 или EOS ID) второй — моноширинным
 * мелким `ink-3`, с кнопкой копирования (решение Сергея к спеке §1.3: отдельной колонки SteamID
 * больше нет). Кнопка проявляется при наведении на строку таблицы, карточку списка или сам блок и при
 * фокусе с клавиатуры; на тач-экранах (`pointer: coarse`) видна всегда — наведения там нет — и
 * занимает 40×40 (§1.7), не раздвигая строку. Успешное копирование подтверждается тостом «Скопировано».
 *
 * @param name Ник или любая подпись сущности.
 * @param href Ссылка на профиль; без неё ник — просто текст.
 * @param playerId Идентификатор второй строкой; `null` — второй строки нет.
 * @param playerIdHref Внешняя ссылка идентификатора (профиль Steam), если экран её давал.
 * @param eosId EOS ID для подсказки у SteamID64 — только если он уже пришёл в данных экрана.
 * @param extra Бейджи сразу после ника («Discord», «бан»).
 * @param nameClassName Классы ника вместо обычных (цвет ссылки задаёт экран).
 */
export function PlayerIdentityCell({
  name,
  href,
  playerId,
  playerIdHref,
  eosId,
  extra,
  nameClassName = 'text-accent no-underline hover:brightness-110',
}: {
  name: ReactNode;
  href?: string;
  playerId: string | null | undefined;
  playerIdHref?: string;
  /** EOS ID игрока, если он уже есть в данных: подсказка у строки SteamID64 (§2.F). */
  eosId?: string | null;
  extra?: ReactNode;
  nameClassName?: string;
}) {
  return (
    <div className="group/identity min-w-0" data-slot="player-identity">
      <div className="flex min-w-0 items-center gap-2">
        {href ? (
          <Link href={href} className={`min-w-0 truncate ${nameClassName}`}>
            {name}
          </Link>
        ) : (
          <span className="min-w-0 truncate text-ink">{name}</span>
        )}
        {extra}
      </div>
      {playerId ? (
        <PlayerIdLine
          value={playerId}
          href={playerIdHref}
          middle={playerId.length > 20}
          title={eosId && eosId !== playerId ? `EOS ID: ${eosId}` : undefined}
        />
      ) : null}
    </div>
  );
}

/** «e0500…0001»: длинный EOS/UUID режется посередине (§1.2); SteamID64 (17 цифр) остаётся целым. */
export function middleTruncate(value: string, keep = 5): string {
  return value.length > keep * 2 + 4 ? `${value.slice(0, keep)}…${value.slice(-4)}` : value;
}

const ID_TEXT = 'truncate font-mono text-[11px] text-ink-3';
const COPY_ICON =
  'grid size-5 shrink-0 place-items-center rounded-ctl text-ink-4 opacity-0 transition-opacity duration-150 group-hover/copy:text-ink focus-visible:opacity-100 group-hover/identity:opacity-100 in-[tr:hover]:opacity-100 in-[li:hover]:opacity-100 pointer-coarse:opacity-100';

/**
 * Вторая строка с идентификатором; отдельно — для карточек и шапок (§1.2 «SteamID64 игрока», §4b.7).
 *
 * Строка целиком — кнопка копирования: на desktop ⧉ проявляется по наведению, на таче копирует
 * тап по самой строке (цель касания 40px за счёт паддинга, высота строки не меняется). После
 * копирования — тост «Скопировано». Если у ID есть внешняя ссылка (профиль Steam), ID остаётся
 * ссылкой, а копирует отдельная ⧉ (на таче 40×40).
 *
 * @param value Идентификатор.
 * @param href Внешняя ссылка ID.
 * @param title Подсказка строки, например EOS ID у SteamID64.
 * @param middle Резать длинный ID посередине (EOS ID, UUID); полный — в подсказке.
 */
export function PlayerIdLine({
  value,
  href,
  title,
  middle = false,
}: {
  value: string;
  href?: string;
  title?: string;
  middle?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  const label = copied ? 'Скопировано' : `Скопировать ${value}`;
  const shown = middle ? middleTruncate(value) : value;
  const hint = [middle && shown !== value ? value : null, title].filter(Boolean).join(' · ');
  const copy = (event: MouseEvent) => {
    // Карточка или строка может быть ссылкой целиком: копирование не должно её открывать.
    event.preventDefault();
    event.stopPropagation();
    void navigator.clipboard
      ?.writeText(value)
      .then(() => {
        setCopied(true);
        flashToast('Скопировано');
      })
      .catch(() => setCopied(false));
  };
  const icon = copied ? (
    <CheckIcon aria-hidden className="size-3 text-good" />
  ) : (
    <CopyIcon aria-hidden className="size-3" />
  );

  if (href) {
    return (
      <div className="group/identity relative z-10 flex min-w-0 items-center gap-1">
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          title={hint || undefined}
          className={`${ID_TEXT} no-underline hover:text-accent`}
          data-slot="player-id"
        >
          {shown}
        </a>
        <button
          type="button"
          aria-label={label}
          title={label}
          onClick={copy}
          className={`${COPY_ICON} hover:bg-raised pointer-coarse:-my-3 pointer-coarse:size-10`}
        >
          {icon}
        </button>
      </div>
    );
  }
  return (
    <div className="group/identity relative z-10 flex min-w-0">
      <button
        type="button"
        aria-label={label}
        title={hint ? `${hint} · ${label}` : label}
        onClick={copy}
        data-slot="player-id-copy"
        className="group/copy -mx-1 flex min-w-0 cursor-copy items-center gap-1 rounded-ctl px-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent pointer-coarse:-my-3 pointer-coarse:min-h-10"
      >
        <span className={ID_TEXT} data-slot="player-id">
          {shown}
        </span>
        <span className={COPY_ICON}>{icon}</span>
      </button>
    </div>
  );
}
