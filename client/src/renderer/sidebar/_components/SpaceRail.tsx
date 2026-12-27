// The space rail: the sidebar's left edge, a column of tiles that says which
// space the list beside it shows. Threads (no project) comes first, then every
// space in the operator's order, then New project (a name in a small box), with Settings at the foot, under the update arrow while an update waits. A tall pill marks the one
// on screen; each shows its working light and, unless it is on screen, what waits on the
// operator there. A right-click gives a space's menu, a drag reorders the
// spaces, and a thread let go on a tile moves there.
import { MessageSquare, Plus, Settings } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { UpdateArrow } from "../../shell/_components/UpdateArrow.tsx";
import type { Workspace } from "../../store.ts";
import { SurfaceMark } from "../../ui/SurfaceMark.tsx";
import { Dot } from "../../ui/Dot.tsx";
import { Menu } from "../../ui/Menu.tsx";
import { NewProjectBox } from "../../workspaces/NewProject.tsx";
import { WorkspaceTile } from "../../workspaces/_components/WorkspaceTile.tsx";
import { MoveDrop, type MoveDrag } from "./MoveDrop.tsx";
import { SpaceContextMenu, type SpaceActions } from "./SpaceHead.tsx";
import styles from "./SpaceRail.module.scss";

/** A space's tile dragged to another place in the rail. */
const SPACE_DRAG = "application/x-cs-space";

/** A space as its tile draws it. */
export type RailSpace = { workspace: Workspace; waiting: number; working: boolean; actions: SpaceActions };

export function SpaceRail(props: {
  /** Every space, in the operator's order. */
  spaces: RailSpace[];
  /** The space on screen's dir, if any. */
  current: string | undefined;
  /** Opens the space at [dir]. */
  onOpen: (dir: string) => void;
  /** The Threads tile (home1); absent on an engine without it. Its dir is unset until the first thread with no project. */
  threads?: { dir: string | undefined; current: boolean; waiting: number; working: boolean; onOpen: () => void };
  /** [moved] let go just before [target], or just after it. */
  onReorder: (moved: string, target: string, after: boolean) => void;
  onSettings: () => void;
  /** Opens Insights; absent where the engine has none. */
  onInsights?: () => void;
  /** The thread being dragged, why it cannot move, and what moves it to the tile at [to]; no [to] is Threads. */
  moving: MoveDrag | null;
  refusal: string | null;
  onMove: (drag: MoveDrag, to: string | undefined) => void;
}) {
  const { threads } = props;
  const [menu, setMenu] = useState<{ space: RailSpace; at: { x: number; y: number } } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ dir: string; after: boolean } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  // The space on screen stays in view when it is opened from elsewhere, or by a key.
  useEffect(() => {
    list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  }, [props.current]);

  /** Where the dragged space would land: before the first tile whose middle is under the pointer, else after the last. */
  const landing = (e: DragEvent): { dir: string; after: boolean } | null => {
    if (!dragging || !e.dataTransfer.types.includes(SPACE_DRAG)) return null;
    const tiles = [...(list.current?.querySelectorAll<HTMLElement>("[data-rail-dir]") ?? [])];
    const under = tiles.find((tile) => {
      const box = tile.getBoundingClientRect();
      return e.clientY < box.top + box.height / 2;
    });
    const dir = (under ?? tiles.at(-1))?.dataset.railDir;
    return dir ? { dir, after: !under } : null;
  };
  const endDrag = () => (setDragging(null), setDrop(null));

  return (
    <nav className={styles.rail} aria-label={l10n.spaceRail.label} data-space-rail>
      <div
        className={styles.list}
        ref={list}
        onDragOver={(e) => {
          const to = landing(e);
          if (!to) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          if (drop?.dir !== to.dir || drop.after !== to.after) setDrop(to);
        }}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDrop(null)}
        onDrop={(e) => {
          const to = landing(e);
          if (!to || !dragging) return;
          e.preventDefault();
          props.onReorder(dragging, to.dir, to.after);
          endDrag();
        }}
      >
        {threads && (
          <MoveDrop to={threads.dir ?? ""} name={l10n.projectless.heading} moving={props.moving} refusal={props.refusal} onMove={(drag) => props.onMove(drag, undefined)} className={styles.slot}>
            <Tile label={l10n.projectless.heading} current={threads.current} waiting={threads.waiting} working={threads.working} onOpen={threads.onOpen} action="rail-threads">
              <MessageSquare size={20} />
            </Tile>
          </MoveDrop>
        )}
        {threads && props.spaces.length > 0 && <hr className={styles.rule} />}
        {props.spaces.map((space) => {
          const dir = space.workspace.workspaceDir;
          return (
            <MoveDrop key={dir} to={dir} name={space.workspace.label} moving={props.moving} refusal={props.refusal} onMove={(drag) => props.onMove(drag, dir)} className={styles.slot}>
              <div
                className={styles.space}
                data-rail-dir={dir}
                data-rail-space={space.workspace.name}
                data-drop={drop?.dir === dir && dragging !== dir ? (drop.after ? "after" : "before") : undefined}
                data-menu={menu?.space.workspace.workspaceDir === dir ? "" : undefined}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(SPACE_DRAG, dir);
                  e.dataTransfer.effectAllowed = "move";
                  setDragging(dir);
                }}
                onDragEnd={endDrag}
                onContextMenu={(e) => (e.preventDefault(), setMenu({ space, at: { x: e.clientX, y: e.clientY } }))}
              >
                <Tile label={space.workspace.label} current={dir === props.current} waiting={space.waiting} working={space.working} onOpen={() => props.onOpen(dir)} action="rail-space">
                  <WorkspaceTile workspace={space.workspace} size={40} />
                </Tile>
              </div>
            </MoveDrop>
          );
        })}
        <div className={styles.slot}>
          <Menu
            bare
            trigger={(open, toggle) => (
              <button className={styles.add} title={l10n.newWorkspace} aria-label={l10n.newWorkspace} aria-haspopup="dialog" aria-expanded={open} data-action="new-space" onClick={toggle}>
                <Plus size={20} />
              </button>
            )}
          >
            {(close) => <NewProjectBox onMade={close} />}
          </Menu>
        </div>
      </div>
      <div className={styles.foot}>
        <UpdateArrow />
        {props.onInsights && (
          <button className={styles.add} title={l10n.insights.title} aria-label={l10n.insights.title} aria-haspopup="dialog" data-action="insights" onClick={props.onInsights}>
            <SurfaceMark surface="insights" size={20} />
          </button>
        )}
        <button className={styles.add} title={l10n.settings} aria-label={l10n.settings} data-action="settings" onClick={props.onSettings}>
          <Settings size={20} />
        </button>
      </div>
      {menu && <SpaceContextMenu workspace={menu.space.workspace} actions={menu.space.actions} at={menu.at} onClose={() => setMenu(null)} />}
    </nav>
  );
}

/** One tile: its picture, its working light, and what waits there while it is not the one on screen. */
function Tile(props: { label: string; current: boolean; waiting: number; working: boolean; onOpen: () => void; action: string; children: ReactNode }) {
  const waiting = props.current ? 0 : props.waiting;
  const name = waiting > 0 ? l10n.spaceRail.waiting(props.label, waiting) : props.label;
  return (
    <button
      className={styles.tile}
      title={name}
      aria-label={name}
      aria-current={props.current || undefined}
      data-action={props.action}
      // The rail is browsed, so over the view a pick here leaves the list open.
      data-flyover-stay=""
      onClick={() => !props.current && props.onOpen()}
    >
      {props.children}
      {props.working && (
        <span className={styles.light}>
          <Dot state="working" />
        </span>
      )}
      {waiting > 0 && (
        <span className={styles.waiting} data-space-waiting={waiting}>
          {waiting}
        </span>
      )}
    </button>
  );
}
