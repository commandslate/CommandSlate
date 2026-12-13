// A teammate waiting in another space, in the Needs you strip: its face, its
// name, its space and its light. A click opens it (and its space first), a
// right-click opens its menu, which acts on that space, and a drag out of the
// window pops it out.
import { ExternalLink, MessageSquare, Pencil, Square, Trash2, Undo2 } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { Teammate } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import {
  CAPABILITIES,
  editTeammate,
  openSpaceTeammate,
  popOutTeammate,
  putBackTeammate,
  selectTeammate,
  stopTeammate,
  teammatePopped,
  useStore,
  type Workspace,
} from "../../store.ts";
import { Face } from "../../team/_components/Face.tsx";
import { RemoveTeammate } from "../../team/_components/RemoveTeammate.tsx";
import { roleWords } from "../../team/_lib/draft.ts";
import { Dot, type DotState } from "../../ui/Dot.tsx";
import { HoverCard } from "../../ui/HoverCard.tsx";
import { ContextMenu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { WorkspaceTile } from "../../workspaces/_components/WorkspaceTile.tsx";
import { useDragOut } from "../useDragOut.ts";
import styles from "./SpaceRow.module.scss";

const ICON = 14;
/** A teammate's light, by its state. */
const TEAMMATE_LIGHT: Record<string, DotState> = { working: "working", needsYou: "waiting", error: "error", newReply: "done" };
/** What a teammate row carries in a drag; nothing in the list takes it, so only letting go outside the window acts. */
const TEAMMATE_DRAG = "application/x-cs-teammate";

/** Which space a row is in, and whether that space is the one on screen. */
type Where = { workspaceDir: string; onScreen: boolean };

/** In the Needs you strip, the space a row is in: its tile and name, small. */
function SpaceTag(props: { workspace: Workspace }) {
  return (
    <span className={styles.tag} title={props.workspace.label}>
      <WorkspaceTile workspace={props.workspace} size={12} />
      <span className={styles.tagName}>{props.workspace.label}</span>
    </span>
  );
}

function Row(props: {
  mark: ReactNode;
  name: string;
  light?: DotState;
  popped?: boolean;
  current: boolean;
  tag?: Workspace;
  data: Record<string, string>;
  onOpen: (e: React.MouseEvent | React.KeyboardEvent) => void;
  onMenu: (at: { x: number; y: number }) => void;
  drag: { start: (e: React.DragEvent) => void; end: (e: React.DragEvent) => void };
}) {
  return (
    <div
      className={styles.row}
      role="button"
      tabIndex={0}
      aria-current={props.current}
      {...props.data}
      draggable
      onDragStart={props.drag.start}
      onDragEnd={props.drag.end}
      onClick={props.onOpen}
      onKeyDown={(e) => e.key === "Enter" && props.onOpen(e)}
      onContextMenu={(e) => (e.preventDefault(), props.onMenu({ x: e.clientX, y: e.clientY }))}
    >
      <span className={styles.mark}>{props.mark}</span>
      <span className={styles.name}>{props.name}</span>
      {props.popped && <ExternalLink size={11} className={styles.pin} aria-label={l10n.threadPoppedOutTitle} />}
      {props.tag && <SpaceTag workspace={props.tag} />}
      {props.light === "waiting" ? <i className={styles.needsYou} title={l10n.rowStatusWaiting} data-row-needs-you /> : props.light && <Dot state={props.light} />}
    </div>
  );
}

/** A teammate's hover card: its name, what it is doing, and its role. */
function TeammateCard(props: { mate: Teammate }) {
  const { mate } = props;
  const role = mate.role ? roleWords(mate.role).name : undefined;
  return (
    <div className={styles.card}>
      <div className={styles.cardName}>{mate.name}</div>
      {mate.caption && <div className={styles.cardLine}>{mate.caption}</div>}
      {role && <div className={styles.cardRole}>{role}</div>}
    </div>
  );
}

/** A teammate in the Needs you strip, in any space. */
export function SpaceTeammateRow(props: Where & { mate: Teammate; current: boolean; tag?: Workspace; onOpen?: () => void }) {
  const { mate, workspaceDir, onScreen } = props;
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [removing, setRemoving] = useState(false);
  const popped = useStore((s) => teammatePopped(s, mate.id));
  const canWrite = useStore((s) => s.status?.capabilities?.includes("teamw1") ?? false);
  const dragOut = useDragOut({ teammate: mate.id, workspaceDir });
  // [onOpen] first, so the list can open out where the teammate lands (its space, its team) before it shows.
  const open = () => (props.onOpen?.(), onScreen ? selectTeammate(mate.id) : openSpaceTeammate(workspaceDir, mate.id));
  const m = l10n.teammateMenu;
  return (
    <>
      <HoverCard card={() => <TeammateCard mate={mate} />} disabled={menuAt !== null} width={240}>
        <Row
          mark={<Face face={mate.face} hue={mate.hue} size={14} id={mate.id} />}
          name={mate.name}
          light={TEAMMATE_LIGHT[mate.state]}
          popped={popped}
          current={props.current}
          tag={props.tag}
          data={{ "data-teammate": mate.id }}
          onOpen={open}
          onMenu={setMenuAt}
          drag={{
            start: (e) => {
              e.dataTransfer.setData(TEAMMATE_DRAG, mate.id);
              e.dataTransfer.effectAllowed = "move";
              dragOut.start(e);
            },
            // Let go outside the window, the teammate pops out into a window of its own, under the pointer.
            end: dragOut.end,
          }}
        />
      </HoverCard>
      {menuAt && (
        <ContextMenu at={menuAt} onClose={() => setMenuAt(null)} data-panel="teammate-menu">
          {!props.current && (
            <MenuItem icon={<MessageSquare size={ICON} />} data-action="open-teammate" onClick={open}>
              {m.open}
            </MenuItem>
          )}
          {mate.state === "working" && (
            <MenuItem icon={<Square size={ICON} />} data-action="stop-teammate" onClick={() => void stopTeammate(mate.id, workspaceDir).catch(() => undefined)}>
              {m.stop}
            </MenuItem>
          )}
          {CAPABILITIES.windows && (
            <MenuItem
              icon={popped ? <Undo2 size={ICON} /> : <ExternalLink size={ICON} />}
              data-action={popped ? "put-back" : "pop-out"}
              onClick={() => (popped ? putBackTeammate(mate.id) : popOutTeammate(mate.id, workspaceDir))}
            >
              {popped ? l10n.threadPutBack : l10n.threadPopOut}
            </MenuItem>
          )}
          {canWrite && (
            <>
              <MenuSeparator />
              {/* The form opens in the Team page, on this teammate, its space opened first; a popped one is edited in its own window. */}
              <MenuItem
                icon={<Pencil size={ICON} />}
                data-action="edit-teammate"
                disabled={popped}
                onClick={() => {
                  open();
                  void editTeammate();
                }}
              >
                {m.edit}
              </MenuItem>
              <MenuItem icon={<Trash2 size={ICON} />} danger data-action="remove-teammate" onClick={() => setRemoving(true)}>
                {m.remove}
              </MenuItem>
            </>
          )}
        </ContextMenu>
      )}
      {removing && <RemoveTeammate name={mate.name} teammateId={mate.id} workspaceDir={workspaceDir} onClose={() => setRemoving(false)} />}
    </>
  );
}
