// Space focus's strip: while "Only this space" holds, every space waits here,
// just under the Archive, as a row of chips in the list's order. The focused
// one is marked; the others show their working light and what waits on the
// operator in them, so nothing urgent is hidden in silence. A click (or
// Cmd+Left / Cmd+Right, in the Sidebar) moves space focus; a right-click gives
// the space's usual menu. Leave space focus, at the strip's end, brings every
// space back to the list as it was.
import { ChevronsUpDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { l10n } from "../../l10n.ts";
import type { Workspace } from "../../store.ts";
import { Dot } from "../../ui/Dot.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { WorkspaceTile } from "../../workspaces/_components/WorkspaceTile.tsx";
import { SpaceContextMenu, type SpaceActions } from "./SpaceHead.tsx";
import styles from "./SpaceFocusFold.module.scss";

/** A space in the strip, as its chip draws it. */
export type FocusSpace = { workspace: Workspace; waiting: number; working: boolean; actions: SpaceActions };

export function SpaceFocusFold(props: {
  /** Every space, in the list's order. */
  spaces: FocusSpace[];
  /** The focused space's dir. */
  focus: string;
  /** Moves space focus to [dir]. */
  onFocus: (dir: string) => void;
  /** Ends space focus. */
  onLeave: () => void;
}) {
  const [menu, setMenu] = useState<{ space: FocusSpace; at: { x: number; y: number } } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  // The focused chip stays in view as Cmd+arrow walks past the strip's edge.
  useEffect(() => {
    list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [props.focus]);
  return (
    <section className={styles.fold} data-space-focus-fold>
      <div className={styles.list} ref={list} data-list="focus-spaces">
        {props.spaces.map((space) => {
          const dir = space.workspace.workspaceDir;
          const current = dir === props.focus;
          return (
            <button
              key={dir}
              className={styles.chip}
              aria-current={current || undefined}
              title={current ? space.workspace.label : l10n.spaceFocus.focusOn(space.workspace.label)}
              data-focus-space={space.workspace.name}
              data-menu={menu?.space.workspace.workspaceDir === dir ? "" : undefined}
              onClick={() => !current && props.onFocus(dir)}
              onContextMenu={(e) => (e.preventDefault(), setMenu({ space, at: { x: e.clientX, y: e.clientY } }))}
            >
              <WorkspaceTile workspace={space.workspace} size={14} />
              <span className={styles.label}>{space.workspace.label}</span>
              {space.working && !current && <Dot state="working" />}
              {space.waiting > 0 && !current && (
                <span className={styles.waiting} title={l10n.spaceWaiting(space.waiting)} data-space-waiting={space.waiting}>
                  {space.waiting}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <IconButton className={styles.leave} title={l10n.spaceFocus.leave} data-action="leave-space-focus" onClick={props.onLeave}>
        <ChevronsUpDown size={13} />
      </IconButton>
      {menu && <SpaceContextMenu workspace={menu.space.workspace} actions={menu.space.actions} at={menu.at} onClose={() => setMenu(null)} />}
    </section>
  );
}
