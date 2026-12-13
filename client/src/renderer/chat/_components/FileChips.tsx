import { FileText, Image, ImageOff, X } from "lucide-react";

import { leaf } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import { FileTypeMark } from "../../ui/FileTypeMark.tsx";
import { isImage } from "../_lib/attachments.ts";
import { CHIP_PX, useThumbnail } from "../_lib/images.ts";
import styles from "./FileChips.module.scss";

/**
 * The files on a turn, one chip each. With `onRemove` a chip can be taken
 * off, as in the composer. With `thumbnails` each is the composer's larger
 * chip: a picture shows itself, read through the
 * engine, and any other file its type's mark.
 */
export function FileChips(props: { files: string[]; onRemove?: (index: number) => void; align?: "right"; thumbnails?: boolean }) {
  if (props.files.length === 0) return null;
  return (
    <ul className={styles.chips} data-align={props.align}>
      {props.files.map((file, index) => (
        <li key={`${index}:${file}`} className={styles.chip} data-large={props.thumbnails} title={file} data-file={leaf(file)}>
          {props.thumbnails ? (
            <span className={styles.lead}>{isImage(file) ? <ChipThumbnail path={file} /> : <FileTypeMark name={leaf(file)} size={20} />}</span>
          ) : isImage(file) ? (
            <Image size={13} className={styles.icon} />
          ) : (
            <FileText size={13} className={styles.icon} />
          )}
          <span className={styles.name}>{leaf(file)}</span>
          {props.onRemove && (
            <button className={styles.remove} title={l10n.removeAttachment} onClick={() => props.onRemove?.(index)}>
              <X size={props.thumbnails ? 16 : 12} />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The picture in a composer chip; a file that went between picking and sending says so. */
function ChipThumbnail(props: { path: string }) {
  const read = useThumbnail({ path: props.path, name: leaf(props.path) }, CHIP_PX, CHIP_PX);
  if (read.state === "loading") return null;
  if ("url" in read) return <img className={styles.thumb} src={read.url} alt="" draggable={false} data-thumb="ready" />;
  return (
    <span className={styles.broken} data-thumb="failed" data-problem={read.problem}>
      <ImageOff size={18} />
    </span>
  );
}
