import { History, MessageSquare, Code2, CircleStop } from "lucide-react";
import { useContext, useState } from "react";

import type { RewindPlanReply } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { Menu, MenuItem } from "../../ui/Menu.tsx";
import { needsWarning, RewindContext, type RewindMode } from "../_lib/rewind.ts";
import { RewindWarning } from "./RewindWarning.tsx";
import styles from "./RewindAction.module.scss";

/**
 * The Rewind action beside the operator's own message, and its menu: code
 * and conversation, conversation only, or code only, each to just before
 * the message. A code rewind that would overwrite files changed outside the
 * chat, or leave later commits in place, asks first.
 */
export function RewindAction(props: { turnId: string; checkpoint: boolean }) {
  const rewinding = useContext(RewindContext);
  const [asking, setAsking] = useState<{ plan: RewindPlanReply; mode: RewindMode } | null>(null);
  if (!rewinding) return null;

  const choose = async (mode: RewindMode) => {
    if (mode === "conversation") return void rewinding.run(props.turnId, mode);
    const plan = await rewinding.plan(props.turnId);
    if (!plan) return;
    if (plan.available && needsWarning(plan)) return setAsking({ plan, mode });
    await rewinding.run(props.turnId, mode);
  };

  return (
    <>
      <Menu
        up
        right
        trigger={(open, toggle) => (
          <button className={styles.action} title={l10n.rewind.tooltip} aria-label={l10n.rewind.tooltip} data-action="rewind" data-on={open || undefined} onClick={toggle}>
            <History size={13} />
          </button>
        )}
      >
        {(close) => (
          <div className={styles.menu}>
            <p className={styles.note}>{l10n.rewind.menuNote}</p>
            {rewinding.working ? (
              <>
                <p className={styles.note}>{l10n.rewind.turnRunning}</p>
                {rewinding.stop && (
                  <MenuItem icon={<CircleStop size={14} />} data-action="rewind-stop" onClick={() => (close(), rewinding.stop?.())}>
                    {l10n.rewind.stopTurn}
                  </MenuItem>
                )}
              </>
            ) : (
              <>
                <MenuItem
                  icon={<History size={14} />}
                  data-action="rewind-both"
                  disabled={!props.checkpoint}
                  hint={props.checkpoint ? l10n.rewind.codeAndConversationDetail : l10n.rewind.noCheckpoint}
                  onClick={() => (close(), void choose("both"))}
                >
                  {l10n.rewind.codeAndConversation}
                </MenuItem>
                <MenuItem icon={<MessageSquare size={14} />} data-action="rewind-conversation" hint={l10n.rewind.conversationOnlyDetail} onClick={() => (close(), void choose("conversation"))}>
                  {l10n.rewind.conversationOnly}
                </MenuItem>
                <MenuItem
                  icon={<Code2 size={14} />}
                  data-action="rewind-code"
                  disabled={!props.checkpoint}
                  hint={props.checkpoint ? l10n.rewind.codeOnlyDetail : l10n.rewind.noCheckpoint}
                  onClick={() => (close(), void choose("code"))}
                >
                  {l10n.rewind.codeOnly}
                </MenuItem>
              </>
            )}
          </div>
        )}
      </Menu>
      {asking && (
        <RewindWarning
          plan={asking.plan}
          onConfirm={() => rewinding.run(props.turnId, asking.mode)}
          onClose={() => setAsking(null)}
        />
      )}
    </>
  );
}
