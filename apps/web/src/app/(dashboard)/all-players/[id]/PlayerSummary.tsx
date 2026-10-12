import type { ReactNode } from 'react';
import { DateTime } from '@/components/ui';
import type { Player } from './player-detail';
import { fmtDuration } from './presence';

type Tone = 'neutral' | 'good' | 'warn' | 'crit';

const TILE_TONE: Record<Tone, string> = {
  neutral: 'border-line bg-surface',
  good: 'border-good/40 bg-good/5',
  warn: 'border-warn/40 bg-warn/5',
  crit: 'border-crit/40 bg-crit/10',
};

const VALUE_TONE: Record<Tone, string> = {
  neutral: 'text-ink',
  good: 'text-good',
  warn: 'text-warn-ink',
  crit: 'text-crit',
};

function Tile({
  label,
  tone = 'neutral',
  children,
}: {
  label: string;
  tone?: Tone;
  children: ReactNode;
}) {
  return (
    <div className={`rounded-card border px-4 py-3 ${TILE_TONE[tone]}`}>
      <dt className="text-sm text-ink-3">{label}</dt>
      <dd className={`mt-1 text-lg font-semibold tabular-nums ${VALUE_TONE[tone]}`}>{children}</dd>
    </div>
  );
}

/**
 * Статус Steam-аккаунта одной строкой. Цвет несёт состояние, но смысл всегда
 * есть и словами: «VAC ×1», «Игровых банов: 2», «Чисто». Пока Steam-данные ни
 * разу не обновлялись, статус неизвестен — показывается прочерк, а не «Чисто».
 */
function steamStanding(player: Player): { tone: Tone; text: string } {
  if (!player.steam_checked_at) return { tone: 'neutral', text: '—' };
  if (player.vac_banned) {
    return { tone: 'crit', text: `VAC${player.vac_ban_count ? ` ×${player.vac_ban_count}` : ''}` };
  }
  if ((player.game_ban_count ?? 0) > 0) {
    return { tone: 'warn', text: `Игровых банов: ${player.game_ban_count}` };
  }
  return { tone: 'good', text: 'Чисто' };
}

/**
 * Сводка профиля под шапкой: время в игре, первый и последний заход, статус
 * Steam. То, что оператор ищет в первую очередь, видно без перехода по вкладкам.
 */
export function PlayerSummary({ player, locale }: { player: Player; locale: string }) {
  const standing = steamStanding(player);
  return (
    <dl aria-label="Сводка по игроку" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Tile label="Времени в игре">{fmtDuration(player.total_time_played_seconds)}</Tile>
      <Tile label="Первый заход">
        <span className="text-base">
          <DateTime value={player.first_seen_at} locale={locale} />
        </span>
      </Tile>
      <Tile label="Последний визит">
        <span className="text-base">
          <DateTime value={player.last_seen_at} locale={locale} />
        </span>
      </Tile>
      <Tile label="Статус Steam" tone={standing.tone}>
        {standing.text}
      </Tile>
    </dl>
  );
}
