import type { HealthLevel } from '@/lib/host-health';
import { pluralize } from './shared';

/** Куда смотреть: спокойная строка или одно предупреждение. */
export type FleetFocusTone = 'calm' | 'warning' | 'critical';

export interface FleetFocusInput {
  alerts: readonly string[];
  healthLevel: HealthLevel;
  healthReasons: readonly string[];
  playersOnline: number;
  runningCount: number;
  /** Пока список серверов не пришёл, «остановлены» было бы ложью. */
  serversLoading: boolean;
  serversError: boolean;
}

export interface FleetFocusModel {
  tone: FleetFocusTone;
  /** Короткий вердикт: бейдж в покое, заголовок предупреждения иначе. */
  title: string;
  /** Одно предложение под вердиктом. */
  summary: string;
  /** Конкретные сигналы. Пусто, пока тон спокойный. */
  items: readonly string[];
}

function unique(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function playerSentence(playersOnline: number, runningCount: number): string {
  const players = `${playersOnline} ${pluralize(playersOnline, 'игрок', 'игрока', 'игроков')}`;
  const servers = `${runningCount} ${pluralize(runningCount, 'сервере', 'серверах', 'серверах')}`;
  return `${players} на ${servers}`;
}

/**
 * Один ответ на вопрос «нужно ли вмешиваться».
 *
 * Критичный хост попадает в вердикт даже при пустом списке тревог: иначе
 * «Критично» и «тревог нет» стоят рядом и взгляд не знает, чему верить.
 * Пока серверы грузятся и поломок нет, вердикт не называет парк остановленным.
 */
export function buildFleetFocus(input: FleetFocusInput): FleetFocusModel {
  const bridgeAlreadyListed = input.alerts.some((item) => item.startsWith('Bridge:'));
  const reasons = (
    input.healthLevel === 'critical' || input.healthLevel === 'warning' ? input.healthReasons : []
  ).filter((reason) => !(reason === 'bridge disconnected' && bridgeAlreadyListed));
  const items = unique([...input.alerts, ...reasons]);

  const tone: FleetFocusTone =
    input.alerts.length > 0 || input.healthLevel === 'critical'
      ? 'critical'
      : input.healthLevel === 'warning'
        ? 'warning'
        : 'calm';

  if (tone === 'critical' || tone === 'warning') {
    const countLabel = `${items.length} ${pluralize(items.length, 'сигнал', 'сигнала', 'сигналов')}`;
    return {
      tone,
      title: tone === 'critical' ? 'Нужно вмешательство' : 'Есть предупреждения',
      summary: items.length === 1 ? (items[0] ?? countLabel) : countLabel,
      items,
    };
  }

  if (input.serversLoading) {
    return {
      tone: 'calm',
      title: 'Смотрим',
      summary: 'Состояние серверов ещё считается.',
      items: [],
    };
  }

  if (input.serversError) {
    return {
      tone: 'calm',
      title: 'Список серверов недоступен',
      summary: 'Цифры игроков и серверов сейчас неизвестны.',
      items: [],
    };
  }

  if (input.runningCount === 0) {
    return {
      tone: 'calm',
      title: 'Серверы остановлены',
      summary: 'Игроков онлайн нет — ни один сервер не запущен.',
      items: [],
    };
  }

  if (input.healthLevel === 'unknown') {
    return {
      tone: 'calm',
      title: 'Серверы работают',
      summary: `${playerSentence(input.playersOnline, input.runningCount)}. Метрики хоста ещё не пришли.`,
      items: [],
    };
  }

  return {
    tone: 'calm',
    title: 'Всё в норме',
    summary: `${playerSentence(input.playersOnline, input.runningCount)}. Тревог нет.`,
    items: [],
  };
}
