import { ChevronDown, FolderGit2, GitBranch } from "lucide-react";

import { l10n } from "../../l10n.ts";
import type { CheckoutMode } from "../../store.ts";
import { Menu, MenuItem } from "../../ui/Menu.tsx";
import styles from "./CheckoutPicker.module.scss";

const MODES: CheckoutMode[] = ["worktree", "local"];

function ModeIcon(props: { mode: CheckoutMode }) {
  return props.mode === "worktree" ? <GitBranch size={13} /> : <FolderGit2 size={13} />;
}

/**
 * Whether the new thread gets a worktree of each repo it starts in, picked
 * or tagged, or works in the main checkout where it is. Worktree is the default.
 */
export function CheckoutPicker(props: { mode: CheckoutMode; onChange: (mode: CheckoutMode) => void }) {
  return (
    <Menu
      trigger={(expanded, toggle) => (
        <button
          className={styles.chip}
          aria-expanded={expanded}
          title={l10n.ideaPickCheckout}
          data-action="checkout"
          data-mode={props.mode}
          onClick={toggle}
        >
          <ModeIcon mode={props.mode} />
          {l10n.checkout[props.mode]}
          <ChevronDown size={13} />
        </button>
      )}
    >
      {(close) =>
        MODES.map((mode) => (
          <MenuItem key={mode} icon={<ModeIcon mode={mode} />} checked={mode === props.mode} hint={l10n.checkoutWhy[mode]} onClick={() => (props.onChange(mode), close())}>
            {l10n.checkout[mode]}
          </MenuItem>
        ))
      }
    </Menu>
  );
}
