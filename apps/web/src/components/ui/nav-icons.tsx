import type { ComponentType } from 'react';
import {
  ArchiveIcon,
  BanIcon,
  BarChartIcon,
  BellIcon,
  BoltIcon,
  CalendarIcon,
  CameraIcon,
  ChatIcon,
  ClipboardIcon,
  CogIcon,
  CoinIcon,
  CrosshairIcon,
  CrownIcon,
  DashboardIcon,
  DatabaseIcon,
  DiscordIcon,
  EyeIcon,
  FilterIcon,
  FlagIcon,
  GlobeIcon,
  HeartIcon,
  type IconProps,
  KeyIcon,
  LayersIcon,
  LinkIcon,
  ListCheckIcon,
  LockIcon,
  NoteIcon,
  RadarIcon,
  ScaleIcon,
  ServerIcon,
  ServerPlusIcon,
  ShieldCheckIcon,
  ShieldIcon,
  SkullIcon,
  SwapIcon,
  SwordsIcon,
  TagIcon,
  TemplateIcon,
  TerminalIcon,
  TicketIcon,
  TrophyIcon,
  UserIcon,
  UsersIcon,
  VoteIcon,
  WarningIcon,
  WrenchIcon,
} from './icons';

/*
 * Значок и цвет каждого раздела панели. Цвет принадлежит разделу, а не
 * странице: все пункты «Игроков» бирюзовые, все «Серверы» — индиго. Оператор
 * учит соответствие «цвет — раздел» один раз и дальше находит нужное краем
 * глаза. Классы перечислены текстом: Tailwind 4 не видит собираемые в рантайме.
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
  '/users': [ShieldCheckIcon, 'teal'],

  '/statistics': [BarChartIcon, 'amber'],
  '/leaderboards': [TrophyIcon, 'amber'],
  '/leaderboards/bonuses': [CoinIcon, 'amber'],
  '/matches': [SwordsIcon, 'amber'],
  '/combat-log': [CrosshairIcon, 'amber'],
  '/moderation/teamkills': [SkullIcon, 'amber'],
  '/votes': [VoteIcon, 'amber'],
  '/balancer': [SwapIcon, 'amber'],
  '/reports': [FlagIcon, 'amber'],
  '/appeals': [ScaleIcon, 'amber'],
  '/issues': [TicketIcon, 'amber'],

  '/clans': [ShieldIcon, 'pink'],
  '/events': [CalendarIcon, 'pink'],
  '/chat': [ChatIcon, 'pink'],
  '/notes': [NoteIcon, 'pink'],

  '/audit': [ClipboardIcon, 'purple'],
  '/logs': [TerminalIcon, 'purple'],

  '/settings/account': [UserIcon, 'emerald'],
  '/settings/groups': [UsersIcon, 'emerald'],
  '/settings/tokens': [KeyIcon, 'emerald'],
  '/settings/backup': [DatabaseIcon, 'emerald'],
  '/settings/mark-types': [TagIcon, 'emerald'],
  '/settings/chat-flags': [FilterIcon, 'emerald'],
  '/settings/alt-detection': [RadarIcon, 'emerald'],
  '/settings/whitelist': [ListCheckIcon, 'emerald'],
  '/settings/clan-guard': [LockIcon, 'emerald'],
  '/settings/ban-sources': [LinkIcon, 'emerald'],
  '/settings/seasons': [LayersIcon, 'emerald'],
  '/settings/economy': [CoinIcon, 'emerald'],
  '/settings/message-templates': [TemplateIcon, 'emerald'],
  '/settings/seed-notifications': [BellIcon, 'emerald'],
  '/settings/alerts': [WarningIcon, 'emerald'],
  '/settings/automation': [BoltIcon, 'emerald'],
  '/settings/integrations/discord': [DiscordIcon, 'emerald'],
  '/settings/integrations/geoip': [GlobeIcon, 'emerald'],
  '/settings/integrations/media': [CameraIcon, 'emerald'],
};

/** Разделы верхней панели — по русскому `label` группы из `NAV_GROUPS`. */
const BY_GROUP: Record<string, Entry> = {
  Серверы: [ServerIcon, 'indigo'],
  Игроки: [UsersIcon, 'teal'],
  Инструменты: [WrenchIcon, 'amber'],
  Сообщество: [HeartIcon, 'pink'],
  Аудит: [ClipboardIcon, 'purple'],
  Настройки: [CogIcon, 'emerald'],
};

function render(entry: Entry | undefined, className: string) {
  if (!entry) return null;
  const [Glyph, tone] = entry;
  return <Glyph className={`${className} ${TONE_CLASS[tone]}`} />;
}

/** Значок страницы по её адресу; `null` для адреса без значка. */
export function navPageIcon(href: string | undefined, className = 'size-4') {
  return href ? render(BY_HREF[href], className) : null;
}

/** Значок раздела верхней панели по `label` группы; `null` для безымянной группы. */
export function navGroupIcon(groupLabel: string | undefined, className = 'size-[18px]') {
  return groupLabel ? render(BY_GROUP[groupLabel], className) : null;
}
