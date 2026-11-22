'use client';

import Link from 'next/link';
import { type ReactNode, useEffect, useState } from 'react';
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
 * @param extra Бейджи сразу после ника («Discord», «бан»).
 * @param nameClassName Классы ника вместо обычных (цвет ссылки задаёт экран).
 */
export function PlayerIdentityCell({
  name,
  href,
  playerId,
  playerIdHref,
  extra,
  nameClassName = 'text-accent no-underline hover:brightness-110',
}: {
  name: ReactNode;
  href?: string;
  playerId: string | null | undefined;
  playerIdHref?: string;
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
      {playerId ? <PlayerIdLine value={playerId} href={playerIdHref} /> : null}
    </div>
  );
}

/** Вторая строка с идентификатором и кнопкой копирования; отдельно — для карточек и шапок. */
export function PlayerIdLine({ value, href }: { value: string; href?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  const label = copied ? 'Скопировано' : `Скопировать ${value}`;
  return (
    <div className="group/identity flex min-w-0 items-center gap-1">
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="truncate font-mono text-[11px] text-ink-3 no-underline hover:text-accent"
          data-slot="player-id"
        >
          {value}
        </a>
      ) : (
        <span className="truncate font-mono text-[11px] text-ink-3" data-slot="player-id">
          {value}
        </span>
      )}
      <button
        type="button"
        aria-label={label}
        title={label}
        onClick={(event) => {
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
        }}
        className="grid size-5 shrink-0 place-items-center rounded-ctl text-ink-4 opacity-0 transition-opacity duration-150 hover:bg-raised hover:text-ink focus-visible:opacity-100 group-hover/identity:opacity-100 in-[tr:hover]:opacity-100 in-[li:hover]:opacity-100 pointer-coarse:-my-3 pointer-coarse:size-10 pointer-coarse:opacity-100"
      >
        {copied ? (
          <CheckIcon aria-hidden className="size-3 text-good" />
        ) : (
          <CopyIcon aria-hidden className="size-3" />
        )}
      </button>
    </div>
  );
}
