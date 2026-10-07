import type { ReactNode, SVGProps } from 'react';

/**
 * Единый набор значков панели.
 *
 * До него интерфейс рисовал стрелки, крестики и шевроны текстовыми символами
 * — «▾» кеглем 8px, «✕», «↻», «→», «⌕». Такие глифы берутся из системного
 * шрифта, поэтому их вес, размер и вертикальное положение меняются от машины
 * к машине и никогда не совпадают с соседним текстом. Значок здесь — вектор
 * фиксированной оптической ширины: сетка 16×16, обводка 1.5 и `currentColor`,
 * то есть цвет наследуется от текста, а не задаётся отдельно (§5, §15).
 *
 * Все значки декоративны: рядом с каждым обязана быть подпись или
 * `aria-label` у кнопки, поэтому `aria-hidden` проставлен здесь и его не надо
 * помнить на месте применения.
 */
export type IconProps = Omit<SVGProps<SVGSVGElement>, 'children' | 'viewBox' | 'aria-hidden'>;

function Icon({
  className = 'size-[18px]',
  children,
  ...rest
}: IconProps & { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="butt"
      strokeLinejoin="miter"
      className={`shrink-0 ${className}`}
      {...rest}
    >
      {children}
    </svg>
  );
}

export function ChevronDownIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 6.25 8 10.25 12 6.25" />
    </Icon>
  );
}

export function ChevronUpIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 9.75 8 5.75 12 9.75" />
    </Icon>
  );
}

export function ChevronLeftIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9.75 4 5.75 8 9.75 12" />
    </Icon>
  );
}

export function ChevronRightIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6.25 4 10.25 8 6.25 12" />
    </Icon>
  );
}

export function CloseIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 4 12 12M12 4 4 12" />
    </Icon>
  );
}

export function SearchIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="7" cy="7" r="4" />
      <path d="M10 10 13.5 13.5" />
    </Icon>
  );
}

export function RefreshIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M13.5 8a5.5 5.5 0 1 1-1.9-4.16" />
      <path d="M13.5 2v3h-3" />
    </Icon>
  );
}

export function PlusIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 3.5v9M3.5 8h9" />
    </Icon>
  );
}

/** Направление сортировки не задано: обе стрелки приглушены. */
export function SortIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4.5 6.5 8 3 11.5 6.5M4.5 9.5 8 13 11.5 9.5" />
    </Icon>
  );
}

export function SortAscIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 12.5v-9M4.5 7 8 3.5 11.5 7" />
    </Icon>
  );
}

export function SortDescIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 3.5v9M4.5 9 8 12.5 11.5 9" />
    </Icon>
  );
}

export function WarningIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 2.5 14.5 13.5h-13Z" />
      <path d="M8 6.5v3.25" />
      <path d="M8 11.75h.01" />
    </Icon>
  );
}

export function LockIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="7" width="10" height="6.5" rx="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </Icon>
  );
}

export function CopyIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="5.5" y="5.5" width="7" height="7" rx="1.5" />
      <path d="M10.5 3.5h-7v7" />
    </Icon>
  );
}

export function TrashIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3.5 4.5h9" />
      <path d="M6 4.5V3h4v1.5" />
      <path d="m5.25 4.5.7 8h4.1l.7-8" />
    </Icon>
  );
}

/*
 * Значки разделов и ролей. Каждый рисует предмет, а не абстракцию: сервер
 * похож на стойку, жалобы — на флажок, VIP — на звезду. По значку страницу
 * находят раньше, чем успевают прочитать подпись.
 */

export function DashboardIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2" y="2" width="5" height="6" />
      <rect x="9" y="2" width="5" height="3" />
      <rect x="9" y="7" width="5" height="7" />
      <rect x="2" y="10" width="5" height="4" />
    </Icon>
  );
}

export function ServerIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2" y="2.5" width="12" height="4" />
      <rect x="2" y="9.5" width="12" height="4" />
      <circle cx="4.75" cy="4.5" r=".75" fill="currentColor" stroke="none" />
      <circle cx="4.75" cy="11.5" r=".75" fill="currentColor" stroke="none" />
    </Icon>
  );
}

export function ServerPlusIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2" y="2.5" width="12" height="4" />
      <circle cx="4.75" cy="4.5" r=".75" fill="currentColor" stroke="none" />
      <path d="M8 8.5v5M5.5 11h5" />
    </Icon>
  );
}

export function ArchiveIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2" y="3" width="12" height="3" />
      <path d="M3 6v7.5h10V6" />
      <path d="M6.5 9h3" />
    </Icon>
  );
}

export function UsersIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="6" cy="5.5" r="2.25" />
      <path d="M2 13.5c0-2.4 1.7-3.8 4-3.8s4 1.4 4 3.8" />
      <circle cx="11.5" cy="6" r="1.6" />
      <path d="M11.2 9.8c1.6.1 2.8 1.2 2.8 3.4" />
    </Icon>
  );
}

export function UserIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="5.5" r="2.5" />
      <path d="M3 13.5c0-2.8 2.2-4.5 5-4.5s5 1.7 5 4.5" />
    </Icon>
  );
}

export function EyeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" />
      <circle cx="8" cy="8" r="2" />
    </Icon>
  );
}

export function BanIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M4.1 11.9 11.9 4.1" />
    </Icon>
  );
}

export function GlobeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M2.5 8h11" />
      <path d="M8 2.5c-2.2 2.2-2.2 8.8 0 11M8 2.5c2.2 2.2 2.2 8.8 0 11" />
    </Icon>
  );
}

export function CrownIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 5 5.25 8 8 3.5 10.75 8 13.5 5 12.5 12.5h-9Z" />
    </Icon>
  );
}

export function ShieldIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 2 13 4v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4Z" />
    </Icon>
  );
}

export function ShieldCheckIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 2 13 4v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4Z" />
      <path d="M5.8 8 7.4 9.6 10.4 6.4" />
    </Icon>
  );
}

export function StarIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 2 9.8 6l4.2.5-3.1 2.9.9 4.1L8 11.4 4.2 13.5l.9-4.1L2 6.5 6.2 6Z" />
    </Icon>
  );
}

export function BookIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 2.5h8a2 2 0 0 1 2 2v9H5a2 2 0 0 1-2-2Z" />
      <path d="M3 11.5a2 2 0 0 1 2-2h8" />
    </Icon>
  );
}

export function BarChartIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 13.5V8M7 13.5V3.5M11 13.5V6.5M2 13.5h12" />
    </Icon>
  );
}

export function TrophyIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5 2.5h6v3.5a3 3 0 0 1-6 0Z" />
      <path d="M5 4H2.5c0 2 1 3 2.5 3M11 4h2.5c0 2-1 3-2.5 3" />
      <path d="M8 9v2.5M5.5 13.5h5" />
    </Icon>
  );
}

export function CoinIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M6.2 6.6h2.4a1.2 1.2 0 0 1 0 2.4H7.4a1.2 1.2 0 0 0 0 2.4h2.4M8 4.8v1.8M8 11.4v1.2" />
    </Icon>
  );
}

export function SwordsIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 3 11 11M13 3 5 11" />
      <path d="M2.5 12.5 4.5 10.5M13.5 12.5 11.5 10.5" />
    </Icon>
  );
}

export function CrosshairIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="4.5" />
      <path d="M8 1.5v3.5M8 11v3.5M1.5 8H5M11 8h3.5" />
    </Icon>
  );
}

export function SkullIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3.5 8a4.5 4.5 0 1 1 9 0v2H11v2.5H5V10H3.5Z" />
      <circle cx="6.25" cy="8" r=".9" fill="currentColor" stroke="none" />
      <circle cx="9.75" cy="8" r=".9" fill="currentColor" stroke="none" />
    </Icon>
  );
}

export function VoteIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2.5" y="2.5" width="11" height="11" />
      <path d="M5.5 8.2 7.2 9.9 10.5 6.2" />
    </Icon>
  );
}

export function SwapIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 5.5h11M10.5 2.5l3 3-3 3" />
      <path d="M13.5 10.5h-11M5.5 7.5l-3 3 3 3" />
    </Icon>
  );
}

export function FlagIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3.5 14V2.5" />
      <path d="M3.5 3h8l-1.5 3 1.5 3h-8" />
    </Icon>
  );
}

export function ScaleIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 2.5v11M4.5 13.5h7M3 5h10" />
      <path d="M3 5 1.5 9.5h3ZM13 5l-1.5 4.5h3Z" />
    </Icon>
  );
}

export function TicketIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2 5a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1.6a1.4 1.4 0 0 0 0 2.8V11a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V9.4a1.4 1.4 0 0 0 0-2.8Z" />
      <path d="M9.5 4v8" />
    </Icon>
  );
}

export function CalendarIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2.5" y="3.5" width="11" height="10" />
      <path d="M2.5 7h11M5.5 2v3M10.5 2v3" />
    </Icon>
  );
}

export function ChatIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 3.5h11v7h-6L4.5 13v-2.5h-2Z" />
    </Icon>
  );
}

export function NoteIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3.5 2.5h7l2 2v9h-9Z" />
      <path d="M5.5 7h5M5.5 10h3" />
    </Icon>
  );
}

export function ClipboardIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3.5" y="3" width="9" height="10.5" />
      <path d="M6 2.5h4v2H6zM5.5 7.5h5M5.5 10h5" />
    </Icon>
  );
}

export function TerminalIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2" y="3" width="12" height="10" />
      <path d="M4.5 6.5 6.5 8.5 4.5 10.5M8 10.5h3.5" />
    </Icon>
  );
}

export function KeyIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="5.5" cy="10.5" r="2.5" />
      <path d="M7.3 8.7 13 3M11 5l1.5 1.5M9.5 6.5l1.3 1.3" />
    </Icon>
  );
}

export function DatabaseIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <ellipse cx="8" cy="4" rx="5" ry="1.8" />
      <path d="M3 4v8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8V4M3 8c0 1 2.2 1.8 5 1.8S13 9 13 8" />
    </Icon>
  );
}

export function TagIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 2.5h5l6 6-5 5-6-6Z" />
      <circle cx="5.2" cy="5.2" r=".8" fill="currentColor" stroke="none" />
    </Icon>
  );
}

export function FilterIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 3h11L9.5 8.5V13l-3-1.5V8.5Z" />
    </Icon>
  );
}

export function RadarIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="5.5" />
      <circle cx="8" cy="8" r="2.25" />
      <path d="M8 8 12 4" />
    </Icon>
  );
}

export function ListCheckIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m2.8 4.5 1 1 1.9-2M2.8 10l1 1 1.9-2M8 4.5h5.5M8 10h5.5" />
    </Icon>
  );
}

export function LinkIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6.5 9.5a2.5 2.5 0 0 0 3.5 0l2.5-2.5a2.5 2.5 0 0 0-3.5-3.5L8 4.5" />
      <path d="M9.5 6.5a2.5 2.5 0 0 0-3.5 0L3.5 9a2.5 2.5 0 0 0 3.5 3.5L8 11.5" />
    </Icon>
  );
}

export function LayersIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 2.5 14 6 8 9.5 2 6Z" />
      <path d="M2 9l6 3.5L14 9" />
    </Icon>
  );
}

export function TemplateIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2.5" y="2.5" width="11" height="11" />
      <path d="M2.5 6h11M6.5 6v7.5" />
    </Icon>
  );
}

export function BellIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 11V7.5a4 4 0 0 1 8 0V11l1 1.5H3Z" />
      <path d="M6.5 14h3" />
    </Icon>
  );
}

export function BoltIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8Z" />
    </Icon>
  );
}

export function DiscordIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 4.5h8v5h-5L3.5 11V9.5h-1Z" />
      <path d="M10.5 6.5h3v5h-1V13L11 11.5H8" />
    </Icon>
  );
}

export function CameraIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2" y="4.5" width="12" height="8.5" />
      <path d="M5.5 4.5 6.5 3h3l1 1.5" />
      <circle cx="8" cy="8.8" r="2.2" />
    </Icon>
  );
}

export function CogIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="2" />
      <circle cx="8" cy="8" r="4.5" />
      <path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4" />
    </Icon>
  );
}

export function WrenchIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M10.5 2.5a3.5 3.5 0 0 0-3.2 4.8L2.5 12.1l1.4 1.4 4.8-4.8a3.5 3.5 0 0 0 4.8-3.2l-2 2-2.1-.4-.4-2.1Z" />
    </Icon>
  );
}

export function LogoutIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6.5 2.5h-3v11h3" />
      <path d="M9 5.5 11.5 8 9 10.5M11.5 8h-5" />
    </Icon>
  );
}

export function PaperclipIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M11.5 4.5 6.2 9.8a1.8 1.8 0 0 1-2.5-2.5l4.6-4.6a3 3 0 0 1 4.2 4.2L8 11.4" />
    </Icon>
  );
}

export function MegaphoneIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 6v4l2 .5V5.5Z" />
      <path d="M4.5 5.5 12.5 3v10l-8-2.5" />
      <path d="M6.5 11l.8 2.5" />
    </Icon>
  );
}

export function MailIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2.5" y="3.5" width="11" height="9" rx="1" />
      <path d="M3 4.5 8 8.5l5-4" />
    </Icon>
  );
}

export function GaugeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 11.5a5.5 5.5 0 1 1 11 0" />
      <path d="M8 11.5 11 7" />
    </Icon>
  );
}

export function BoxesIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 8.5h4.5V13H2.5Z" />
      <path d="M9 8.5h4.5V13H9Z" />
      <path d="M5.75 3h4.5v4.5h-4.5Z" />
    </Icon>
  );
}

export function ChatWarningIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 3.5h11v7h-6L4.5 13v-2.5h-2Z" />
      <path d="M8 5.5v2.5" />
      <circle cx="8" cy="9.4" r=".6" fill="currentColor" stroke="none" />
    </Icon>
  );
}

export function HeartIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 13.5S2.5 10 2.5 6a2.8 2.8 0 0 1 5.5-.8A2.8 2.8 0 0 1 13.5 6c0 4-5.5 7.5-5.5 7.5Z" />
    </Icon>
  );
}

export function PaletteIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 1.5a6.5 6.5 0 0 0 0 13h1a1.75 1.75 0 0 0 0-3.5h-.75a1.25 1.25 0 0 1 0-2.5h4.5A2.75 2.75 0 0 0 14.5 7 6.5 6.5 0 0 0 8 1.5Z" />
      <circle cx="5" cy="5" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="8" cy="4" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="11" cy="5" r="0.9" fill="currentColor" stroke="none" />
    </Icon>
  );
}
