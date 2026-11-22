import type { ComponentType } from 'react';
import {
  ArchiveIcon,
  BanIcon,
  BarChartIcon,
  BoltIcon,
  BoxesIcon,
  CalendarIcon,
  ChatIcon,
  ClipboardIcon,
  CogIcon,
  CrosshairIcon,
  CrownIcon,
  DashboardIcon,
  DatabaseIcon,
  DiscordIcon,
  EyeIcon,
  FilterIcon,
  GlobeIcon,
  HeartIcon,
  type IconProps,
  KeyIcon,
  LayersIcon,
  LinkIcon,
  ListCheckIcon,
  NoteIcon,
  RadarIcon,
  ServerIcon,
  ServerPlusIcon,
  ShieldCheckIcon,
  ShieldIcon,
  SkullIcon,
  SwordsIcon,
  TagIcon,
  TemplateIcon,
  TerminalIcon,
  TrophyIcon,
  UserIcon,
  UsersIcon,
  WarningIcon,
  WrenchIcon,
} from './icons';

/*
 * Значок и цвет каждого раздела: цвет принадлежит разделу, а не странице («Игроки» — бирюзовый,
 * «Серверы» — индиго). Классы перечислены текстом: Tailwind 4 не видит собираемые в рантайме.
 */
type Tone = 'sky' | 'indigo' | 'teal' | 'amber' | 'pink' | 'purple' | 'emerald';

const TONE_CLASS: Record<Tone, string> = {
  sky: 'text-sky-300',
  indigo: 'text-indigo-300',
  teal: 'text-teal-500',
  amber: 'text-amber-300',
  pink: 'text-pink-500',
  purple: 'text-purple-300',
  emerald: 'text-emerald-300',
};

type Entry = readonly [ComponentType<IconProps>, Tone];

const BY_HREF: Record<string, Entry> = {
  '/dashboard': [DashboardIcon, 'sky'],

  '/servers': [ServerIcon, 'indigo'],
  '/servers/new': [ServerPlusIcon, 'indigo'],
  '/servers/archive': [ArchiveIcon, 'indigo'],

  '/all-players': [UsersIcon, 'teal'],
  '/suspects': [EyeIcon, 'teal'],
  '/banned-names': [BanIcon, 'teal'],
  '/external-bans': [GlobeIcon, 'teal'],
  '/vips': [CrownIcon, 'teal'],
  '/users?segment=vip': [CrownIcon, 'teal'],
  '/users?segment=staff': [ShieldCheckIcon, 'teal'],
  '/users': [ShieldCheckIcon, 'teal'],

  '/statistics': [BarChartIcon, 'amber'],
  '/leaderboards': [TrophyIcon, 'amber'],
  '/matches': [SwordsIcon, 'amber'],
  '/combat-log': [CrosshairIcon, 'amber'],
  '/moderation/teamkills': [SkullIcon, 'amber'],

  '/clans': [ShieldIcon, 'pink'],
  '/events': [CalendarIcon, 'pink'],
  '/chat': [ChatIcon, 'pink'],
  '/notes': [NoteIcon, 'pink'],

  '/audit': [ClipboardIcon, 'purple'],
  '/logs': [TerminalIcon, 'purple'],

  '/settings': [CogIcon, 'emerald'],
  '/me': [CrownIcon, 'emerald'],
  '/settings/account': [UserIcon, 'emerald'],
  '/settings/groups': [UsersIcon, 'emerald'],
  '/settings/tokens': [KeyIcon, 'emerald'],
  '/settings/backup': [DatabaseIcon, 'emerald'],
  '/settings/mark-types': [TagIcon, 'emerald'],
  '/settings/chat-flags': [FilterIcon, 'emerald'],
  '/settings/alt-detection': [RadarIcon, 'emerald'],
  '/settings/whitelist': [ListCheckIcon, 'emerald'],
  '/settings/ban-sources': [LinkIcon, 'emerald'],
  '/settings/remote-lists': [BoxesIcon, 'emerald'],
  '/settings/seasons': [LayersIcon, 'emerald'],
  '/settings/message-templates': [TemplateIcon, 'emerald'],
  '/settings/alerts': [WarningIcon, 'emerald'],
  '/settings/automation': [BoltIcon, 'emerald'],
  '/settings/integrations/discord': [DiscordIcon, 'emerald'],
  '/settings/integrations/geoip': [GlobeIcon, 'emerald'],
};

/** Разделы верхней панели — по русскому `label` группы из `NAV_GROUPS`. */
const BY_GROUP: Record<string, Entry> = {
  Серверы: [ServerIcon, 'indigo'],
  Модерация: [ShieldIcon, 'teal'],
  Аналитика: [BarChartIcon, 'amber'],
  Журналы: [ClipboardIcon, 'purple'],
  Система: [CogIcon, 'emerald'],
  Игроки: [UsersIcon, 'teal'],
  Инструменты: [WrenchIcon, 'amber'],
  Сообщество: [HeartIcon, 'pink'],
  Аудит: [ClipboardIcon, 'purple'],
  Настройки: [CogIcon, 'emerald'],
};

/**
 * Вложенные разделы боковой панели — у них нет своего адреса, только `label`.
 * В свёрнутом рельсе видна только иконка, поэтому каждый такой раздел обязан её иметь.
 */
const BY_SECTION: Record<string, Entry> = {
  Статистика: [BarChartIcon, 'amber'],
  Разбор: [CrosshairIcon, 'amber'],
  Панель: [CogIcon, 'emerald'],
  Модерация: [ShieldIcon, 'emerald'],
  Игра: [SwordsIcon, 'emerald'],
  Автоматика: [BoltIcon, 'emerald'],
  // Свёрнутая группа сайдбара: в рельсе это одна иконка с меню журналов (спека §3.2).
  Журналы: [ClipboardIcon, 'purple'],
};

function render(entry: Entry | undefined, className: string, colored: boolean) {
  if (!entry) return null;
  const [Glyph, tone] = entry;
  return <Glyph className={colored ? `${className} ${TONE_CLASS[tone]}` : className} />;
}

/**
 * Значок страницы по её адресу; `null` для адреса без значка.
 * `colored` выключен в боковой панели: там значок наследует цвет пункта.
 */
export function navPageIcon(href: string | undefined, className = 'size-4', colored = true) {
  return href ? render(BY_HREF[href], className, colored) : null;
}

/** Значок раздела верхней панели по `label` группы; `null` для безымянной группы. */
export function navGroupIcon(groupLabel: string | undefined, className = 'size-[18px]') {
  return groupLabel ? render(BY_GROUP[groupLabel], className, true) : null;
}

/** Значок вложенного раздела боковой панели; `null`, если для подписи значка нет. */
export function navSectionIcon(label: string | undefined, className = 'size-4', colored = false) {
  return label ? render(BY_SECTION[label], className, colored) : null;
}
