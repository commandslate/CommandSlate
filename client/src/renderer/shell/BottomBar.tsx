// The bottom bar: the terminal panel's switch and the Launch list at the
// left, and how the engine connection stands at the right, by default. Its
// segments, their order and which side each sits on are the operator's
// (`_lib/bottomBar.ts`): a right click shows or hides one, and Customise
// reorders them. Each segment keeps its own width; when the window is too
// narrow for them all, the least needed (`OVERFLOW_ORDER`) move into a menu
// at the bar's end.
import { Check, Ellipsis, FolderTree, Play, Search, Settings2, SquareTerminal } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { AccountSwitcher } from "../accounts/AccountSwitcher.tsx";
import { l10n } from "../l10n.ts";
import { formatBytes } from "../lib/bytes.ts";
import { chordLabel, useBindings } from "../lib/keybindings.ts";
import { ResourceSegment } from "../resources/ResourceSegment.tsx";
import { allRuns, showRunTools, useRunTools } from "../run/_lib/runTools.ts";
import { useWorktreeUsage } from "../source-control/worktreeUsage.ts";
import { askFor, CAPABILITIES, HOST_WINDOW, setBottomBar, togglePalette, toggleTerminalPanel, useStore } from "../store.ts";
import { Dot } from "../ui/Dot.tsx";
import { ContextMenu, Menu, MenuItem, MenuSeparator } from "../ui/Menu.tsx";
import { Spacer } from "../ui/Text.tsx";
import { UsageBars } from "../usage/UsageBars.tsx";
import { CallSegment } from "../voice/CallSegment.tsx";
import { BarCustomise } from "./_components/BarCustomise.tsx";
import { Launch } from "./_components/Launch.tsx";
import { WhisperLoadingIndicator } from "./_components/WhisperLoadingIndicator.tsx";
import { OVERFLOW_ORDER, toggle, type BarItem } from "./_lib/bottomBar.ts";
import styles from "./BottomBar.module.scss";

/** Room kept for the overflow menu's button once something has moved into it. */
const MORE_WIDTH = 32;

/**
 * Which of [items] move into the overflow menu so the rest fit in [room]:
 * the least needed first, skipping one that draws nothing, since moving it
 * frees no room.
 */
function overflowing(items: BarItem[], widths: Map<BarItem, number>, room: number, gap: number): BarItem[] {
  const need = (list: BarItem[]) => {
    const drawn = list.map((i) => widths.get(i) ?? 0).filter((w) => w > 0);
    return drawn.reduce((a, b) => a + b, 0) + gap * Math.max(0, drawn.length - 1);
  };
  if (need(items) <= room) return [];
  let kept = items;
  for (const item of OVERFLOW_ORDER) {
    if (!kept.includes(item) || !widths.get(item)) continue;
    kept = kept.filter((x) => x !== item);
    if (need(kept) + gap + MORE_WIDTH <= room) break;
  }
  return items.filter((i) => !kept.includes(i));
}

/** The open space's worktrees and the disk they take; a click opens the Worktrees dialog. Nothing until first measured. */
function WorktreesSegment() {
  const usage = useWorktreeUsage();
  if (!usage) return null;
  const size = formatBytes(usage.bytes);
  return (
    <button className={styles.item} title={l10n.worktreesUsageTip(usage.count, size)} data-action="worktrees-usage" onClick={() => askFor("worktrees")}>
      <FolderTree size={12} />
      {l10n.worktreesUsageLabel(usage.count, size)}
    </button>
  );
}

export function BottomBar() {
  const status = useStore((s) => s.status);
  const terminals = useStore((s) => s.terminals.length);
  const running = useStore((s) => s.runningSessionCount);
  const terminalOpen = useStore((s) => s.terminalOpen);
  const layout = useStore((s) => s.bottomBar);
  const platform = useStore((s) => s.machine?.platform);
  const inSpace = useStore((s) => s.workspaces.some((w) => w.workspaceDir === s.workspaceDir));
  const { chords } = useBindings();
  const liveRuns = useRunTools((s) => allRuns(s.groups).filter((r) => r.running).length);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [customising, setCustomising] = useState(false);
  const state = status?.state ?? "starting";
  const ready = state === "ready";

  const shown = layout.order.filter((item) => !layout.hidden.includes(item) && item !== "gap");
  const bar = useRef<HTMLElement>(null);
  // Each segment's box while it is in the bar, and its last width there, kept while it sits in the menu.
  const slots = useRef(new Map<BarItem, HTMLElement>());
  const widths = useRef(new Map<BarItem, number>());
  const [overflow, setOverflow] = useState<BarItem[]>([]);
  useLayoutEffect(() => {
    const footer = bar.current;
    if (!footer) return;
    const fit = () => {
      for (const [item, slot] of slots.current) widths.current.set(item, slot.getBoundingClientRect().width);
      const css = getComputedStyle(footer);
      const gap = parseFloat(css.columnGap) || 0;
      const room = footer.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
      const next = overflowing(shown, widths.current, room, gap);
      setOverflow((was) => (was.join() === next.join() ? was : next));
    };
    fit();
    // The window resizing, or a segment growing or shrinking (a run starting, the engine's words changing).
    const watch = new ResizeObserver(fit);
    watch.observe(footer);
    for (const slot of slots.current.values()) watch.observe(slot);
    return () => watch.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shown` and `overflow` as strings, so an equal list on a new render does not watch again.
  }, [shown.join(), overflow.join()]);
  const slotRef = (item: BarItem) => (el: HTMLElement | null) => {
    if (el) slots.current.set(item, el);
    else slots.current.delete(item);
  };

  const segment = (item: BarItem): ReactNode => {
    switch (item) {
      case "search":
        return (
          <button
            className={styles.item}
            title={l10n.searchWithShortcut(chordLabel(chords.commandPalette, platform))}
            data-action="search"
            disabled={!inSpace}
            onClick={() => togglePalette()}
          >
            <Search size={12} />
            {l10n.search}
          </button>
        );
      case "terminal":
        return (
          <button className={styles.item} aria-pressed={terminalOpen} onClick={toggleTerminalPanel}>
            <SquareTerminal size={13} />
            {l10n.terminal}
            {terminals > 0 && ` ${terminals}`}
          </button>
        );
      case "runs":
        return (
          liveRuns > 0 && (
            <button className={styles.item} title={l10n.runDevServers} data-action="show-run-tools" onClick={showRunTools}>
              <Play size={12} />
              {l10n.runLive(liveRuns)}
            </button>
          )
        );
      case "launch":
        return <Launch className={styles.item} />;
      case "gap":
        return <Spacer />;
      case "call":
        // The workspace window's alone: a second window would be a second voice in the room, and a tab has no microphone.
        return ready && HOST_WINDOW && CAPABILITIES.voice && <CallSegment className={styles.item} />;
      case "whisper":
        return <WhisperLoadingIndicator />;
      case "resources":
        return ready && <ResourceSegment />;
      case "accounts":
        return ready && <AccountSwitcher />;
      case "usage":
        return ready && <UsageBars />;
      case "sessions":
        return ready && <span className={styles.item}>{l10n.sessions(running)}</span>;
      case "worktrees":
        return ready && <WorktreesSegment />;
      case "engine":
        // An update under way says so, and a click finishes it now (asked first while agents run).
        // A browser tab leaves the update to the app, and shows the engine as ready.
        if (ready && status?.update && CAPABILITIES.updates) {
          const { update } = status;
          return update.inPlace ? (
            <button className={styles.item} title={l10n.update.engineUpdatingTip(update.waitingOn)} data-action="update-engine" onClick={() => void window.commandslate.updateEngine()}>
              <Dot state="working" />
              {l10n.update.engineUpdating(update.to)}
            </button>
          ) : (
            <button className={styles.item} title={l10n.update.engineRestartTip} data-action="update-engine" onClick={() => void window.commandslate.updateEngine()}>
              <Dot state="waiting" />
              {l10n.update.engineRestartNeeded(update.to)}
            </button>
          );
        }
        return (
          <span className={styles.item} title={status?.why ?? status?.dataDir}>
            <Dot state={ready ? "done" : state === "starting" ? "working" : "error"} />
            {ready ? `${l10n.engineReady} ${status?.engineVersion ?? ""}` : state === "starting" ? l10n.engineStarting : l10n.engineLost}
          </span>
        );
    }
  };

  return (
    <>
    <footer
      ref={bar}
      className={styles.bar}
      data-panel="bottom-bar"
      onContextMenu={(e) => (e.preventDefault(), setMenuAt({ x: e.clientX, y: e.clientY }))}
    >
      {layout.order.map((item) =>
        item === "gap" ? (
          <Spacer key={item} />
        ) : (
          shown.includes(item) &&
          !overflow.includes(item) && (
            <span key={item} ref={slotRef(item)} className={styles.slot} data-bar-item={item}>
              {segment(item)}
            </span>
          )
        ),
      )}
      {overflow.length > 0 && (
        <Menu
          up
          right
          trigger={(open, toggleMenu) => (
            <button className={styles.item} aria-haspopup="menu" aria-expanded={open} title={l10n.bottomBar.more(overflow.length)} data-action="bar-overflow" onClick={toggleMenu}>
              <Ellipsis size={14} />
            </button>
          )}
        >
          {() => (
            <div className={styles.overflow} data-panel="bar-overflow">
              {shown
                .filter((item) => overflow.includes(item))
                .map((item) => (
                  <span key={item} className={styles.slot} data-bar-item={item}>
                    {segment(item)}
                  </span>
                ))}
            </div>
          )}
        </Menu>
      )}
    </footer>
      {/* Outside the bar, so a right click in them does not reach its handler. */}
      {menuAt && (
        <ContextMenu at={menuAt} onClose={() => setMenuAt(null)} data-panel="bottom-bar-menu">
          {layout.order
            .filter((item) => item !== "gap")
            .map((item) => {
              const on = !layout.hidden.includes(item);
              return (
                // checked as well as the mark: a native menu (macOS) draws no icons, only its own tick.
                <MenuItem key={item} icon={on ? <Check size={14} /> : undefined} checked={on} data-action={`bar-toggle-${item}`} onClick={() => setBottomBar(toggle(layout, item))}>
                  {l10n.bottomBar.items[item]}
                </MenuItem>
              );
            })}
          <MenuSeparator />
          <MenuItem icon={<Settings2 size={14} />} data-action="bar-customise" onClick={() => setCustomising(true)}>
            {l10n.bottomBar.customise}
          </MenuItem>
        </ContextMenu>
      )}
      {customising && <BarCustomise onClose={() => setCustomising(false)} />}
    </>
  );
}
