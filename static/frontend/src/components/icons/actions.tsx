/**
 * The single source of truth for which icon represents which action or place.
 * The same action must always use the same icon, everywhere in the app
 * (buttons, menu items, row actions, toasts, empty states).
 *
 * Icons are Animate UI (Lucide-based) and animate when they, or an enclosing
 * <AnimateIcon animateOnHover asChild>, are hovered. For dense static spots
 * pass no animation props; they render like plain Lucide icons.
 *
 *   import { ActionIcon } from "@/components/icons/actions";
 *   <ActionIcon.download size={16} />
 */
import { ArrowRight } from "@/components/animate-ui/icons/arrow-right";
import { BookOpen } from "@/components/animate-ui/icons/book-open";
import { Bot } from "@/components/animate-ui/icons/bot";
import { ChartColumn } from "@/components/animate-ui/icons/chart-column";
import { Check } from "@/components/animate-ui/icons/check";
import { CircleAlert } from "@/components/animate-ui/icons/circle-alert";
import { CloudUpload } from "@/components/animate-ui/icons/cloud-upload";
import { Copy } from "@/components/animate-ui/icons/copy";
import { Download } from "@/components/animate-ui/icons/download";
import { Ellipsis } from "@/components/animate-ui/icons/ellipsis";
import { ExternalLink } from "@/components/animate-ui/icons/external-link";
import { Eye } from "@/components/animate-ui/icons/eye";
import { FilePlus } from "@/components/animate-ui/icons/file-plus";
import { Folder } from "@/components/animate-ui/icons/folder";
import { FolderOpen } from "@/components/animate-ui/icons/folder-open";
import { Info } from "@/components/animate-ui/icons/info";
import { KeyRound } from "@/components/animate-ui/icons/key-round";
import { LayoutDashboard } from "@/components/animate-ui/icons/layout-dashboard";
import { Link } from "@/components/animate-ui/icons/link";
import { List } from "@/components/animate-ui/icons/list";
import { Lock } from "@/components/animate-ui/icons/lock";
import { LogOut } from "@/components/animate-ui/icons/log-out";
import { MoveRight } from "@/components/animate-ui/icons/move-right";
import { Pencil } from "@/components/animate-ui/icons/pencil";
import { PlugZap } from "@/components/animate-ui/icons/plug-zap";
import { Plus } from "@/components/animate-ui/icons/plus";
import { Power } from "@/components/animate-ui/icons/power";
import { RefreshCw } from "@/components/animate-ui/icons/refresh-cw";
import { RotateCcwKey } from "@/components/animate-ui/icons/rotate-ccw-key";
import { Scroll } from "@/components/animate-ui/icons/scroll";
import { Search } from "@/components/animate-ui/icons/search";
import { Send } from "@/components/animate-ui/icons/send";
import { Settings } from "@/components/animate-ui/icons/settings";
import { Share2 } from "@/components/animate-ui/icons/share-2";
import { SlidersHorizontal } from "@/components/animate-ui/icons/sliders-horizontal";
import { Star } from "@/components/animate-ui/icons/star";
import { Terminal } from "@/components/animate-ui/icons/terminal";
import { Trash2 } from "@/components/animate-ui/icons/trash-2";
import { X } from "@/components/animate-ui/icons/x";

/** Verbs: things the user does. */
export const ActionIcon = {
  upload: CloudUpload,
  download: Download,
  share: Share2,
  copyLink: Link,
  copy: Copy,
  open: ArrowRight,
  openExternal: ExternalLink,
  preview: Eye,
  edit: Pencil,
  rename: Pencil,
  move: MoveRight,
  delete: Trash2,
  star: Star,
  newFolder: Folder,
  newFile: FilePlus,
  create: Plus,
  refresh: RefreshCw,
  search: Search,
  filter: SlidersHorizontal,
  more: Ellipsis,
  close: X,
  confirm: Check,
  details: Info,
  protect: Lock,
  rotateKey: RotateCcwKey,
  sendTest: Send,
  toggleEnabled: Power,
  signOut: LogOut,
} as const;

/** Nouns: places in the app (sidebar / page titles). */
export const PlaceIcon = {
  files: FolderOpen,
  shares: Share2,
  apiKeys: KeyRound,
  apiDocs: BookOpen,
  webhooks: PlugZap,
  mcp: Bot,
  logs: Scroll,
  usage: ChartColumn,
  dashboard: LayoutDashboard,
  settings: Settings,
  terminal: Terminal,
  list: List,
} as const;

/** Status glyphs. */
export const StatusIcon = {
  error: CircleAlert,
  info: Info,
  success: Check,
} as const;

export type ActionName = keyof typeof ActionIcon;
export type PlaceName = keyof typeof PlaceIcon;
