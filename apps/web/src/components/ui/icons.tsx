import type { LucideIcon, LucideProps } from 'lucide-react';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Ban,
  BarChart3,
  Bell,
  BookOpen,
  Boxes,
  Calendar,
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  ChevronUp,
  ClipboardList,
  Coins,
  Copy,
  Crosshair,
  Crown,
  Database,
  Eye,
  Filter,
  Flag,
  Gauge,
  Globe,
  Heart,
  Hourglass,
  Key,
  Layers,
  LayoutDashboard,
  LayoutTemplate,
  Link,
  ListChecks,
  Lock,
  LogOut,
  Mail,
  Megaphone,
  Menu,
  MessageCircleWarning,
  MessageSquare,
  MessagesSquare,
  Moon,
  PanelLeft,
  Paperclip,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Server,
  ServerPlus,
  Settings,
  Shield,
  ShieldCheck,
  Skull,
  Star,
  StickyNote,
  Sun,
  Swords,
  Tag,
  Terminal,
  Trash2,
  TriangleAlert,
  Trophy,
  User,
  UserPlus,
  Users,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import type { ComponentType } from 'react';

/**
 * Единый набор значков панели на базе Lucide: скруглённые штрихи, сетка 24×24,
 * `currentColor`. Значки декоративны — рядом подпись или `aria-label` у кнопки.
 */
export type IconProps = Omit<LucideProps, 'aria-hidden'>;

function createIcon(Source: LucideIcon): ComponentType<IconProps> {
  function PanelIcon({ className = 'size-[18px]', strokeWidth = 1.75, ...rest }: IconProps) {
    return (
      <Source
        aria-hidden
        focusable={false}
        strokeWidth={strokeWidth}
        className={`shrink-0 ${className}`}
        {...rest}
      />
    );
  }
  PanelIcon.displayName = Source.displayName ? `${Source.displayName}Icon` : 'PanelIcon';
  return PanelIcon;
}

export const ChevronDownIcon = createIcon(ChevronDown);
export const ChevronUpIcon = createIcon(ChevronUp);
export const ChevronLeftIcon = createIcon(ChevronLeft);
export const ChevronRightIcon = createIcon(ChevronRight);
export const CloseIcon = createIcon(X);
export const SearchIcon = createIcon(Search);
export const RefreshIcon = createIcon(RefreshCw);
export const PlusIcon = createIcon(Plus);
export const CheckIcon = createIcon(Check);
/** Переключатель-селект (сервер в сайдбаре): раскрывается и вверх, и вниз. */
export const ChevronsUpDownIcon = createIcon(ChevronsUpDown);

/** Направление сортировки не задано: обе стрелки приглушены. */
export const SortIcon = createIcon(ArrowUpDown);
export const SortAscIcon = createIcon(ArrowUp);
export const SortDescIcon = createIcon(ArrowDown);

export const WarningIcon = createIcon(TriangleAlert);
export const LockIcon = createIcon(Lock);
export const HourglassIcon = createIcon(Hourglass);
export const UserPlusIcon = createIcon(UserPlus);
export const CopyIcon = createIcon(Copy);
export const TrashIcon = createIcon(Trash2);

export const DashboardIcon = createIcon(LayoutDashboard);
export const ServerIcon = createIcon(Server);
export const ServerPlusIcon = createIcon(ServerPlus);
export const ArchiveIcon = createIcon(Archive);
export const UsersIcon = createIcon(Users);
export const UserIcon = createIcon(User);
export const EyeIcon = createIcon(Eye);
export const BanIcon = createIcon(Ban);
export const GlobeIcon = createIcon(Globe);
export const CrownIcon = createIcon(Crown);
export const ShieldIcon = createIcon(Shield);
export const ShieldCheckIcon = createIcon(ShieldCheck);
export const StarIcon = createIcon(Star);
export const BookIcon = createIcon(BookOpen);
export const BarChartIcon = createIcon(BarChart3);
export const TrophyIcon = createIcon(Trophy);
export const CoinIcon = createIcon(Coins);
export const SwordsIcon = createIcon(Swords);
export const CrosshairIcon = createIcon(Crosshair);
export const SkullIcon = createIcon(Skull);
export const FlagIcon = createIcon(Flag);
export const CalendarIcon = createIcon(Calendar);
export const ChatIcon = createIcon(MessageSquare);
export const NoteIcon = createIcon(StickyNote);
export const ClipboardIcon = createIcon(ClipboardList);
export const TerminalIcon = createIcon(Terminal);
export const KeyIcon = createIcon(Key);
export const DatabaseIcon = createIcon(Database);
export const TagIcon = createIcon(Tag);
export const FilterIcon = createIcon(Filter);
export const RadarIcon = createIcon(Radar);
export const ListCheckIcon = createIcon(ListChecks);
export const LinkIcon = createIcon(Link);
export const LayersIcon = createIcon(Layers);
export const TemplateIcon = createIcon(LayoutTemplate);
export const BellIcon = createIcon(Bell);
export const BoltIcon = createIcon(Zap);
/** Интеграция Discord — отдельного брендового значка в Lucide нет. */
export const DiscordIcon = createIcon(MessagesSquare);
export const CameraIcon = createIcon(Camera);
export const CogIcon = createIcon(Settings);
export const WrenchIcon = createIcon(Wrench);
export const LogoutIcon = createIcon(LogOut);
export const PaperclipIcon = createIcon(Paperclip);
export const MegaphoneIcon = createIcon(Megaphone);
export const MailIcon = createIcon(Mail);
export const GaugeIcon = createIcon(Gauge);
export const BoxesIcon = createIcon(Boxes);
export const ChatWarningIcon = createIcon(MessageCircleWarning);
export const HeartIcon = createIcon(Heart);

export const MoonIcon = createIcon(Moon);
export const SunIcon = createIcon(Sun);
export const PanelLeftIcon = createIcon(PanelLeft);
export const MenuIcon = createIcon(Menu);
