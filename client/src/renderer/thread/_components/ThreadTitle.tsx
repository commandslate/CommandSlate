// The open thread's title in its header: a chip under the pointer or focus,
// renamed in place on a click, and a right-click menu that renames it or
// names it again from its brief.
import { Loader2, Pencil, Sparkles } from "lucide-react";
import { useRef, useState } from "react";

import type { ThreadRecord } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { capsOf, regenerateThreadTitle, renameThread, useStore } from "../../store.ts";
import { cx } from "../../ui/cx.ts";
import { Field } from "../../ui/Field.tsx";
import { ContextMenu, MenuItem } from "../../ui/Menu.tsx";
import styles from "./ThreadTitle.module.scss";

const ICON = 14;

export function ThreadTitle(props: { thread: ThreadRecord; workspaceDir?: string }) {
  const { thread, workspaceDir } = props;
  const shown = thread.title || l10n.untitled;
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState("");
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const [busy, setBusy] = useState(false);
  // Enter or Escape ends the edit; the blur its field's removal may fire after must not save again.
  const ended = useRef(false);
  const canName = useStore((s) => capsOf(s, thread.id).includes("name1"));

  const startRename = () => {
    if (busy) return;
    ended.current = false;
    setDraft(thread.title ?? "");
    setRenaming(true);
  };
  const finish = (save: boolean) => {
    if (ended.current) return;
    ended.current = true;
    setRenaming(false);
    const title = draft.trim();
    if (save && title && title !== thread.title) void renameThread(thread.id, title, workspaceDir).catch(() => undefined);
  };
  const regenerate = () => {
    if (busy) return;
    setBusy(true);
    void regenerateThreadTitle(thread.id, workspaceDir).finally(() => setBusy(false));
  };

  if (renaming) {
    return (
      <Field
        autoFocus
        className={styles.field}
        value={draft}
        aria-label={l10n.threadTitleEdit}
        data-part="thread-title-field"
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(e) => {
          if (e.key === "Enter") finish(true);
          if (e.key === "Escape") (e.stopPropagation(), finish(false));
        }}
      />
    );
  }
  return (
    <>
      <button
        type="button"
        className={cx(styles.title, busy && styles.busy, menuAt && styles.open)}
        title={busy ? l10n.threadRegeneratingTitle : l10n.threadTitleEdit}
        aria-busy={busy || undefined}
        aria-haspopup="menu"
        data-part="thread-title"
        onClick={startRename}
        onContextMenu={(e) => (e.preventDefault(), setMenuAt({ x: e.clientX, y: e.clientY }))}
      >
        {busy && <Loader2 size={12} className={styles.spin} aria-hidden />}
        <span className={styles.text}>{shown}</span>
      </button>
      {menuAt && (
        <ContextMenu at={menuAt} onClose={() => setMenuAt(null)}>
          <MenuItem
            icon={<Sparkles size={ICON} />}
            data-action="regenerate-thread-title"
            disabled={busy || !canName}
            hint={l10n.threadRegenerateTitleHint}
            onClick={regenerate}
          >
            {l10n.threadRegenerateTitle}
          </MenuItem>
          <MenuItem icon={<Pencil size={ICON} />} data-action="rename-thread-title" disabled={busy} onClick={startRename}>
            {l10n.threadRenameTitle}
          </MenuItem>
        </ContextMenu>
      )}
    </>
  );
}
