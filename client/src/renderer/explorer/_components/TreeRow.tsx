import { ChevronDown, ChevronRight } from "lucide-react";
import { useState, type CSSProperties, type DragEvent } from "react";

import { droppedPath } from "../../store.ts";
import { cx } from "../../ui/cx.ts";
import { FileTypeIcon } from "./FileTypeIcon.tsx";
import styles from "./TreeRow.module.scss";

/**
 * One compact row of the tree or of a search: a folder that opens, or a
 * file. `depth` indents it under its parents; `root` is a repo's own row.
 */
export function TreeRow(props: {
  name: string;
  depth: number;
  folder?: "open" | "closed";
  /** The folder a search hit is in. */
  detail?: string;
  root?: boolean;
  selected?: boolean;
  "data-path"?: string;
  onClick: () => void;
  /** A right click: the row's menu, at the pointer. */
  onMenu?: (at: { x: number; y: number }) => void;
  /** Files from this computer dropped on the row: their paths here. */
  onDropFiles?: (paths: string[]) => void;
}) {
  const { folder, onDropFiles } = props;
  const [over, setOver] = useState(false);
  const carriesFiles = (e: DragEvent) => e.dataTransfer.types.includes("Files");
  return (
    <button
      className={cx(styles.row, props.root && styles.root)}
      data-drop-over={over || undefined}
      onDragOver={onDropFiles && ((e) => carriesFiles(e) && (e.preventDefault(), e.stopPropagation(), setOver(true)))}
      onDragLeave={onDropFiles && (() => setOver(false))}
      onDrop={
        onDropFiles &&
        ((e) => {
          if (!carriesFiles(e)) return;
          e.preventDefault();
          e.stopPropagation();
          setOver(false);
          const paths = [...e.dataTransfer.files].map(droppedPath).filter((p) => p !== "");
          if (paths.length > 0) onDropFiles(paths);
        })
      }
      style={{ "--depth": props.depth } as CSSProperties}
      aria-expanded={folder ? folder === "open" : undefined}
      aria-current={props.selected || undefined}
      data-entry={props.name}
      data-path={props["data-path"]}
      onClick={props.onClick}
      onContextMenu={props.onMenu && ((e) => (e.preventDefault(), props.onMenu!({ x: e.clientX, y: e.clientY })))}
    >
      {/* A file keeps the chevron's room, so names line up down a folder. */}
      <span className={styles.chevron}>{folder === "open" ? <ChevronDown size={14} /> : folder === "closed" ? <ChevronRight size={14} /> : null}</span>
      {!folder && <FileTypeIcon name={props.name} />}
      <span className={styles.name}>
        {props.name}
        {props.detail && <span className={styles.detail}>{props.detail}</span>}
      </span>
    </button>
  );
}
