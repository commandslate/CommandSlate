import { BrushCleaning, ExternalLink, MessageSquare, Pencil, Square, Trash2, Undo2 } from "lucide-react";
import { useState, type CSSProperties } from "react";

import type { Teammate } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import { anyWaking, notSent } from "../chat/_lib/pendingSends.ts";
import { CAPABILITIES, editTeammate, openSpaceTeammate, popOutTeammate, putBackTeammate, selectTeammate, sendKey, stopTeammate, teammatePopped, useStore } from "../store.ts";
import { Face } from "../team/_components/Face.tsx";
import { RemoveTeammate } from "../team/_components/RemoveTeammate.tsx";
import { roleWords } from "../team/_lib/draft.ts";
import { hueColour } from "../team/_lib/face.ts";
import { ProviderLogo } from "../providers/ProviderLogo.tsx";
import { effortName, modelName, useProvider } from "../providers/providers.ts";
import { cx } from "../ui/cx.ts";
import { Dot, type DotState } from "../ui/Dot.tsx";
import { ContextMenu, MenuItem, MenuSeparator } from "../ui/Menu.tsx";
import { usePluginMenuItems } from "../plugins/_components/PluginMenuItems.tsx";
import { mateWaits } from "./rowStatus.ts";
import { useDragOut } from "./useDragOut.ts";
import styles from "./TeammateRow.module.scss";

/** The light at a row's end. Needs you has its own filled dot, and working only its caption's shimmer, so each row has one signal. */
const LIGHT: Record<string, DotState> = { error: "error", newReply: "done" };

/** A face the height of the row's two lines, so a bot stands as tall as a thread. */
const FACE_SIZE = 28;
const ICON = 14;
/** What a teammate row carries in a drag: let go on another teammate it moves there, outside the window it pops out. */
const TEAMMATE_DRAG = "application/x-cs-teammate";

/**
 * A teammate in the list: its face, its name, what it is doing, and its light. [onDrag] hears its drag start and end.
 * [closeIdle] counts the idle threads it started (spaceList's idleThreads) and asks to close them; disabled at none.
 * With [workspaceDir] it is another space's: a click opens that space first, and its menu only opens it, for the
 * rest acts on the space on screen.
 */
export function TeammateRow(props: {
  mate: Teammate;
  current: boolean;
  onDrag?: (id: string | null) => void;
  foldable?: boolean;
  closeIdle?: { count: number; run: () => void };
  workspaceDir?: string;
}) {
  const { mate, workspaceDir } = props;
  const away = workspaceDir !== undefined;
  const open = () => (workspaceDir ? openSpaceTeammate(workspaceDir, mate.id) : selectTeammate(mate.id));
  const light = LIGHT[mate.state];
  const popped = useStore((s) => teammatePopped(s, mate.id));
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [removing, setRemoving] = useState(false);
  const pluginItems = usePluginMenuItems("teammate", menuAt ? { kind: "teammate", id: mate.id, name: mate.name } : null);
  const canWrite = useStore((s) => s.status?.capabilities?.includes("teamw1") ?? false);
  const dragOut = useDragOut({ teammate: mate.id, workspaceDir });
  const roleName = mate.role ? roleWords(mate.role).name : undefined;
  // The model it runs on, the agent's default when none is picked; the agent's name joins it in the tooltip.
  const provider = useProvider(mate.provider);
  const shownModel = mate.model || provider?.defaultModel;
  const modelWords = mate.provider ? (shownModel ? modelName(provider, shownModel) : (provider?.name ?? mate.provider)) : "";
  const modelTitle = [provider?.name ?? mate.provider, shownModel && modelName(provider, shownModel), mate.effort && effortName(mate.effort)].filter(Boolean).join(" · ");
  // The chat's words: a send waiting on its start, or one that did not go, before the caption.
  const word = useStore((s) => {
    const pending = s.pending[sendKey("teammate", mate.id)];
    return notSent(pending) ? l10n.wake.notSent : anyWaking(pending) ? l10n.wake.waking : undefined;
  });
  return (
    <>
      <button
        className={styles.row}
        aria-current={props.current}
        data-teammate={mate.id}
        data-popped={popped || undefined}
        // Room at its end for the fold of its threads, which stands over it.
        data-foldable={props.foldable || undefined}
        data-tone={mateWaits(mate) ? "needsYou" : undefined}
        onClick={open}
        onContextMenu={(e) => (e.preventDefault(), setMenuAt({ x: e.clientX, y: e.clientY }))}
        draggable
        onDragStart={(e) => {
          // Only the space on screen's bots reorder; another's still pops out when let go outside the window.
          if (!away) e.dataTransfer.setData(TEAMMATE_DRAG, mate.id);
          e.dataTransfer.effectAllowed = "move";
          dragOut.start(e);
          props.onDrag?.(mate.id);
        }}
        // Let go outside the window, the teammate pops out into a window of its own, under the pointer.
        onDragEnd={(e) => {
          props.onDrag?.(null);
          dragOut.end(e);
        }}
      >
        <Face face={mate.face} hue={mate.hue} size={FACE_SIZE} state={mate.state} activity={mate.activity} id={mate.id} />
        <span className={styles.words}>
          <div className={styles.head}>
            <span className={styles.name}>{mate.name}</span>
            {roleName && (
              <span className={styles.roleTag} style={{ "--mate": hueColour(mate.hue) } as CSSProperties} data-row-role>
                {roleName}
              </span>
            )}
          </div>
          <div className={styles.line}>
            <span className={cx(styles.role, mate.state === "working" && !word && styles.busy)} data-wake={word ? "" : undefined}>
              {word ?? mate.caption}
            </span>
            {modelWords && (
              <span className={styles.model} title={modelTitle} data-row-model>
                <ProviderLogo id={mate.provider} size={11} />
                {modelWords}
              </span>
            )}
          </div>
        </span>
        {popped && <ExternalLink size={14} className={styles.popped} aria-label={l10n.teammatePoppedOutTitle(mate.name)} />}
        {mateWaits(mate) ? (
          <i className={styles.needsYou} title={mate.homeWaiting ? l10n.home.waiting(mate.homeWaiting) : l10n.rowStatusWaiting} data-row-needs-you />
        ) : mate.state === "working" ? (
          <i className={styles.pulse} data-row-busy />
        ) : (
          light && <Dot state={light} />
        )}
      </button>
      {menuAt && (
        <ContextMenu at={menuAt} onClose={() => setMenuAt(null)} data-panel="teammate-menu">
          {!props.current && (
            <MenuItem icon={<MessageSquare size={ICON} />} data-action="open-teammate" onClick={open}>
              {l10n.teammateMenu.open}
            </MenuItem>
          )}
          {!away && mate.state === "working" && (
            <MenuItem icon={<Square size={ICON} />} data-action="stop-teammate" onClick={() => void stopTeammate(mate.id)}>
              {l10n.teammateMenu.stop}
            </MenuItem>
          )}
          {!away && CAPABILITIES.windows && (
            <MenuItem
              icon={popped ? <Undo2 size={ICON} /> : <ExternalLink size={ICON} />}
              data-action={popped ? "put-back" : "pop-out"}
              onClick={() => (popped ? putBackTeammate(mate.id) : popOutTeammate(mate.id))}
            >
              {popped ? l10n.threadPutBack : l10n.threadPopOut}
            </MenuItem>
          )}
          {props.closeIdle && (
            <MenuItem
              icon={<BrushCleaning size={ICON} />}
              data-action="close-idle-threads"
              disabled={props.closeIdle.count === 0}
              hint={props.closeIdle.count === 0 ? l10n.spaceMenu.closeIdleNone : undefined}
              onClick={props.closeIdle.run}
            >
              {l10n.spaceMenu.closeIdle(props.closeIdle.count)}
            </MenuItem>
          )}
          {!away && canWrite && (
            <>
              <MenuSeparator />
              {/* The form opens in the Team page, on this teammate; a popped one is edited in its own window. */}
              <MenuItem
                icon={<Pencil size={ICON} />}
                data-action="edit-teammate"
                disabled={popped}
                onClick={() => {
                  selectTeammate(mate.id);
                  void editTeammate();
                }}
              >
                {l10n.teammateMenu.edit}
              </MenuItem>
              <MenuItem icon={<Trash2 size={ICON} />} danger data-action="remove-teammate" onClick={() => setRemoving(true)}>
                {l10n.teammateMenu.remove}
              </MenuItem>
            </>
          )}
          {pluginItems}
        </ContextMenu>
      )}
      {removing && <RemoveTeammate name={mate.name} teammateId={mate.id} onClose={() => setRemoving(false)} />}
    </>
  );
}
