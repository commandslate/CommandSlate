// Space focus's fold: while "Only this space" holds, the other spaces leave the
// list and wait here, just under the Archive, styled as its fold. Its bar says
// how many there are and what waits on the operator in them, so nothing urgent
// is hidden in silence. Open, it lists them as compact rows (tile, name,
// working light, waiting count): a click moves space focus to that space, a
// right-click gives its usual menu. Leave space focus, on the bar and under the
// rows, brings every space back to the list as it was.
import { ChevronDown, ChevronsUpDown, Layers } from "lucide-react";
import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { useStore, type Workspace } from "../../store.ts";
import { Count } from "../../ui/Count.tsx";
import { Dot } from "../../ui/Dot.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Splitter } from "../../ui/Splitter.tsx";
import { Spacer } from "../../ui/Text.tsx";
import { WorkspaceTile } from "../../workspaces/_components/WorkspaceTile.tsx";
import { SpaceContextMenu, type SpaceActions } from "./SpaceHead.tsx";
import styles from "./SpaceFocusFold.module.scss";

/** A space hidden by space focus, as its row draws it. */
export type HiddenSpace = { workspace: Workspace; waiting: number; working: boolean; actions: SpaceActions };

export function SpaceFocusFold(props: {
  /** The hidden spaces, in the list's order. */
  spaces: HiddenSpace[];
  open: boolean;
  onToggle: () => void;
  /** Moves space focus to [dir], swapping it with the focused space. */
  onFocus: (dir: string) => void;
  /** Ends space focus. */
  onLeave: () => void;
}) {
  const [menu, setMenu] = useState<{ space: HiddenSpace; at: { x: number; y: number } } | null>(null);
  const waiting = props.spaces.reduce((n, s) => n + s.waiting, 0);
  const open = props.open && props.spaces.length > 0;
  const height = useStore((s) => s.sizes.spaceFocus);
  return (
    <section className={styles.fold} data-space-focus-fold data-open={open || undefined}>
      {open && <Splitter panel="spaceFocus" axis="y" grows={-1} label={l10n.spaceFocus.resize} />}
      <div className={styles.head}>
        <button className={styles.bar} aria-expanded={open} title={open ? l10n.spaceFocus.hide : l10n.spaceFocus.show} data-action="space-focus-fold" onClick={props.onToggle}>
          <Layers size={14} />
          <span className={styles.name}>{l10n.spaceFocus.others(props.spaces.length)}</span>
          {waiting > 0 ? (
            <span className={styles.waiting} title={l10n.spaceFocus.waiting(waiting)} data-space-focus-waiting={waiting}>
              {waiting}
            </span>
          ) : (
            <Count value={props.spaces.length} />
          )}
          <Spacer />
          <ChevronDown className={styles.chevron} size={14} />
        </button>
        <IconButton className={styles.leave} title={l10n.spaceFocus.leave} data-action="leave-space-focus" onClick={props.onLeave}>
          <ChevronsUpDown size={13} />
        </IconButton>
      </div>
      {open && (
        <div className={styles.body}>
          {/* A cap, not a height: a short list does not pad itself out to the dragged size. */}
          <div className={styles.list} data-list="hidden-spaces" style={{ maxBlockSize: height }}>
            {props.spaces.map((space) => (
              <button
                key={space.workspace.workspaceDir}
                className={styles.row}
                title={l10n.spaceFocus.focusOn(space.workspace.label)}
                data-hidden-space={space.workspace.name}
                data-menu={menu?.space.workspace.workspaceDir === space.workspace.workspaceDir ? "" : undefined}
                onClick={() => props.onFocus(space.workspace.workspaceDir)}
                onContextMenu={(e) => (e.preventDefault(), setMenu({ space, at: { x: e.clientX, y: e.clientY } }))}
              >
                <WorkspaceTile workspace={space.workspace} size={16} />
                <span className={styles.label}>{space.workspace.label}</span>
                {space.working && <Dot state="working" />}
                {space.waiting > 0 && (
                  <span className={styles.waiting} title={l10n.spaceWaiting(space.waiting)} data-space-waiting={space.waiting}>
                    {space.waiting}
                  </span>
                )}
              </button>
            ))}
          </div>
          <button className={`${styles.row} ${styles.leaveAll}`} data-action="leave-space-focus" onClick={props.onLeave}>
            <ChevronsUpDown size={16} />
            <span className={styles.label}>{l10n.spaceFocus.leave}</span>
          </button>
        </div>
      )}
      {menu && <SpaceContextMenu workspace={menu.space.workspace} actions={menu.space.actions} at={menu.at} onClose={() => setMenu(null)} />}
    </section>
  );
}
