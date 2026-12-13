import { Upload } from "lucide-react";
import { useRef, useState, type CSSProperties, type DragEvent, type Ref } from "react";

import { l10n } from "../l10n.ts";
import { formatBytes } from "../lib/bytes.ts";
import { cx } from "./cx.ts";
import styles from "./FileDrop.module.scss";

const t = () => l10n.fileDrop;

/**
 * Whether [file] is one [accept] takes, as an `<input type="file">` reads
 * it: a comma-separated list of MIME types (`image/png`), MIME families
 * (`image/*`) and extensions (`.png`). An empty list takes anything.
 */
export function accepts(file: { name: string; type: string }, accept: string | undefined): boolean {
  const kinds = (accept ?? "").split(",").map((k) => k.trim().toLowerCase()).filter(Boolean);
  if (kinds.length === 0) return true;
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return kinds.some((k) => (k.startsWith(".") ? name.endsWith(k) : k.endsWith("/*") ? type.startsWith(k.slice(0, -1)) : type === k));
}

/** Whether a drag carries files, so text or a tab dragged over is not shown as droppable. */
const carriesFiles = (e: DragEvent) => [...e.dataTransfer.types].includes("Files");

/**
 * A box a file is dropped on, or clicked (or Enter or Space) to choose one.
 * Files [accept] does not take, or over [maxSize] bytes, are turned away
 * with a line saying why; the rest go to [onFiles]. [busy] shows the box
 * working and takes nothing more; [problem] is the owner's own refusal.
 */
export function FileDrop(props: {
  onFiles: (files: File[]) => void;
  label?: string;
  accept?: string;
  multiple?: boolean;
  maxSize?: number;
  disabled?: boolean;
  busy?: boolean;
  problem?: string | null;
  className?: string;
  style?: CSSProperties;
  ref?: Ref<HTMLDivElement>;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const off = props.disabled || props.busy;
  const images = (props.accept ?? "").split(",").every((k) => k.trim().toLowerCase().startsWith("image/")) && !!props.accept?.trim();
  const label = props.label || (props.multiple ? t().many : images ? t().images : t().one);

  const take = (list: FileList | null) => {
    if (off || !list || list.length === 0) return;
    const files = props.multiple ? [...list] : [list[0]];
    let why: string | null = null;
    const kept = files.filter((f) => {
      if (!accepts(f, props.accept)) why ??= t().wrongType(f.name);
      else if (props.maxSize !== undefined && f.size > props.maxSize) why ??= t().tooBig(f.name, formatBytes(props.maxSize));
      else return true;
      return false;
    });
    setRefused(why);
    if (kept.length > 0) props.onFiles(kept);
  };

  const problem = props.problem ?? refused;
  return (
    <div ref={props.ref} className={cx(styles.wrap, props.className)} style={props.style}>
      <div
        className={cx(styles.drop, over && styles.over, off && styles.off)}
        role="button"
        tabIndex={off ? -1 : 0}
        aria-disabled={off || undefined}
        aria-busy={props.busy || undefined}
        onClick={() => !off && picker.current?.click()}
        onKeyDown={(e) => {
          if (off || (e.key !== "Enter" && e.key !== " ")) return;
          e.preventDefault();
          picker.current?.click();
        }}
        onDragEnter={(e) => {
          if (!carriesFiles(e) || off) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragOver={(e) => {
          if (!carriesFiles(e) || off) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }}
        onDragLeave={(e) => {
          // Leaving for a child of the box is not leaving the box.
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
        }}
        onDrop={(e) => {
          if (!carriesFiles(e)) return;
          e.preventDefault();
          setOver(false);
          take(e.dataTransfer.files);
        }}
      >
        <Upload size={18} aria-hidden className={styles.icon} />
        <span className={styles.label}>{props.busy ? t().copying : label}</span>
        {props.maxSize !== undefined && !props.busy && <span className={styles.hint}>{t().upTo(formatBytes(props.maxSize))}</span>}
        <input
          ref={picker}
          type="file"
          className={styles.picker}
          accept={props.accept || undefined}
          multiple={props.multiple}
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            take(e.target.files);
            // The same file chosen again is a new choice.
            e.target.value = "";
          }}
        />
      </div>
      {problem && (
        <span className={styles.problem} role="alert">
          {problem}
        </span>
      )}
    </div>
  );
}
