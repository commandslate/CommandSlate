import { Check, ChevronsDownUp, ChevronsUpDown, Columns2, Copy, Ellipsis, List, Pilcrow, Rows2, Search, WrapText } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { setTurnView, type TurnView } from "../../store.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu, MenuItem } from "../../ui/Menu.tsx";
import styles from "./TurnTools.module.scss";

/** A tool's width in the row. */
const TOOL = 28;
/** The room the counts keep before any tool spills. */
const COUNTS = 96;

type Tool = {
  action: string;
  icon: ReactNode;
  label: string;
  on: boolean;
  /** Its words stay put, and a tick shows it is on. */
  ticks: boolean;
  disabled?: boolean;
  run: () => void;
};

/**
 * The turn's counts, then how its diffs are drawn: the filter, the file
 * list, fold all, side by side, wrapping, whitespace and copying the patch.
 * Narrow, the last tools spill into a menu.
 */
export function TurnTools(props: {
  view: TurnView;
  files: number;
  viewed: number;
  added: number;
  removed: number;
  filtering: boolean;
  /** Whether any listed file is unfolded. */
  anyOpen: boolean;
  /** Nothing is listed, so there is nothing to fold. */
  nothingListed: boolean;
  onFilter: () => void;
  onFoldAll: (expand: boolean) => void;
  /** The turn's whole patch, read at the click. */
  patch: () => string;
}) {
  const { view } = props;
  const row = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(Infinity);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const watch = new ResizeObserver(() => setWidth(el.clientWidth));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const tools: Tool[] = [
    { action: "filter-files", icon: <Search size={15} />, label: l10n.filterFiles, on: props.filtering, ticks: true, run: props.onFilter },
    {
      action: "toggle-file-list",
      icon: <List size={15} />,
      label: view.fileList ? l10n.hideFileList : l10n.showFileList,
      on: view.fileList,
      ticks: false,
      run: () => setTurnView({ fileList: !view.fileList }),
    },
    {
      action: "fold-all",
      icon: props.anyOpen ? <ChevronsDownUp size={15} /> : <ChevronsUpDown size={15} />,
      label: props.anyOpen ? l10n.collapseAllFiles : l10n.expandAllFiles,
      on: false,
      ticks: false,
      disabled: props.nothingListed,
      run: () => props.onFoldAll(!props.anyOpen),
    },
    {
      action: "toggle-split",
      icon: view.split ? <Columns2 size={15} /> : <Rows2 size={15} />,
      label: view.split ? l10n.unifiedView : l10n.sideBySideView,
      on: view.split,
      ticks: false,
      run: () => setTurnView({ split: !view.split }),
    },
    { action: "toggle-wrap", icon: <WrapText size={15} />, label: l10n.wrapLongLines, on: view.wrap, ticks: true, run: () => setTurnView({ wrap: !view.wrap }) },
    {
      action: "toggle-whitespace",
      icon: <Pilcrow size={15} />,
      label: l10n.hideWhitespaceChanges,
      on: view.hideWhitespace,
      ticks: true,
      run: () => setTurnView({ hideWhitespace: !view.hideWhitespace }),
    },
    {
      action: "copy-turn-patch",
      icon: copied ? <Check size={15} /> : <Copy size={15} />,
      label: l10n.copyTurnPatch,
      on: false,
      ticks: false,
      disabled: props.files === 0,
      run: () => void navigator.clipboard.writeText(props.patch()).then(() => setCopied(true)),
    },
  ];
  const room = Math.floor((width - COUNTS) / TOOL);
  // One slot goes to the more button once any tool spills.
  const inline = room >= tools.length ? tools.length : Math.max(0, Math.min(room - 1, tools.length));

  return (
    <div className={styles.tools} ref={row}>
      {/* The counts take the slack, so the tools sit at the far right. */}
      <div className={styles.counts} data-turn-counts>
        {props.files === 0 ? l10n.turnFileCount(0) : l10n.viewedOf(props.viewed, props.files)}
        {props.added + props.removed > 0 && (
          <>
            <span className={styles.added}>+{props.added}</span>
            <span className={styles.removed}>-{props.removed}</span>
          </>
        )}
      </div>
      {tools.slice(0, inline).map((tool) => (
        <IconButton key={tool.action} title={tool.label} aria-pressed={tool.on} disabled={tool.disabled} data-action={tool.action} onClick={tool.run}>
          {tool.icon}
        </IconButton>
      ))}
      {inline < tools.length && (
        <Menu
          right
          trigger={(open, toggle) => (
            <IconButton title={l10n.moreOptions} aria-haspopup="menu" aria-expanded={open} data-action="more-turn-tools" onClick={toggle}>
              <Ellipsis size={15} />
            </IconButton>
          )}
        >
          {(close) =>
            tools.slice(inline).map((tool) => (
              <MenuItem
                key={tool.action}
                icon={tool.icon}
                data-action={tool.action}
                disabled={tool.disabled}
                checked={tool.ticks ? tool.on : undefined}
                onClick={() => {
                  close();
                  tool.run();
                }}
              >
                {tool.label}
              </MenuItem>
            ))
          }
        </Menu>
      )}
    </div>
  );
}
