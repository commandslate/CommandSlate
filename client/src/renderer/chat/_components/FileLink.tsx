// A file named in a reply, made clickable: it opens in the Explorer at the
// line it names, or its folder shows in the tree.
import { useContext, useState, type MouseEvent, type ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { openChatFile } from "../../store.ts";
import { FileTypeMark } from "../../ui/FileTypeMark.tsx";
import { ContextMenu, MenuItem } from "../../ui/Menu.tsx";
import { fileTarget, usePluginMenuItems } from "../../plugins/_components/PluginMenuItems.tsx";
import { FileLinks, useFileFound } from "../_lib/fileLinks.ts";
import type { FileRef } from "../_lib/fileRef.ts";
import styles from "./FileLink.module.scss";

function useOpen(file: FileRef | null) {
  const [missing, setMissing] = useState(false);
  const open = () => {
    if (!file) return setMissing(true);
    void openChatFile(file.path, file.line).then(
      (found) => setMissing(!found),
      () => setMissing(true),
    );
  };
  return { missing, open };
}

/**
 * A right click on a file named in a reply: open it, or copy the path as
 * written. Kept from the message's own menu, which it sits in.
 */
function useLinkMenu(file: FileRef | null, open: () => void) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const pluginItems = usePluginMenuItems("file", at && file ? fileTarget(file.path) : null);
  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setAt({ x: e.clientX, y: e.clientY });
  };
  const menu = at && file && (
    <ContextMenu at={at} onClose={() => setAt(null)} data-panel="file-link-menu">
      <MenuItem data-action="open-file" onClick={open}>
        {l10n.fileLinkMenu.open}
      </MenuItem>
      <MenuItem data-action="copy-path" onClick={() => void navigator.clipboard.writeText(file.path)}>
        {l10n.fileLinkMenu.copyPath}
      </MenuItem>
      {pluginItems}
    </ContextMenu>
  );
  return { onContextMenu: file ? onContextMenu : undefined, menu };
}

/** A markdown link whose target is a file. Outside a thread it is plain text. */
export function FileLink(props: { file: FileRef | null; children: ReactNode }) {
  const scope = useContext(FileLinks);
  const found = useFileFound(props.file);
  const { missing, open } = useOpen(props.file);
  const { onContextMenu, menu } = useLinkMenu(props.file, open);
  if (scope === null) return <span>{props.children}</span>;
  return (
    <>
      <button
        className={styles.link}
        title={missing ? l10n.fileLinkMissing : props.file?.path}
        data-file-link={props.file?.path}
        data-missing={missing || undefined}
        onClick={open}
        onContextMenu={onContextMenu}
      >
        {props.file && <FileTypeMark name={props.file.path} size={13} folder={found === "folder"} />}
        {props.children}
      </button>
      {menu}
    </>
  );
}

/** Inline code that reads as a path: a link with its file's mark once the thread is known to have it, plain code until then. */
export function FileCode(props: { file: FileRef; children: ReactNode }) {
  const found = useFileFound(props.file);
  const { open } = useOpen(props.file);
  const { onContextMenu, menu } = useLinkMenu(props.file, open);
  if (!found) return <code>{props.children}</code>;
  return (
    <>
      <code
        className={styles.code}
        role="link"
        tabIndex={0}
        title={l10n.fileLinkOpen}
        data-file-link={props.file.path}
        onClick={open}
        onKeyDown={(e) => e.key === "Enter" && open()}
        onContextMenu={onContextMenu}
      >
        <FileTypeMark name={props.file.path} size={13} folder={found === "folder"} />
        {props.children}
      </code>
      {menu}
    </>
  );
}
