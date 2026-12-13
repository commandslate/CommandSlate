import { ChevronDown, Columns2, LayoutList, Maximize2, Minimize2, PanelRight, Plus, RotateCcw, Rows2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from "react";

import { fromTerminal, triggered } from "../../lib/keybindings.ts";
import { l10n } from "../../l10n.ts";
import {
  canResetDeck,
  closeSurface,
  closeSurfaces,
  dropSurface,
  getState,
  hideDeck,
  lastClosedSurface,
  newBrowserPage,
  noteDeckGroupFocused,
  POPPED_WINDOW,
  reopenClosedSurface,
  resetDeckTabs,
  showSurface,
  splitSurface,
  THREAD_TABS,
  toggleDeckMax,
  useStore,
} from "../../store.ts";
import { cx } from "../../ui/cx.ts";
import { useFlyoverClose } from "../../ui/Flyover.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { ContextMenu, Menu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { browserTabOf, isOpen, pluginIdOf, pluginSurface, SURFACES, widgetOf, type BuiltInSurface, type Group, type Surface, type Zone } from "../_lib/layout.ts";
import { showable, useUserPlugins } from "../../plugins/_lib/userPlugins.ts";
import { PluginPanel } from "../../plugins/LazyPluginPanel.ts";
import { usePlugins } from "../../plugins/_lib/plugins.ts";
import { PluginWidget } from "../../plugins/PluginWidget.tsx";
import { offered, surfaceInfo, surfaces, widgetSurfaces } from "../surfaces.ts";

/** The Browser's surface, drawn on the page its tab names. */
const BrowserPage = surfaces.browser.body as ComponentType<{ tabId?: string }>;
import styles from "./DeckGroup.module.scss";
import { DeckTab, draggedSurface, DRAGGED_SURFACE } from "./DeckTab.tsx";

/** Whether a scrolled strip has tabs out of sight past its start and its end; a pixel of slack, for fractional widths. */
function hiddenEnds(box: HTMLElement): { start: boolean; end: boolean } {
  return { start: box.scrollLeft > 1, end: box.scrollLeft + box.clientWidth < box.scrollWidth - 1 };
}

/** Which of a group's five zones a point over it is in: an edge's quarter, else the middle. */
function zoneAt(box: DOMRect, x: number, y: number): Zone {
  const across = (x - box.left) / box.width;
  const down = (y - box.top) / box.height;
  const edges: [Zone, number][] = [
    ["left", across],
    ["right", 1 - across],
    ["top", down],
    ["bottom", 1 - down],
  ];
  const [nearest, distance] = edges.reduce((a, b) => (b[1] < a[1] ? b : a));
  return distance < 0.25 ? nearest : "middle";
}

const ZONE_LABEL: Record<Zone, string> = {
  middle: l10n.deckDropMiddle,
  left: l10n.deckDropLeft,
  right: l10n.deckDropRight,
  top: l10n.deckDropTop,
  bottom: l10n.deckDropBottom,
};

/**
 * One group of the deck: its strip of tabs, then the surface in front. The
 * corner group's strip also carries the deck's add menu, maximize and hide.
 * While a tab is dragged the body shows where it would land.
 */
export function DeckGroup(props: {
  group: Group;
  corner: boolean;
  /**
   * Whether the group runs along the deck's top edge, so its strip is the
   * window's title bar there and its empty part drags the window. A group
   * lower in a stack has its own bar, and a press there never moves it.
   */
  topEdge?: boolean;
}) {
  const { id, tabs, active } = props.group;
  const dragging = useStore((s) => s.deckDragging);
  const max = useStore((s) => s.deckMax);
  const flyoverClose = useFlyoverClose();
  const deck = useStore((s) => s.deck);
  const [zone, setZone] = useState<Zone | null>(null);
  const [overflows, setOverflows] = useState(false);
  // Which ends of the strip have tabs scrolled past them, each faded only while it hides one.
  const [hidden, setHidden] = useState({ start: false, end: false });
  const [tabMenu, setTabMenu] = useState<{ surface: Surface; x: number; y: number } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  // Tabs keep their names however narrow the deck: the strip scrolls, and says when some are out of sight.
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const measure = () => {
      setOverflows(box.scrollWidth > box.clientWidth + 1);
      setHidden(hiddenEnds(box));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    for (const tab of box.children) observer.observe(tab);
    measure();
    return () => observer.disconnect();
  }, [tabs]);
  // The tab in front is always in sight.
  useLayoutEffect(() => {
    scroller.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(active)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, tabs]);

  const plugins = useUserPlugins((s) => s.plugins);
  // A plugin's panel goes only in a thread's deck in the workspace window: its actions go to a thread, and a popped window does not follow the workspace's plugins.
  const onThread = useStore((s) => !POPPED_WINDOW && s.view === "thread" && s.threadId !== null);
  // An installed plugin's widgets go in any deck; joined so the selector compares equal while nothing changes.
  const widgetsNow = usePlugins((s) => widgetSurfaces(s).join(","));
  const addablePlugins: Surface[] = [
    ...(props.corner && onThread ? (plugins ?? []).filter(showable).map((m) => pluginSurface(m.id)) : []),
    ...(props.corner && !POPPED_WINDOW && widgetsNow ? (widgetsNow.split(",") as Surface[]) : []),
  ];
  // Joined, so the selector's answer compares equal while nothing changes.
  const offeredNow = useStore((s) => SURFACES.filter((surface) => offered(surface, s)).join());
  const builtIns = SURFACES.filter((s) => offeredNow.split(",").includes(s));
  const addable: Surface[] = props.corner ? [...builtIns, ...addablePlugins].filter((s) => !isOpen(deck, s)) : [];
  const reopen = useStore((s) => (props.corner ? lastClosedSurface(s) : null));
  // Offered once the deck is not as a thread's starts: one group holding the starting tabs in order.
  const resettable = useStore(
    (s) => props.corner && canResetDeck(s) && !(s.deck?.kind === "group" && s.deck.tabs.join() === THREAD_TABS.join()),
  );
  const menuButton = addable.length > 0 || reopen !== null || resettable;
  // The tab menu's neighbours, in this group's order.
  const menuAt = tabMenu ? tabs.indexOf(tabMenu.surface) : -1;
  const pluginId = pluginIdOf(active);
  const widget = widgetOf(active);
  const page = browserTabOf(active);
  const Body = pluginId === null && widget === null && page === null ? surfaces[active as BuiltInSurface].body : null;
  // The Browser pages this group has shown stay mounted behind the one in front, as the terminal's
  // screens do, so a switch neither reloads a page nor loses its title. Kept in the order first shown,
  // never the strip's: a webview moved in the DOM reloads, so reordering the tabs must not move one.
  const [shownPages, setShownPages] = useState<Surface[]>([]);
  useEffect(() => {
    setShownPages((kept) => {
      const open = kept.filter((s) => tabs.includes(s));
      const next = page !== null && !open.includes(active) ? [...open, active] : open;
      return next.length === kept.length && next.every((s, i) => s === kept[i]) ? kept : next;
    });
  }, [tabs, active, page]);
  const pages = [...shownPages.filter((s) => tabs.includes(s)), ...(page !== null && !shownPages.includes(active) ? [active] : [])];

  return (
    <section
      className={styles.group}
      data-group={id}
      onFocus={() => noteDeckGroupFocused(id)}
      // Close tab answers while this group has the keyboard; off macOS a focused terminal keeps Ctrl+W for the shell.
      onKeyDown={(e) => {
        if (!triggered("closeTab", e) || (getState().machine?.platform !== "darwin" && fromTerminal(e))) return;
        e.preventDefault();
        closeSurface(active);
      }}
    >
      <div
        className={styles.strip}
        role="tablist"
        data-corner={props.corner || undefined}
        data-split={props.topEdge === false || undefined}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes(DRAGGED_SURFACE)) return;
          e.preventDefault();
        }}
        onDrop={(e) => {
          const surface = draggedSurface(e);
          if (surface) dropSurface(surface, id, "middle");
        }}
      >
        <div className={styles.tabs}>
          <div
            className={styles.scroller}
            ref={scroller}
            data-hides-start={hidden.start || undefined}
            data-hides-end={hidden.end || undefined}
            onScroll={(e) => setHidden(hiddenEnds(e.currentTarget))}
            // A plain wheel scrolls the strip sideways, as a trackpad's swipe does.
            onWheel={(e) => {
              if (e.deltaX === 0 && scroller.current) scroller.current.scrollLeft += e.deltaY;
            }}
          >
            {tabs.map((surface) => (
              <DeckTab key={surface} surface={surface} active={surface === active} tabs={tabs} onMenu={(at) => setTabMenu({ surface, ...at })} />
            ))}
          </div>
          {overflows && (
            <Menu
              right
              trigger={(_, toggle) => (
                <IconButton title={l10n.deckAllTabs} data-action="deck-more" onClick={toggle}>
                  <ChevronDown size={16} />
                </IconButton>
              )}
            >
              {(shut) =>
                tabs.map((surface) => {
                  const { title, icon: Icon } = surfaceInfo(surface, plugins);
                  return (
                    <MenuItem key={surface} icon={<Icon size={14} />} aria-current={surface === active || undefined} onClick={() => (showSurface(surface), shut())}>
                      {title}
                    </MenuItem>
                  );
                })
              }
            </Menu>
          )}
          {menuButton && (
            <Menu
              right
              trigger={(_, toggle) => (
                <IconButton title={l10n.deckAddTab} data-action="deck-add" onClick={toggle}>
                  <Plus size={16} />
                </IconButton>
              )}
            >
              {(shut) => (
                <>
                  {addable.map((surface) => {
                    const { title, icon: Icon } = surfaceInfo(surface, plugins);
                    return (
                      <MenuItem
                        key={surface}
                        data-action={`deck-add-${surface}`}
                        icon={<Icon size={14} />}
                        // The Browser is always one more page, in a tab of its own.
                        onClick={() => (surface === "browser" ? newBrowserPage() : showSurface(surface), shut())}
                      >
                        {title}
                      </MenuItem>
                    );
                  })}
                  {addable.length > 0 && (reopen || resettable) && <MenuSeparator />}
                  {reopen && (
                    <MenuItem data-action="deck-reopen" icon={<RotateCcw size={14} />} onClick={() => (reopenClosedSurface(), shut())}>
                      {l10n.deckReopenTab(surfaceInfo(reopen, plugins).title)}
                    </MenuItem>
                  )}
                  {resettable && (
                    <MenuItem data-action="deck-reset" icon={<LayoutList size={14} />} onClick={() => (resetDeckTabs(), shut())}>
                      {l10n.deckResetTabs}
                    </MenuItem>
                  )}
                </>
              )}
            </Menu>
          )}
        </div>
        {props.corner && (
          <>
            <IconButton title={max ? l10n.deckRestore : l10n.deckMaximize} data-action="deck-max" onClick={toggleDeckMax}>
              {max ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </IconButton>
            {/* Over the chat it is the flyover's close, an X as a dialog's is. */}
            <IconButton
              // At the icon buttons' full ink, not the hide's quieter one, so the way out reads at a glance.
              className={flyoverClose ? undefined : styles.hide}
              title={flyoverClose ? l10n.deckClose : l10n.deckHide}
              aria-label={flyoverClose ? l10n.deckClose : l10n.deckHide}
              data-action="deck-hide"
              data-flyover-close={flyoverClose ? "" : undefined}
              onClick={flyoverClose ?? hideDeck}
            >
              {flyoverClose ? <X size={16} /> : <PanelRight size={16} />}
            </IconButton>
          </>
        )}
      </div>
      <div className={styles.body} role="tabpanel" data-surface={active} data-card="deck">
        {pages.map((surface) => (
          <div key={surface} className={cx(styles.page, surface !== active && styles.behind)} data-page={surface}>
            <BrowserPage tabId={browserTabOf(surface)!} />
          </div>
        ))}
        {page !== null ? null : Body ? <Body /> : widget ? <PluginWidget key={active} plugin={widget.plugin} widget={widget.widget} /> : <PluginPanel key={pluginId} pluginId={pluginId!} />}
        {dragging && (
          // Over the surface, so a page or a terminal under it cannot take the drag.
          <div
            className={styles.compass}
            data-compass={id}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes(DRAGGED_SURFACE)) return;
              e.preventDefault();
              setZone(zoneAt(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY));
            }}
            onDragLeave={() => setZone(null)}
            onDrop={(e) => {
              const surface = draggedSurface(e);
              const at = zone;
              setZone(null);
              if (surface && at) dropSurface(surface, id, at);
            }}
          >
            {zone && (
              <div className={styles.zone} data-zone={zone}>
                <span className={styles.zoneLabel}>{ZONE_LABEL[zone]}</span>
              </div>
            )}
          </div>
        )}
      </div>
      {tabMenu && (
        <ContextMenu at={tabMenu} onClose={() => setTabMenu(null)} data-panel="deck-tab-menu">
          <MenuItem icon={<X size={14} />} data-action="deck-tab-close" onClick={() => closeSurface(tabMenu.surface)}>
            {l10n.close}
          </MenuItem>
          {tabs.length > 1 && (
            <MenuItem data-action="deck-tab-close-others" onClick={() => closeSurfaces(tabs.filter((t) => t !== tabMenu.surface))}>
              {l10n.closeOthers}
            </MenuItem>
          )}
          {menuAt >= 0 && menuAt < tabs.length - 1 && (
            <MenuItem data-action="deck-tab-close-right" onClick={() => closeSurfaces(tabs.slice(menuAt + 1))}>
              {l10n.closeToTheRight}
            </MenuItem>
          )}
          {/* A tab alone in its group has nothing to split from. */}
          {tabs.length > 1 && (
            <>
              <MenuSeparator />
              <MenuItem icon={<Columns2 size={14} />} data-action="deck-tab-split-right" onClick={() => splitSurface(tabMenu.surface, id, "right")}>
                {l10n.deckSplitRight}
              </MenuItem>
              <MenuItem icon={<Rows2 size={14} />} data-action="deck-tab-split-down" onClick={() => splitSurface(tabMenu.surface, id, "bottom")}>
                {l10n.deckSplitDown}
              </MenuItem>
            </>
          )}
          {reopen && (
            <>
              <MenuSeparator />
              <MenuItem icon={<RotateCcw size={14} />} data-action="deck-tab-reopen" onClick={reopenClosedSurface}>
                {l10n.deckReopenTab(surfaceInfo(reopen, plugins).title)}
              </MenuItem>
            </>
          )}
        </ContextMenu>
      )}
    </section>
  );
}
