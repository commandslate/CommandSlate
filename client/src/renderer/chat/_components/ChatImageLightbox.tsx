import { ChevronLeft, ChevronRight, LoaderCircle, X } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";

import { l10n } from "../../l10n.ts";
import { detailOf, explanation, headline, useFullPicture, type ImageProblem, type Picture } from "../_lib/images.ts";

const words = l10n.chatImages;
import { problemIcon } from "./ChatImageGallery.tsx";
import styles from "./ChatImageLightbox.module.scss";

/**
 * A message's pictures over the window: one at a time, decoded to fit the window, its name and "n of m"
 * above. The arrows (and the keys) step through the message's pictures and
 * wrap; Escape, the close button or a click outside the picture closes it.
 */
export function ChatImageLightbox(props: { images: Picture[]; initialIndex: number; onClose: () => void }) {
  const { images, onClose } = props;
  const [index, setIndex] = useState(() => Math.min(Math.max(props.initialIndex, 0), images.length - 1));
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => root.current?.focus(), []);
  if (images.length === 0) return null;
  const many = images.length > 1;
  const step = (delta: number) => many && setIndex((i) => (i + delta + images.length) % images.length);
  const current = images[index]!;

  const onKey = (e: KeyboardEvent) => {
    const go = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (go) step(go);
    else if (e.key === "Escape") onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return createPortal(
    <div
      ref={root}
      className={styles.scrim}
      role="dialog"
      aria-modal="true"
      aria-label={current.name}
      tabIndex={-1}
      onKeyDown={onKey}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className={styles.bar}>
        <span className={styles.name}>{current.name}</span>
        {many && <span className={styles.position}>{words.position(index + 1, images.length)}</span>}
        <button className={styles.close} title={words.close} aria-label={words.closeImage} data-action="close-image" onClick={onClose}>
          <X size={18} />
        </button>
      </div>
      <div className={styles.stage} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <Full key={current.path} picture={current} />
      </div>
      {many && (
        <>
          <button className={styles.nav} data-side="left" title={words.previous} aria-label={words.previous} onClick={() => step(-1)}>
            <ChevronLeft size={24} />
          </button>
          <button className={styles.nav} data-side="right" title={words.next} aria-label={words.next} onClick={() => step(1)}>
            <ChevronRight size={24} />
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}

/** The picture at the window's resolution, a spinner while it reads, or the whole failure. */
function Full(props: { picture: Picture }) {
  const read = useFullPicture(props.picture);
  if (read.state === "loading") return <LoaderCircle size={24} strokeWidth={2} className={styles.spin} data-state="loading" />;
  if ("url" in read) return <img className={styles.picture} src={read.url} alt={props.picture.name} draggable={false} />;
  return <FailureCard path={props.picture.path} problem={read.problem} bytes={read.bytes} detail={read.detail} />;
}

/** What is wrong, what it means, the path, and the OS's words. */
export function FailureCard(props: { path: string; problem: ImageProblem; bytes?: number; detail?: string }) {
  const Icon = problemIcon(props.problem);
  const detail = detailOf(props.problem, props.detail);
  return (
    <div className={styles.card} data-problem={props.problem}>
      <div className={styles.cardHead}>
        <Icon size={20} className={styles.cardIcon} />
        <span className={styles.cardTitle}>{headline(props.problem)}</span>
      </div>
      <p className={styles.explanation}>{explanation(props.problem, props.bytes)}</p>
      <p className={styles.path}>{props.path}</p>
      {detail && <p className={styles.detail}>{detail}</p>}
    </div>
  );
}
