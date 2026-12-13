import { CircleHelp, ImageOff, ImageUpscale, Link2Off, Lock, type LucideIcon } from "lucide-react";
import { useState } from "react";

import { MAX_VISIBLE, SOLO, THUMB_PX, headline, useThumbnail, type ImageProblem, type Picture } from "../_lib/images.ts";
import { ChatImageLightbox } from "./ChatImageLightbox.tsx";
import styles from "./ChatImageGallery.module.scss";

/** The mark for what is wrong. */
export function problemIcon(problem: ImageProblem): LucideIcon {
  switch (problem) {
    case "missing":
      return Link2Off;
    case "denied":
      return Lock;
    case "notImage":
      return CircleHelp;
    case "tooLarge":
      return ImageUpscale;
    case "unreadable":
      return ImageOff;
  }
}

/**
 * The pictures a message was sent with: one gets a wide preview, more get squares, past eight the last one
 * says "+N"; a click opens the lightbox on that picture (the "+N" tile on
 * the first one hidden). A picture that cannot be shown is a tile saying why.
 */
export function ChatImageGallery(props: { images: Picture[]; align?: "right" }) {
  const [open, setOpen] = useState<number | null>(null);
  const { images } = props;
  if (images.length === 0) return null;
  const visible = images.slice(0, MAX_VISIBLE);
  const overflow = images.length - visible.length;
  const size = images.length === 1 ? SOLO : { width: THUMB_PX, height: THUMB_PX };
  return (
    <>
      <ul className={styles.gallery} data-align={props.align} data-gallery={images.length}>
        {visible.map((image, i) => {
          const more = i === visible.length - 1 && overflow > 0 ? overflow : 0;
          return (
            <li key={`${i}:${image.path}`}>
              <Thumbnail picture={image} width={size.width} height={size.height} overflow={more} onOpen={() => setOpen(more ? visible.length : i)} />
            </li>
          );
        })}
      </ul>
      {open !== null && <ChatImageLightbox images={images} initialIndex={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/** One tile: the picture cropped to cover it, a quiet box while it reads, or the failure. */
export function Thumbnail(props: { picture: Picture; width: number; height: number; overflow?: number; onOpen: () => void }) {
  const read = useThumbnail(props.picture, props.width, props.height);
  const failed = read.state === "ready" && "problem" in read ? read.problem : null;
  const Icon = failed ? problemIcon(failed) : null;
  return (
    <button
      className={styles.tile}
      style={{ width: props.width, height: props.height }}
      title={props.picture.path}
      data-state={failed ? "failed" : read.state}
      data-problem={failed ?? undefined}
      data-image={props.picture.name}
      onClick={props.onOpen}
    >
      {read.state === "ready" && "url" in read && <img className={styles.picture} src={read.url} alt={props.picture.name} draggable={false} />}
      {failed && Icon && (
        <span className={styles.failure}>
          <Icon size={18} />
          <span className={styles.headline}>{headline(failed)}</span>
        </span>
      )}
      {!failed && props.overflow ? <span className={styles.overflow}>+{props.overflow}</span> : null}
    </button>
  );
}
