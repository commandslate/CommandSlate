// lucide-react as the renderer imports it: every icon lucide-react has, with
// those that stand for one of the design system's glyphs drawn
// in the pack Settings > Icons picks. The build points every
// `import … from "lucide-react"` here (`iconPacks` in bundles.mjs); this
// file alone reaches the real package.
//
// Each row is the glyph's Material icon and its Phosphor art, as codepoints,
// for the Lucide art the renderer imports. Lucide's own pack draws
// lucide-react's art. A glyph Phosphor has no art for draws its Material
// icon; an icon that stands for no glyph stays Lucide in every pack.
import {
  AArrowDown as LucideAArrowDown,
  AArrowUp as LucideAArrowUp,
  Archive as LucideArchive,
  ArchiveRestore as LucideArchiveRestore,
  ArrowDown as LucideArrowDown,
  ArrowDownToLine as LucideArrowDownToLine,
  ArrowLeft as LucideArrowLeft,
  ArrowRight as LucideArrowRight,
  ArrowUp as LucideArrowUp,
  ArrowUpToLine as LucideArrowUpToLine,
  AtSign as LucideAtSign,
  AudioLines as LucideAudioLines,
  BadgeCheck as LucideBadgeCheck,
  Ban as LucideBan,
  Bell as LucideBell,
  Bolt as LucideBolt,
  Bot as LucideBot,
  Box as LucideBox,
  Braces as LucideBraces,
  Brain as LucideBrain,
  Bug as LucideBug,
  Check as LucideCheck,
  ChevronDown as LucideChevronDown,
  ChevronLeft as LucideChevronLeft,
  ChevronRight as LucideChevronRight,
  ChevronUp as LucideChevronUp,
  ChevronsDownUp as LucideChevronsDownUp,
  ChevronsUpDown as LucideChevronsUpDown,
  Circle as LucideCircle,
  CircleAlert as LucideCircleAlert,
  CircleCheck as LucideCircleCheck,
  CircleDot as LucideCircleDot,
  CircleMinus as LucideCircleMinus,
  CirclePause as LucideCirclePause,
  CircleUser as LucideCircleUser,
  CircleX as LucideCircleX,
  Clock as LucideClock,
  Code as LucideCode,
  Coffee as LucideCoffee,
  Columns2 as LucideColumns2,
  Copy as LucideCopy,
  CopyPlus as LucideCopyPlus,
  CornerDownRight as LucideCornerDownRight,
  Cpu as LucideCpu,
  Database as LucideDatabase,
  Dices as LucideDices,
  Download as LucideDownload,
  Ellipsis as LucideEllipsis,
  EllipsisVertical as LucideEllipsisVertical,
  Expand as LucideExpand,
  ExternalLink as LucideExternalLink,
  Eye as LucideEye,
  File as LucideFile,
  FileText as LucideFileText,
  Folder as LucideFolder,
  FolderInput as LucideFolderInput,
  FolderOpen as LucideFolderOpen,
  FolderPlus as LucideFolderPlus,
  FolderX as LucideFolderX,
  Gem as LucideGem,
  GitFork as LucideGitFork,
  GitMerge as LucideGitMerge,
  Globe as LucideGlobe,
  Hand as LucideHand,
  Hash as LucideHash,
  History as LucideHistory,
  Home as LucideHome,
  Image as LucideImage,
  Info as LucideInfo,
  KeyRound as LucideKeyRound,
  Keyboard as LucideKeyboard,
  Layers as LucideLayers,
  LayoutDashboard as LucideLayoutDashboard,
  LayoutGrid as LucideLayoutGrid,
  Link as LucideLink,
  List as LucideList,
  ListChecks as LucideListChecks,
  Loader2 as LucideLoader2,
  LoaderCircle as LucideLoaderCircle,
  Lock as LucideLock,
  LockOpen as LucideLockOpen,
  LogIn as LucideLogIn,
  Maximize2 as LucideMaximize2,
  MessageSquare as LucideMessageSquare,
  MessageSquarePlus as LucideMessageSquarePlus,
  MessagesSquare as LucideMessagesSquare,
  Mic as LucideMic,
  MicOff as LucideMicOff,
  Minimize2 as LucideMinimize2,
  Minus as LucideMinus,
  Moon as LucideMoon,
  Network as LucideNetwork,
  Package as LucidePackage,
  Palette as LucidePalette,
  PanelRight as LucidePanelRight,
  Paperclip as LucidePaperclip,
  Pause as LucidePause,
  Pencil as LucidePencil,
  Pilcrow as LucidePilcrow,
  Pin as LucidePin,
  Play as LucidePlay,
  Plus as LucidePlus,
  Presentation as LucidePresentation,
  RefreshCw as LucideRefreshCw,
  Rocket as LucideRocket,
  RotateCcw as LucideRotateCcw,
  Rows2 as LucideRows2,
  Scale as LucideScale,
  Scissors as LucideScissors,
  Search as LucideSearch,
  Send as LucideSend,
  Server as LucideServer,
  Settings as LucideSettings,
  Shield as LucideShield,
  ShieldCheck as LucideShieldCheck,
  ShieldOff as LucideShieldOff,
  SlidersHorizontal as LucideSlidersHorizontal,
  Smartphone as LucideSmartphone,
  Sparkles as LucideSparkles,
  Split as LucideSplit,
  Square as LucideSquare,
  SquareCheck as LucideSquareCheck,
  SquareDashed as LucideSquareDashed,
  SquarePen as LucideSquarePen,
  SquareTerminal as LucideSquareTerminal,
  Star as LucideStar,
  StickyNote as LucideStickyNote,
  Table as LucideTable,
  Terminal as LucideTerminal,
  Ticket as LucideTicket,
  Trash2 as LucideTrash2,
  TriangleAlert as LucideTriangleAlert,
  Type as LucideType,
  Users as LucideUsers,
  Volume2 as LucideVolume2,
  Workflow as LucideWorkflow,
  WrapText as LucideWrapText,
  Wrench as LucideWrench,
  X as LucideX,
  Zap as LucideZap,
} from "lucide-react";
import type { LucideIcon, LucideProps } from "lucide-react";
import { createElement, forwardRef } from "react";
import type { HTMLAttributes } from "react";

import { useIconPack } from "./iconPack.ts";
import "./packs.css";

export type { LucideIcon, LucideProps };
// Explicit named re-exports of unpacked icons used by the renderer so esbuild
// tree-shakes the remaining ~1,250 Lucide icons out of the main bundle.
// Plugins load arbitrary icons lazily through `lucideAll.ts`.
export {
  AlarmClock,
  AlarmClockOff,
  AlertTriangle,
  AppWindow,
  ArrowRightLeft,
  ArrowUpFromDot,
  ArrowUpRight,
  BellOff,
  Bold,
  BookMarked,
  Brush,
  BrushCleaning,
  Calendar,
  CalendarClock,
  CalendarDays,
  Camera,
  ChartNoAxesColumn,
  CircleArrowUp,
  CircleCheckBig,
  CircleDashed,
  CircleHelp,
  CirclePlay,
  CircleSlash,
  CircleStop,
  Code2,
  Columns3,
  Container,
  Cookie,
  CornerDownLeft,
  CornerUpLeft,
  CreditCard,
  Eraser,
  EyeOff,
  FastForward,
  FileCode,
  FileDiff,
  FileImage,
  FilePen,
  FileSearch,
  FlaskConical,
  Focus,
  FolderCog,
  FolderGit2,
  FolderTree,
  Gauge,
  GitBranch,
  GitBranchPlus,
  GitCompare,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  GripVertical,
  Hammer,
  Heading,
  Heart,
  HeartOff,
  House,
  ImageOff,
  ImagePlus,
  ImageUp,
  ImageUpscale,
  Import,
  Inbox,
  Italic,
  Laptop,
  LayoutList,
  Link2Off,
  ListRestart,
  LockKeyhole,
  Mail,
  MapPin,
  Menu,
  MessageCircleQuestion,
  MessageSquareQuote,
  Monitor,
  MonitorCheck,
  MonitorDown,
  MonitorOff,
  MonitorSmartphone,
  MoreHorizontal,
  MoveHorizontal,
  MoveRight,
  NotebookText,
  PanelBottom,
  PanelLeft,
  Phone,
  PhoneOff,
  PinOff,
  Plug,
  Printer,
  Puzzle,
  Quote,
  RefreshCcw,
  Repeat,
  Rewind,
  RotateCw,
  Rows3,
  Save,
  ScrollText,
  SendHorizontal,
  Settings2,
  Share2,
  ShieldAlert,
  ShieldQuestion,
  ShoppingCart,
  Shrink,
  SkipBack,
  SkipForward,
  SquareDashedMousePointer,
  SquareSlash,
  StarHalf,
  StarOff,
  Sun,
  Tag,
  Target,
  Timer,
  Undo2,
  Unlink,
  Unplug,
  Upload,
  User,
  UserCheck,
  UserCog,
  UserPlus,
  UserRound,
  UserSearch,
  Volume,
  Volume1,
  VolumeOff,
  VolumeX,
  WandSparkles,
  Webhook,
  Wifi,
} from "lucide-react";

/** Where a font's baseline sits in a 24-unit square at 24 units, as `Icon` lays out its text at height 1: Material's body is its whole em, Phosphor's is 960 of 1024 above the baseline. */
const BASELINE = { material: 24, phosphor: 22.5 };
const FAMILY = { material: "CsMaterialIcons", phosphor: "CsPhosphor" };

/** Each packed icon by the Lucide art it stands in for, so lucideAll.ts finds it from the real package's export. */
export const packedOf = new Map<LucideIcon, LucideIcon>();

function packed(art: LucideIcon, material: number | null, phosphor: number | null): LucideIcon {
  const Packed = forwardRef<SVGSVGElement, LucideProps>(function Packed(props, ref) {
    const pack = useIconPack();
    const font = pack === "phosphor" && phosphor !== null ? "phosphor" : "material";
    const code = pack === "lucide" ? null : font === "phosphor" ? phosphor : material;
    // A call site that fills the art itself (a favourite's star) keeps Lucide's, since a font glyph has no fill to toggle.
    if (code === null || props.fill !== undefined) return createElement(art, { ...props, ref });
    const { size = 24, color = "currentColor", strokeWidth: _w, absoluteStrokeWidth: _a, className, children, ...rest } = props;
    const labelled = Object.keys(rest).some((k) => k === "aria-label" || k === "title");
    return (
      <svg
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        className={className ? `lucide ${className}` : "lucide"}
        aria-hidden={labelled ? undefined : true}
        {...rest}
      >
        <text x={12} y={BASELINE[font]} fontSize={24} textAnchor="middle" fill={color} style={{ fontFamily: FAMILY[font], stroke: "none" }}>
          {String.fromCodePoint(code)}
        </text>
        {children}
      </svg>
    );
  });
  Packed.displayName = art.displayName;
  packedOf.set(art, Packed as LucideIcon);
  return Packed as LucideIcon;
}

/**
 * A ring that is only ever drawn turning, in an HTML box of its own size
 * that takes the call site's class and attributes. Chromium turns an HTML
 * box on the compositor, and never an `<svg>`: a turn set on the icon itself
 * restyles on the main thread every frame, for as long as it is on screen.
 */
function boxed(art: LucideIcon): LucideIcon {
  const Boxed = forwardRef<SVGSVGElement, LucideProps>(function Boxed(props, ref) {
    const { size = 24, color, strokeWidth, absoluteStrokeWidth, className, style, children, ...rest } = props;
    const labelled = Object.keys(rest).some((k) => k === "aria-label" || k === "title");
    return (
      <span
        className={className}
        role={labelled ? "img" : undefined}
        style={{ display: "inline-flex", flex: "none", width: size, height: size, ...style }}
        {...(rest as HTMLAttributes<HTMLSpanElement>)}
      >
        {createElement(art, { ref, size, color, strokeWidth, absoluteStrokeWidth }, children)}
      </span>
    );
  });
  Boxed.displayName = art.displayName;
  packedOf.set(art, Boxed as LucideIcon);
  return Boxed as LucideIcon;
}

export const Loader2 = boxed(LucideLoader2);
export const LoaderCircle = boxed(LucideLoaderCircle);

export const AArrowDown = packed(LucideAArrowDown, 0xf058a, null);
export const AArrowUp = packed(LucideAArrowUp, 0xf058b, null);
export const Archive = packed(LucideArchive, 0xf0602, 0xe958);
export const ArchiveRestore = packed(LucideArchiveRestore, 0xf247, 0xee52);
export const ArrowDown = packed(LucideArrowDown, 0xe097, 0xe03e);
export const ArrowDownToLine = packed(LucideArrowDownToLine, 0xe69b, 0xe05c);
export const ArrowLeft = packed(LucideArrowLeft, 0xe092, 0xe058);
export const ArrowRight = packed(LucideArrowRight, 0xe09b, 0xe06c);
export const ArrowUp = packed(LucideArrowUp, 0xe0a0, 0xe08e);
export const ArrowUpToLine = packed(LucideArrowUpToLine, 0xe69d, 0xe066);
export const AtSign = packed(LucideAtSign, 0xe081, 0xe0ac);
export const AudioLines = packed(LucideAudioLines, 0xe2e3, 0xe802);
export const BadgeCheck = packed(LucideBadgeCheck, 0xf47c, 0xe606);
export const Ban = packed(LucideBan, 0xe0e1, 0xe3de);
export const Bell = packed(LucideBell, 0xf237, 0xe0ce);
export const Bolt = packed(LucideBolt, 0xe0ee, null);
export const Bot = packed(LucideBot, 0xf3a8, 0xe762);
export const Box = packed(LucideBox, 0xf497, 0xe1da);
export const Braces = packed(LucideBraces, 0xf04e6, 0xe860);
export const Brain = packed(LucideBrain, 0xf2d2, 0xe74e);
export const Bug = packed(LucideBug, 0xef04, 0xe5f4);
export const Check = packed(LucideCheck, 0xe156, 0xe182);
export const ChevronDown = packed(LucideChevronDown, 0xe246, 0xe136);
export const ChevronLeft = packed(LucideChevronLeft, 0xe15e, 0xe138);
export const ChevronRight = packed(LucideChevronRight, 0xe15f, 0xe13a);
export const ChevronUp = packed(LucideChevronUp, 0xe245, 0xe13c);
export const ChevronsDownUp = packed(LucideChevronsDownUp, 0xe68d, 0xe532);
export const ChevronsUpDown = packed(LucideChevronsUpDown, 0xe68e, 0xe140);
export const Circle = packed(LucideCircle, 0xef53, 0xe18a);
export const CircleAlert = packed(LucideCircleAlert, 0xe238, 0xe4e2);
export const CircleCheck = packed(LucideCircleCheck, 0xe15a, 0xe184);
export const CircleDot = packed(LucideCircleDot, 0xe503, 0xeb08);
export const CircleMinus = packed(LucideCircleMinus, 0xe518, 0xe32c);
export const CirclePause = packed(LucideCirclePause, 0xe47f, 0xe3a0);
export const CircleUser = packed(LucideCircleUser, 0xee35, 0xe4c4);
export const CircleX = packed(LucideCircleX, 0xef28, 0xe4f8);
export const Clock = packed(LucideClock, 0xe556, 0xe19a);
export const Code = packed(LucideCode, 0xe176, 0xe1bc);
export const Coffee = packed(LucideCoffee, 0xef68, 0xe1c2);
export const Columns2 = packed(LucideColumns2, 0xf482, 0xe546);
export const Copy = packed(LucideCopy, 0xe190, 0xe1ca);
export const CopyPlus = packed(LucideCopyPlus, 0xe196, 0xe1cc);
export const CornerDownRight = packed(LucideCornerDownRight, 0xe615, 0xe046);
export const Cpu = packed(LucideCpu, 0xe3db, 0xe610);
export const Database = packed(LucideDatabase, 0xe609, 0xe1de);
export const Dices = packed(LucideDices, 0xef32, 0xe1ee);
export const Download = packed(LucideDownload, 0xeff2, 0xe20c);
export const Ellipsis = packed(LucideEllipsis, 0xe402, 0xe1fe);
export const EllipsisVertical = packed(LucideEllipsisVertical, 0xe404, 0xe208);
export const Expand = packed(LucideExpand, 0xe45b, 0xe0a6);
export const ExternalLink = packed(LucideExternalLink, 0xe45c, 0xe5de);
export const Eye = packed(LucideEye, 0xf4a1, 0xe220);
export const File = packed(LucideFile, 0xf12d, 0xe230);
export const FileText = packed(LucideFileText, 0xefae, 0xe23a);
export const Folder = packed(LucideFolder, 0xf091, 0xe24a);
export const FolderInput = packed(LucideFolderInput, 0xe20a, 0xe5dc);
export const FolderOpen = packed(LucideFolderOpen, 0xf090, 0xe256);
export const FolderPlus = packed(LucideFolderPlus, 0xef8c, 0xe258);
export const FolderX = packed(LucideFolderX, 0xf0601, 0xe8f8);
export const Gem = packed(LucideGem, 0xf05e7, 0xe1ec);
export const GitFork = packed(LucideGitFork, 0xee36, 0xe67c);
export const GitMerge = packed(LucideGitMerge, 0xf053b, 0xe280);
export const Globe = packed(LucideGlobe, 0xe4f0, 0xe288);
export const Hand = packed(LucideHand, 0xf0696, 0xe580);
export const Hash = packed(LucideHash, 0xe640, 0xe2a2);
export const History = packed(LucideHistory, 0xe314, 0xe1a0);
export const Home = packed(LucideHome, 0xf107, 0xe2c2);
export const Image = packed(LucideImage, 0xf120, 0xe2ca);
export const Info = packed(LucideInfo, 0xe33d, 0xe2ce);
export const KeyRound = packed(LucideKeyRound, 0xf0624, 0xe2d6);
export const Keyboard = packed(LucideKeyboard, 0xf144, 0xe2d8);
export const Layers = packed(LucideLayers, 0xf157, 0xe466);
export const LayoutDashboard = packed(LucideLayoutDashboard, 0xefa1, 0xe464);
export const LayoutGrid = packed(LucideLayoutGrid, 0xf7c4, 0xe464);
export const Link = packed(LucideLink, 0xe380, 0xe2e2);
export const List = packed(LucideList, 0xe2b8, 0xe2f2);
export const ListChecks = packed(LucideListChecks, 0xe15b, 0xeadc);
export const Lock = packed(LucideLock, 0xe3b1, 0xe2fa);
export const LockOpen = packed(LucideLockOpen, 0xf196, 0xe306);
export const LogIn = packed(LucideLogIn, 0xe3b2, 0xe428);
export const Maximize2 = packed(LucideMaximize2, 0xe45b, 0xe0a6);
export const MessageSquare = packed(LucideMessageSquare, 0xe155, 0xe160);
export const MessageSquarePlus = packed(LucideMessageSquarePlus, 0xee41, 0xe16e);
export const MessagesSquare = packed(LucideMessagesSquare, 0xf0b0, 0xe17c);
export const Mic = packed(LucideMic, 0xe3e4, 0xe326);
export const MicOff = packed(LucideMicOff, 0xf1ca, 0xe328);
export const Minimize2 = packed(LucideMinimize2, 0xe16b, 0xe09e);
export const Minus = packed(LucideMinus, 0xe516, 0xe32a);
export const Moon = packed(LucideMoon, 0xef9f, 0xe330);
export const Network = packed(LucideNetwork, 0xf0616, 0xeb58);
export const Package = packed(LucidePackage, 0xf134, 0xe390);
export const Palette = packed(LucidePalette, 0xf24f, 0xe6c8);
export const PanelRight = packed(LucidePanelRight, 0xf49b, 0xec24);
export const Paperclip = packed(LucidePaperclip, 0xe0b1, 0xe39a);
export const Pause = packed(LucidePause, 0xe47c, 0xe39e);
export const Pencil = packed(LucidePencil, 0xf00d, 0xe3b4);
export const Pilcrow = packed(LucidePilcrow, 0xe5d9, null);
export const Pin = packed(LucidePin, 0xf2d7, 0xe3e2);
export const Play = packed(LucidePlay, 0xf00a0, 0xe3d0);
export const Plus = packed(LucidePlus, 0xe047, 0xe3d4);
export const Presentation = packed(LucidePresentation, 0xf3a3, 0xe654);
export const RefreshCw = packed(LucideRefreshCw, 0xe0c1, 0xe094);
export const Rocket = packed(LucideRocket, 0xf0653, 0xe3fe);
export const RotateCcw = packed(LucideRotateCcw, 0xe531, 0xe038);
export const Rows2 = packed(LucideRows2, 0xf10c, 0xe5a2);
export const Scale = packed(LucideScale, 0xf04c6, 0xe750);
export const Scissors = packed(LucideScissors, 0xe191, 0xeae0);
export const Search = packed(LucideSearch, 0xe567, 0xe30c);
export const Send = packed(LucideSend, 0xf355, 0xe396);
export const Server = packed(LucideServer, 0xefd4, 0xe2a0);
export const Settings = packed(LucideSettings, 0xf36e, 0xe270);
export const Shield = packed(LucideShield, 0xf379, 0xe40a);
export const ShieldCheck = packed(LucideShieldCheck, 0xf47d, 0xe40c);
export const ShieldOff = packed(LucideShieldOff, 0xf2fd, 0xe410);
export const SlidersHorizontal = packed(LucideSlidersHorizontal, 0xe683, 0xe434);
export const Smartphone = packed(LucideSmartphone, 0xe4aa, 0xe1e0);
export const Sparkles = packed(LucideSparkles, 0xeea9, 0xe6a2);
export const Square = packed(LucideSquare, 0xe158, 0xe45e);
export const Split = packed(LucideSplit, 0xe12d, 0xed3c);
export const SquareCheck = packed(LucideSquareCheck, 0xe157, null);
export const SquareDashed = packed(LucideSquareDashed, 0xe56e, 0xe746);
export const SquarePen = packed(LucideSquarePen, 0xf2ea, 0xe34c);
export const SquareTerminal = packed(LucideSquareTerminal, 0xf0589, 0xeae8);
export const Star = packed(LucideStar, 0xe5fd, 0xe46a);
export const StickyNote = packed(LucideStickyNote, 0xf3e8, 0xe348);
export const Table = packed(LucideTable, 0xf41d, 0xe476);
export const Terminal = packed(LucideTerminal, 0xf0589, 0xeae8);
export const Ticket = packed(LucideTicket, 0xef75, 0xe490);
export const Trash2 = packed(LucideTrash2, 0xe1bb, 0xe4a6);
export const TriangleAlert = packed(LucideTriangleAlert, 0xf02a0, 0xe4e0);
export const Type = packed(LucideType, 0xf096, 0xe6ee);
export const Users = packed(LucideUsers, 0xf0d9, 0xe4d6);
export const Volume2 = packed(LucideVolume2, 0xf4a8, 0xe44a);
export const Workflow = packed(LucideWorkflow, 0xf33b, 0xe6ec);
export const WrapText = packed(LucideWrapText, 0xe6f8, null);
export const Wrench = packed(LucideWrench, 0xef06, 0xe5d4);
export const X = packed(LucideX, 0xe16a, 0xe4f6);
export const Zap = packed(LucideZap, 0xe0ee, null);
