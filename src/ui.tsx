import { t as translate } from "./i18n.ts";
import { useEffect, useId, useRef, type ReactNode } from "react";
import {
  MessageCircle,
  Bot,
  BriefcaseBusiness,
  MonitorPlay,
  ChartNoAxesColumn,
  Settings,
  Search,
  Plus,
  X,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  MoreHorizontal,
  Folder,
  Code2,
  Database,
  Bug,
  Palette,
  Terminal,
  FileText,
  Apple,
  Orbit,
  Sun,
  Mic,
  Github,
  Globe,
  Triangle,
  TrendingUp,
  Moon,
  Layers,
  Plug,
  Users,
  Info,
  Check,
  Send,
  Square,
  Smile,
  AtSign,
  Scissors,
  Paperclip,
  Play,
  Copy,
  ExternalLink,
  Pencil,
  Clock,
  Shield,
  Box,
  Bell,
  ArrowUpRight,
  Download,
  Calendar,
  RefreshCw,
  CircleAlert,
  LoaderCircle,
  Pin,
  Archive,
  Trash2,
  ArrowLeft,
  CheckCircle2,
  ListFilter,
  Lock,
  BookOpen,
  Zap,
  FileCode2,
  Unplug,
  Upload,
  Gauge,
  Maximize2,
  Keyboard,
  MousePointer2,
  Eye,
  EyeOff,
  Reply,
  List,
  type LucideIcon,
} from "lucide-react";
const icons: Record<string, LucideIcon> = {
  reply: Reply,
  list: List,
  eye: Eye,
  "eye-off": EyeOff,
  expand: Maximize2,
  keyboard: Keyboard,
  cursor: MousePointer2,
  gauge: Gauge,
  chat: MessageCircle,
  bot: Bot,
  workspace: BriefcaseBusiness,
  runtime: MonitorPlay,
  chart: ChartNoAxesColumn,
  settings: Settings,
  search: Search,
  plus: Plus,
  x: X,
  down: ChevronDown,
  right: ChevronRight,
  left: ChevronLeft,
  more: MoreHorizontal,
  folder: Folder,
  code: Code2,
  database: Database,
  bug: Bug,
  palette: Palette,
  terminal: Terminal,
  file: FileText,
  apple: Apple,
  orbit: Orbit,
  sun: Sun,
  mic: Mic,
  github: Github,
  browser: Globe,
  triangle: Triangle,
  trend: TrendingUp,
  moon: Moon,
  layers: Layers,
  plug: Plug,
  users: Users,
  info: Info,
  check: Check,
  send: Send,
  stop: Square,
  smile: Smile,
  at: AtSign,
  scissors: Scissors,
  paperclip: Paperclip,
  play: Play,
  copy: Copy,
  external: ExternalLink,
  edit: Pencil,
  clock: Clock,
  shield: Shield,
  box: Box,
  bell: Bell,
  arrow: ArrowUpRight,
  download: Download,
  calendar: Calendar,
  refresh: RefreshCw,
  alert: CircleAlert,
  loader: LoaderCircle,
  pin: Pin,
  archive: Archive,
  trash: Trash2,
  back: ArrowLeft,
  success: CheckCircle2,
  filter: ListFilter,
  lock: Lock,
  book: BookOpen,
  zap: Zap,
  filecode: FileCode2,
  unplug: Unplug,
  upload: Upload,
};
export function Icon({
  name,
  size = 20,
  ...rest
}: {
  name: string;
  size?: number;
  className?: string;
}) {
  const Component = icons[name] || Bot;
  return (
    <Component size={size} strokeWidth={1.7} aria-hidden="true" {...rest} />
  );
}
export function Avatar({
  icon = "bot",
  color = "blue",
  size = "",
  name,
}: {
  icon?: string;
  color?: string;
  size?: string;
  name?: string;
}) {
  const identity = name !== undefined || icon === "users";
  return (
    <span
      className={`avatar ${color} ${size}${identity ? " identity-avatar" : ""}`}
      aria-hidden="true"
    >
      {name ? (
        name.slice(0, 1)
      ) : icon === "bot" ? (
        <span className="robot">
          <i />
          <b />
          <b />
        </span>
      ) : (
        <Icon
          name={icon}
          size={size === "large" ? 42 : size === "small" ? 19 : 29}
        />
      )}
    </span>
  );
}
export function Button({
  children,
  icon,
  primary,
  onClick,
  disabled,
  title,
  type = "button",
  className = "",
}: {
  children?: ReactNode;
  icon?: string;
  primary?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  title?: string;
  type?: "button" | "submit";
  className?: string;
}) {
  return (
    <button
      type={type}
      className={`button ${primary ? "primary" : ""} ${className}`}
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
    >
      {icon && <Icon name={icon} size={18} />}
      {children}
    </button>
  );
}
export function IconButton({
  icon,
  title,
  onClick,
  className = "",
  disabled = false,
}: {
  icon: string;
  title: string;
  onClick: () => void;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button
      className={`icon-button ${className}`}
      title={title}
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon name={icon} />
    </button>
  );
}
export function SearchBox({
  value,
  onChange,
  placeholder = translate("搜索"),
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  label?: string;
}) {
  return (
    <div className="search-box">
      <Icon name="search" size={19} />
      <input
        aria-label={label || placeholder}
        onKeyDown={(event) => {
          if (
            event.key === "Escape" &&
            value &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            event.stopPropagation();
            onChange("");
          }
        }}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {value && (
        <IconButton
          icon="x"
          title={translate("清空搜索")}
          onClick={() => onChange("")}
        />
      )}
    </div>
  );
}
export function Badge({
  children,
  tone = "green",
}: {
  children: ReactNode;
  tone?: string;
}) {
  return <span className={`badge ${tone}`}>{children}</span>;
}
export function Card({
  title,
  icon,
  action,
  children,
  className = "",
}: {
  title?: string;
  icon?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`card ${className}`}>
      {title && (
        <div className="card-heading">
          <h3>
            {icon && <Icon name={icon} />}
            {title}
          </h3>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
export function Modal({
  title,
  children,
  onClose,
  wide = false,
  className = "",
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    const active = document.activeElement as HTMLElement | null;
    const ancestors: { node: HTMLElement; top: number; left: number }[] = [];
    for (let node = active?.parentElement; node; node = node.parentElement)
      ancestors.push({ node, top: node.scrollTop, left: node.scrollLeft });
    dialog.showModal();
    return () => {
      dialog.close();
      active?.focus({ preventScroll: true });
      for (const { node, top, left } of ancestors) {
        node.scrollTop = top;
        node.scrollLeft = left;
      }
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`modal ${wide ? "wide" : ""} ${className}`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect();
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            onClose();
        }
      }}
      aria-labelledby={titleId}
    >
      <div className="modal-heading">
        <h2 id={titleId}>{title}</h2>
        <IconButton icon="x" title={translate("关闭弹窗")} onClick={onClose} />
      </div>
      {children}
    </dialog>
  );
}
export function Empty({
  title,
  subtitle,
  icon = "search",
  children,
}: {
  title: string;
  subtitle?: string;
  icon?: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon name={icon} size={72} />
      </div>
      <h2>{title}</h2>
      {subtitle && <p>{subtitle}</p>}
      {children}
    </div>
  );
}
export function RobotIllustration() {
  return (
    <div className="robot-illustration" aria-hidden="true">
      <div className="orbital" />
      <div className="float-card c1">
        <Icon name="file" size={42} />
        <span />
        <span />
      </div>
      <div className="float-card c2">
        <Icon name="chart" size={47} />
      </div>
      <div className="float-card c3">
        <Icon name="send" size={47} />
      </div>
      <div className="big-bot">
        <div className="antenna" />
        <div className="bot-face">
          <i />
          <i />
        </div>
        <div className="ear left" />
        <div className="ear right" />
      </div>
    </div>
  );
}
