import { Check, CornerUpLeft, MessagesSquare, Plus, Trash2 } from "lucide-react";

import type { SideChat } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu, MenuItem } from "../../ui/Menu.tsx";
import { answered } from "../_lib/sideChats.ts";
import styles from "./SideHead.module.scss";

const ICON = 14;

/**
 * The panel's strip: which side chat is on show, picked from the thread's
 * others, with a new one beside it; then what the one on show can do:
 * bring its outcome into the thread, or be deleted.
 */
export function SideHead(props: {
  chats: SideChat[];
  shown: SideChat | null;
  onPick: (sideChatId: string) => void;
  onNew: () => void;
  onBring: (full: boolean) => void;
  onRemove: () => void;
}) {
  const { chats, shown } = props;
  const count = shown ? answered(shown) : 0;
  return (
    <div className={styles.head} data-part="side-head">
      <Menu
        trigger={(open, toggle) => (
          <button className={styles.pick} aria-label={l10n.side.pick} aria-haspopup="menu" aria-expanded={open} disabled={chats.length === 0} data-action="pick-side-chat" onClick={toggle}>
            <MessagesSquare size={ICON} className={styles.mark} />
            <span className={styles.title}>{shown?.title || l10n.side.untitled}</span>
            {shown?.broughtAt && (
              <span className={styles.brought} title={l10n.side.brought}>
                <Check size={12} />
              </span>
            )}
          </button>
        )}
      >
        {(close) =>
          chats.map((chat) => (
            <MenuItem key={chat.id} checked={chat.id === shown?.id} hint={l10n.side.count(chat.exchanges.length)} data-action="show-side-chat" onClick={() => (close(), props.onPick(chat.id))}>
              {chat.title || l10n.side.untitled}
            </MenuItem>
          ))
        }
      </Menu>
      <IconButton title={l10n.side.newChat} aria-label={l10n.side.newChat} data-action="new-side-chat" disabled={!shown} onClick={props.onNew}>
        <Plus size={ICON} />
      </IconButton>
      <span className={styles.grow} />
      {shown && (
        <div className={styles.actions}>
          <Menu
            right
            trigger={(open, toggle) => (
              <Button variant="subtle" aria-haspopup="menu" aria-expanded={open} disabled={count === 0} data-action="bring-side-chat" onClick={toggle}>
                <CornerUpLeft size={13} />
                {l10n.side.bring}
              </Button>
            )}
          >
            {(close) => (
              <div className={styles.menu}>
                <p className={styles.note}>{l10n.side.bringNote}</p>
                <MenuItem data-action="bring-side-last" hint={l10n.side.bringLastDetail} onClick={() => (close(), props.onBring(false))}>
                  {l10n.side.bringLast}
                </MenuItem>
                <MenuItem data-action="bring-side-all" hint={l10n.side.bringAllDetail} disabled={count < 2} onClick={() => (close(), props.onBring(true))}>
                  {l10n.side.bringAll(count)}
                </MenuItem>
              </div>
            )}
          </Menu>
          <IconButton title={l10n.side.remove} aria-label={l10n.side.remove} data-action="remove-side-chat" onClick={props.onRemove}>
            <Trash2 size={ICON} />
          </IconButton>
        </div>
      )}
    </div>
  );
}
