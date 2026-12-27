import { createContext, Fragment, isValidElement, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { createPortal } from "react-dom";

import type { NativeMenuItem } from "../../shared/bridge.ts";
import { cx } from "./cx.ts";
import styles from "./Menu.module.scss";
import { menuIconPng } from "./menuIcons.ts";

/** How near a window edge a menu may come. */
const EDGE = 8;
/** The gap between a trigger and its menu. */
const GAP = 4;
/** How long a submenu stays open after the pointer leaves its row. */
const SUB_CLOSE_MS = 200;
/**
 * How long the pointer rests on a row beside an open submenu before that
 * submenu gives way to the row's own: a moment to cross a sibling on the way
 * into the open one's rows, as a native menu allows.
 */
const SUB_SWITCH_MS = 100;

/**
 * The one submenu open at a level of a menu (its rows, or a submenu's rows):
 * opening another shuts it, so two never show at once.
 */
type SubLevel = {
  open: string | null;
  /** Opens [id] (null: none) now, dropping any change still waiting. */
  show: (id: string | null) => void;
  /** Opens [id] (null: none) after [ms], unless something else comes first. */
  later: (id: string | null, ms: number) => void;
  /** Drops a change still waiting. */
  hold: () => void;
};

const SubLevelContext = createContext<SubLevel | null>(null);

function useSubLevel(): SubLevel {
  const [open, setOpen] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return useMemo(() => {
    const hold = () => clearTimeout(timer.current);
    return {
      open,
      hold,
      show: (id) => (hold(), setOpen(id)),
      later: (id, ms) => (hold(), (timer.current = setTimeout(() => setOpen(id), ms))),
    };
  }, [open]);
}

/** The rows of one menu level, sharing which of their submenus is open. */
function SubLevelScope(props: { children: ReactNode }) {
  return <SubLevelContext.Provider value={useSubLevel()}>{props.children}</SubLevelContext.Provider>;
}

/**
 * A trigger with a menu hung off it, closed by a click outside or Escape.
 * The menu is drawn on the window, not inside the trigger's panel, so it can
 * lie over the thread list, the dock and the bottom bar. In an app window
 * whose menus are native (`nativeMenus`: macOS, with menu style "system"
 * picked over the default Themed) a menu of only MenuItem and MenuSeparator
 * rows is the OS's own, popped under the trigger (`nativeMenuOf`, icons
 * included); a `bare` panel, or one holding anything else (a search field, a
 * slider), stays on the page.
 */
export function Menu(props: {
  trigger: (open: boolean, toggle: () => void) => ReactNode;
  children: (close: () => void) => ReactNode;
  /** Opens above the trigger when there is room. */
  up?: boolean;
  /** Lines up with the trigger's right edge. */
  right?: boolean;
  /** A panel that lays itself out: no padding, and it scrolls its own parts. */
  bare?: boolean;
  /** Opens the menu each time it changes, for a notice elsewhere that points here. */
  openRequests?: number;
}) {
  const [open, setOpen] = useState(false);
  const asked = useRef(props.openRequests);
  useEffect(() => {
    if (props.openRequests === asked.current) return;
    asked.current = props.openRequests;
    setOpen(true);
  }, [props.openRequests]);
  const [place, setPlace] = useState<CSSProperties>({ visibility: "hidden" });
  const anchor = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = () => setOpen(false);

  // Decided once per open, as ContextMenu: the native menu, or null to draw it on the page.
  const native = useMemo(() => {
    if (!open || props.bare || !nativeMenus()) return null;
    const mapped = nativeMenuOf(props.children(close));
    return "unmapped" in mapped ? null : { ...mapped, ready: withIcons(mapped) };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only an open decides it
  }, [open]);
  useNativeMenu(native, () => {
    const at = anchor.current?.getBoundingClientRect();
    // The popup grows down and right from its point and the OS keeps it on screen, so it starts at the trigger's left edge either way.
    return at ? { x: at.left, y: props.up ? at.top : at.bottom + GAP } : null;
  }, close);

  useLayoutEffect(() => {
    if (!open || native) return setPlace({ visibility: "hidden" });
    const fit = () => {
      const at = anchor.current?.getBoundingClientRect();
      const size = menu.current?.getBoundingClientRect();
      if (!at || !size) return;
      const above = at.top - GAP - EDGE;
      const below = window.innerHeight - at.bottom - GAP - EDGE;
      // The asked-for side, unless it does not fit and the other side has more room.
      const up = props.up ? size.height <= above || above >= below : size.height > below && above > below;
      const top = up ? at.top - GAP - size.height : at.bottom + GAP;
      const left = props.right ? at.right - size.width : at.left;
      setPlace({
        top: Math.max(EDGE, Math.min(top, window.innerHeight - EDGE - size.height)),
        left: Math.max(EDGE, Math.min(left, window.innerWidth - EDGE - size.width)),
        maxHeight: window.innerHeight - 2 * EDGE,
      });
    };
    fit();
    // The menu's own size changes as its content does: a list unfolds.
    const watch = new ResizeObserver(fit);
    if (menu.current) watch.observe(menu.current);
    window.addEventListener("resize", fit);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [open, native, props.up, props.right]);

  useEffect(() => {
    if (!open || native) return;
    const outside = (event: MouseEvent) => {
      const target = event.target as Node;
      // A click in another menu is in one opened from inside this one (a bar segment in its overflow menu), whose trigger closing would take it away.
      const inMenu = target instanceof Element && target.closest("[data-menu-layer]") !== null;
      if (!anchor.current?.contains(target) && !menu.current?.contains(target) && !inMenu) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
      else pressShortcut(menu.current, event);
    };
    // Capture, so a dialog that stops mousedown from bubbling (Settings, Dialog) cannot hide the click:
    // without it a menu inside one never closes, and opening another leaves both up.
    window.addEventListener("mousedown", outside, true);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("mousedown", outside, true);
      window.removeEventListener("keydown", escape);
    };
  }, [open, native]);

  return (
    <div className={styles.anchor} ref={anchor} data-menu-anchor>
      {props.trigger(open, () => setOpen(!open))}
      {open &&
        !native &&
        createPortal(
          <div className={cx(styles.menu, props.bare && styles.bare)} style={place} role={props.bare ? "dialog" : "menu"} data-menu-layer ref={menu}>
            <SubLevelScope>{props.children(close)}</SubLevelScope>
          </div>,
          document.body,
        )}
    </div>
  );
}

/**
 * A letter pressed with no modifier while a menu drawn on the page is open
 * chooses the enabled row of [menu] whose `shortcut` it is, as a click would.
 */
function pressShortcut(menu: HTMLElement | null, event: KeyboardEvent) {
  if (!menu || event.metaKey || event.ctrlKey || event.altKey || event.key.length !== 1) return;
  const row = menu.querySelector<HTMLButtonElement>(`[data-shortcut="${CSS.escape(event.key.toLowerCase())}"]:not(:disabled)`);
  if (!row) return;
  event.preventDefault();
  event.stopPropagation();
  row.click();
}

type ContextMenuProps = { at: { x: number; y: number }; onClose: () => void; children: ReactNode; "data-panel"?: string };

/**
 * A menu opened where the pointer was, by a right click. In an app window
 * whose menus are native (`nativeMenus`: macOS, menu style "system", not the default Themed) it is
 * the OS's own menu, its rows mapped from the children (`nativeMenuOf`);
 * elsewhere, or when a child cannot be mapped, it is drawn on the page. Either way a
 * choice runs the item's onClick then `onClose`, and a dismissal `onClose`.
 */
export function ContextMenu(props: ContextMenuProps) {
  // Decided once per open: the children may change under an open menu, but the menu it is does not.
  const [native] = useState(() => {
    if (!nativeMenus()) return null;
    const mapped = nativeMenuOf(props.children);
    if ("unmapped" in mapped) {
      console.warn(`ContextMenu: ${mapped.unmapped}, so this menu is drawn on the page instead of natively`);
      return null;
    }
    // The icons start drawing now, before the effect that shows the menu.
    return { ...mapped, ready: withIcons(mapped) };
  });
  return native ? <NativeContextMenu at={props.at} onClose={props.onClose} menu={native} /> : <PageContextMenu {...props} />;
}

/** Whether this window can pop the OS's own menus (`capabilities.nativeMenus`), whatever Settings > Appearance picks. */
export function nativeMenusAvailable(): boolean {
  return typeof window !== "undefined" && window.commandslate?.capabilities?.nativeMenus === true;
}

/**
 * Settings > Appearance's menu style is anything but "system": draw every
 * menu on the page. Themed is the default, so it starts on and no native menu
 * shows before App.tsx's first `setMenuStyle`.
 */
let themedMenus = true;

/** Called by App.tsx with the menu style setting; read when a menu opens. Only "system" makes menus native. */
export function setMenuStyle(style: string): void {
  themedMenus = style !== "system";
}

/** Whether a menu opening now is the OS's own: the window can pop one, and the menu style is "system". */
export function nativeMenus(): boolean {
  return nativeMenusAvailable() && !themedMenus;
}

/** A ContextMenu's children as native rows, what each row's id runs, and the icon element of each row that has one. */
export type NativeMenu = { items: NativeMenuItem[]; actions: ReadonlyMap<string, () => void>; icons: ReadonlyMap<string, ReactNode> };

/**
 * Maps a ContextMenu's children (MenuItem, MenuSeparator and MenuSub, in
 * fragments, arrays and false/null conditionals) to native rows, a MenuSub's
 * rows as its submenu (left off when it has none): the item's text is the
 * label, `hint` the sublabel, `shortcut` the accelerator, `disabled` and `checked` carry over, `icon` is
 * kept by row id for `withIcons` to draw, `danger` and `hintWarning` have no
 * native form and are dropped. Leading,
 * trailing and doubled separators (left by conditionals) are dropped too.
 * Anything else (a custom component, bare text) cannot be mapped, and says
 * what it was, so the caller falls back to the page's menu rather than lose
 * a row.
 */
export function nativeMenuOf(children: ReactNode): NativeMenu | { unmapped: string } {
  const actions = new Map<string, () => void>();
  const icons = new Map<string, ReactNode>();
  let unmapped: string | null = null;
  // Every row, a submenu's too, takes its id from the one count, so a chosen id names a single action.
  let next = 0;
  const trim = (rows: NativeMenuItem[]) => {
    while (rows.length > 0 && rows[rows.length - 1].type === "separator") rows.pop();
    return rows;
  };
  const walk = (node: ReactNode, items: NativeMenuItem[]): void => {
    if (unmapped !== null || node === null || node === undefined || typeof node === "boolean") return;
    if (Array.isArray(node)) return node.forEach((part) => walk(part, items));
    if (!isValidElement(node)) {
      unmapped = `it holds ${typeof node === "string" || typeof node === "number" ? `bare text "${String(node)}"` : "something that is not an element"}`;
      return;
    }
    if (node.type === Fragment) return walk((node.props as { children?: ReactNode }).children, items);
    if (node.type === MenuSeparator) {
      if (items.length > 0 && items[items.length - 1].type !== "separator") items.push({ type: "separator" });
      return;
    }
    if (node.type === MenuSub) {
      const props = node.props as MenuSubProps;
      const id = `sub-${next++}`;
      if (props.icon) icons.set(id, props.icon);
      const submenu: NativeMenuItem[] = [];
      walk(props.children, submenu);
      trim(submenu);
      // An empty submenu is left off, as the page's flyout shows nothing for it.
      if (submenu.length > 0) items.push({ type: "item", id, label: textOf(props.label), enabled: !props.disabled, submenu });
      return;
    }
    if (node.type === MenuItem) {
      const props = node.props as MenuItemProps;
      const id = String(next++);
      actions.set(id, props.onClick);
      if (props.icon) icons.set(id, props.icon);
      const item: NativeMenuItem = { type: "item", id, label: textOf(props.children), enabled: !props.disabled };
      if (props.hint) item.sublabel = props.hint;
      if (props.checked !== undefined) item.checked = props.checked;
      if (props.shortcut) item.accelerator = props.shortcut.toUpperCase();
      items.push(item);
      return;
    }
    const type = node.type as string | { displayName?: string; name?: string };
    unmapped = `it holds <${typeof type === "string" ? type : (type.displayName ?? type.name ?? "an unnamed component")}>`;
  };
  const items: NativeMenuItem[] = [];
  walk(children, items);
  if (unmapped !== null) return { unmapped };
  trim(items);
  if (items.length === 0) return { unmapped: "it has no items" };
  return { items, actions, icons };
}

/** How long a first open waits for its icons to be drawn before it shows the rows without the ones still drawing. */
const ICON_WAIT_MS = 120;

/**
 * [menu]'s rows with each icon drawn as a PNG (`menuIconPng`, cached per
 * icon, so a repeat open is instant). An icon that cannot be drawn, or is not
 * drawn within [waitMs], is left off its row; its drawing goes on and is
 * ready for the next open.
 */
export async function withIcons(menu: NativeMenu, png: (icon: ReactNode) => Promise<string | null> = menuIconPng, waitMs = ICON_WAIT_MS): Promise<NativeMenuItem[]> {
  if (menu.icons.size === 0) return menu.items;
  const drawn = new Map<string, string>();
  const all = Promise.all(
    [...menu.icons].map(([id, icon]) =>
      png(icon).then(
        (url) => void (url && drawn.set(id, url)),
        () => {},
      ),
    ),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([all, new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs)))]);
  clearTimeout(timer);
  const iconed = (items: NativeMenuItem[]): NativeMenuItem[] =>
    items.map((item) => {
      if (item.type !== "item") return item;
      const url = drawn.get(item.id);
      const withSub = item.submenu ? { ...item, submenu: iconed(item.submenu) } : item;
      return url ? { ...withSub, icon: url } : withSub;
    });
  return iconed(menu.items);
}

/** The words in [node], as a native row's label: elements' text joined, spaces collapsed. */
function textOf(node: ReactNode): string {
  const text = (part: ReactNode): string => {
    if (typeof part === "string" || typeof part === "number") return String(part);
    if (Array.isArray(part)) return part.map(text).join("");
    if (isValidElement(part)) return text((part.props as { children?: ReactNode }).children);
    return "";
  };
  return text(node).replace(/\s+/g, " ").trim();
}

/** A mapped menu with its icons drawing (`withIcons`), ready to pop up. */
type ShownMenu = NativeMenu & { ready: Promise<NativeMenuItem[]> };

/** The OS's menu, popped up once on mount; nothing on the page. */
function NativeContextMenu(props: { at: { x: number; y: number }; onClose: () => void; menu: ShownMenu }) {
  useNativeMenu(props.menu, () => props.at, props.onClose);
  return null;
}

/**
 * Pops [menu] up once, at the point [at] gives as it opens (null: nowhere to
 * open, so it closes), runs the chosen row's action, then [onClose], which a
 * dismissal calls too. Nothing while [menu] is null.
 */
function useNativeMenu(menu: ShownMenu | null, at: () => { x: number; y: number } | null, onClose: () => void): void {
  // Kept in refs so StrictMode's second effect run neither pops the menu again nor loses the answer.
  const shown = useRef<ShownMenu | null>(null);
  const latest = useRef({ at, onClose });
  latest.current = { at, onClose };
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    if (menu && shown.current !== menu) {
      shown.current = menu;
      const point = latest.current.at();
      if (!point) {
        latest.current.onClose();
      } else {
        // Unmounted while the icons were drawn: the menu is no longer wanted.
        void menu.ready.then((items) => (live.current ? window.commandslate.showContextMenu(items, point.x, point.y) : null)).then(
          (id) => {
            if (!live.current) return;
            if (id !== null) menu.actions.get(id)?.();
            latest.current.onClose();
          },
          () => live.current && latest.current.onClose(),
        );
      }
    }
    return () => {
      live.current = false;
    };
  }, [menu]);
}

/** The menu drawn on the page: closed by a click outside it, Escape, a scroll, or the window losing focus. */
function PageContextMenu(props: ContextMenuProps) {
  const { at, onClose } = props;
  const [place, setPlace] = useState<CSSProperties>({ visibility: "hidden" });
  const menu = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const size = menu.current?.getBoundingClientRect();
    if (!size) return;
    setPlace({
      top: Math.max(EDGE, Math.min(at.y, window.innerHeight - EDGE - size.height)),
      left: Math.max(EDGE, Math.min(at.x, window.innerWidth - EDGE - size.width)),
      maxHeight: window.innerHeight - 2 * EDGE,
    });
  }, [at.x, at.y]);

  useEffect(() => {
    const outside = (event: MouseEvent) => {
      if (!menu.current?.contains(event.target as Node)) onClose();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      else pressShortcut(menu.current, event);
    };
    // Capture, as in Menu: a dialog stopping mousedown would otherwise keep it open.
    window.addEventListener("mousedown", outside, true);
    window.addEventListener("keydown", escape);
    window.addEventListener("wheel", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", outside, true);
      window.removeEventListener("keydown", escape);
      window.removeEventListener("wheel", onClose);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  return createPortal(
    <div className={styles.menu} style={place} role="menu" data-panel={props["data-panel"]} ref={menu} onClick={onClose} onContextMenu={(e) => e.preventDefault()}>
      <SubLevelScope>{props.children}</SubLevelScope>
    </div>,
    document.body,
  );
}

type MenuItemProps = {
  onClick: () => void;
  /** A small mark before the words. */
  icon?: ReactNode;
  "data-action"?: string;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** A quiet second line: why it is disabled, or what it does. */
  hint?: string;
  /** Draws the hint in amber, for something wrong with the choice. */
  hintWarning?: boolean;
  /** One letter that chooses it while its menu is open, shown at the row's end. */
  shortcut?: string;
  children: ReactNode;
};

/** One choice in a menu; `checked` makes it one of a set, of which one is picked. */
export function MenuItem(props: MenuItemProps) {
  const radio = props.checked !== undefined;
  return (
    <button
      className={cx(styles.item, props.danger && styles.danger)}
      role={radio ? "menuitemradio" : "menuitem"}
      aria-checked={radio ? props.checked : undefined}
      disabled={props.disabled}
      data-action={props["data-action"]}
      data-shortcut={props.shortcut?.toLowerCase()}
      onClick={props.onClick}
    >
      {props.icon && <span className={styles.icon}>{props.icon}</span>}
      {props.hint ? (
        <span className={styles.lines}>
          <span className={styles.label}>{props.children}</span>
          <span className={cx(styles.hint, props.hintWarning && styles.hintWarning)}>{props.hint}</span>
        </span>
      ) : (
        props.children
      )}
      {props.shortcut && (
        <kbd className={styles.shortcut} aria-hidden>
          {props.shortcut.toUpperCase()}
        </kbd>
      )}
    </button>
  );
}

type MenuSubProps = {
  label: ReactNode;
  icon?: ReactNode;
  "data-action"?: string;
  disabled?: boolean;
  /** One letter that opens it while its menu is open, as a MenuItem's chooses it. */
  shortcut?: string;
  /** Its rows: MenuItem, MenuSeparator and MenuSub, as a menu's own. */
  children: ReactNode;
};

/**
 * A row that opens more rows beside it: on pointing at it, a click, or
 * ArrowRight. In a native menu it is the OS's own submenu (`nativeMenuOf`).
 * A click on one of its rows reaches the menu holding it, so a ContextMenu
 * still shuts on it.
 */
export function MenuSub(props: MenuSubProps) {
  const id = useId();
  // One open at a time among its siblings; a MenuSub outside any menu keeps its own.
  const own = useSubLevel();
  const level = useContext(SubLevelContext) ?? own;
  const open = level.open === id;
  const [place, setPlace] = useState<CSSProperties>({ visibility: "hidden" });
  const row = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const show = () => !props.disabled && level.show(id);
  // Pointing at it opens it at once, or, while a sibling is open, a moment later, so the pointer can cross it on the way to the sibling's rows.
  const enter = () => {
    if (props.disabled) return;
    if (level.open === null || open) level.show(id);
    else level.later(id, SUB_SWITCH_MS);
  };
  // Leaving shuts it a moment later, so the pointer can cross the gap to its rows; pointing at a sibling first replaces that with the sibling's opening.
  const leave = () => level.later(null, SUB_CLOSE_MS);

  // Fixed to the window, so the scrolling menu around it does not clip it; beside the row, on the side with room.
  useLayoutEffect(() => {
    if (!open) return setPlace({ visibility: "hidden" });
    const at = row.current?.getBoundingClientRect();
    const size = panel.current?.getBoundingClientRect();
    if (!at || !size) return;
    const right = at.right + GAP;
    const left = right + size.width <= window.innerWidth - EDGE ? right : at.left - GAP - size.width;
    setPlace({
      top: Math.max(EDGE, Math.min(at.top - GAP, window.innerHeight - EDGE - size.height)),
      left: Math.max(EDGE, left),
      maxHeight: window.innerHeight - 2 * EDGE,
    });
  }, [open]);

  return (
    <div className={styles.sub} onMouseEnter={enter} onMouseLeave={leave}>
      <button
        ref={row}
        className={styles.item}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={props.disabled}
        data-action={props["data-action"]}
        data-shortcut={props.shortcut?.toLowerCase()}
        data-open={open ? "" : undefined}
        // Kept from the ContextMenu around it, which shuts on any click.
        onClick={(e) => (e.stopPropagation(), show())}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") (e.preventDefault(), show());
          if (e.key === "ArrowLeft" || e.key === "Escape") (e.stopPropagation(), open && level.show(null));
        }}
      >
        {props.icon && <span className={styles.icon}>{props.icon}</span>}
        <span className={styles.subLabel}>{props.label}</span>
        {props.shortcut && (
          <kbd className={styles.shortcut} aria-hidden>
            {props.shortcut.toUpperCase()}
          </kbd>
        )}
        <ChevronRight size={14} className={styles.chevron} />
      </button>
      {open && (
        <div className={styles.menu} style={place} role="menu" data-menu-layer ref={panel}>
          <SubLevelScope>{props.children}</SubLevelScope>
        </div>
      )}
    </div>
  );
}

/** A rule between two groups of choices. */
export function MenuSeparator() {
  return <div className={styles.separator} role="separator" />;
}
