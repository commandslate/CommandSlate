// The deck catalog's media: Image, Video and AudioPlayer, as the page's own
// img, video and audio elements. A URL loads only when it is https (a bound
// one is checked here, as the guard checks a literal one, and the panel
// refuses a binding to data an input writes), with no referrer; the main
// process strips cookies and credentials from these requests, and the
// window's CSP lets only https through. An Image may also show a file a
// FileDrop copied, `dropped/<name>`: the engine reads and scales it from the
// workspace's dropped folder and nothing else, so no other file is reached.
// Nothing plays
// until the operator presses play, nothing preloads, and a clip stops and
// lets go of its source when its panel leaves the screen: a hidden deck, a
// tab behind another, and a plugin switched off all unmount the panel.
import { createComponentImplementation } from "@a2ui/react";
import { AudioPlayerApi, ImageApi, VideoApi } from "@a2ui/web_core/v1_0";
import { ImageOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { l10n } from "../../l10n.ts";
import { ask, useStore } from "../../store.ts";
import { cx } from "../../ui/cx.ts";
import { droppedFile, isDroppedRef } from "../_lib/dropped.ts";
import { isMediaUrl } from "../_lib/limits.ts";
import { weightStyle } from "../_lib/weight.ts";
import styles from "./Media.module.scss";

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** The https URL to load, or null for any other. */
const loadable = (url: unknown): string | null => (isMediaUrl(url) ? url.trim() : null);

/** The box, in CSS pixels, a dropped picture is scaled into for each variant: a little over what the variant draws. */
const DROPPED_BOX: Record<string, [number, number]> = {
  icon: [32, 32],
  avatar: [48, 48],
  smallFeature: [120, 120],
  mediumFeature: [480, 360],
  largeFeature: [960, 600],
  header: [1200, 240],
};

/** Read pictures by file and box, so a panel drawn again or a list of the same wallpapers reads each once. */
const droppedReads = new Map<string, Promise<string | null>>();
const KEEP_DROPPED = 120;

/** A data: URL of [file] scaled into [w] x [h] device pixels by the engine, or null when it cannot be shown. */
function readDropped(workspaceDir: string, file: string, w: number, h: number, fit: "cover" | "contain"): Promise<string | null> {
  const key = `${file}\n${w}x${h}\n${fit}`;
  const have = droppedReads.get(key);
  if (have) return have;
  const read = ask({ type: "readChatImage", workspaceDir, path: file, width: w, height: h, fit }, "chatImage")
    .then((r) => (r.data && r.mime ? `data:${r.mime};base64,${r.data}` : null))
    .catch(() => null);
  // A failure is not kept: the file may be there next time.
  void read.then((url) => url === null && droppedReads.delete(key));
  droppedReads.set(key, read);
  while (droppedReads.size > KEEP_DROPPED) droppedReads.delete(droppedReads.keys().next().value!);
  return read;
}

/** [ref]'s picture as a data: URL; undefined while it is read, null when it cannot be shown. */
function useDropped(ref: string | null, variant: string): string | null | undefined {
  const workspaceDir = useStore((s) => s.workspaceDir);
  const [url, setUrl] = useState<{ for: string; url: string | null } | null>(null);
  const key = ref && workspaceDir ? `${workspaceDir}\n${ref}\n${variant}` : null;
  useEffect(() => {
    if (!ref || !workspaceDir || !key) return;
    let live = true;
    const [w, h] = DROPPED_BOX[variant] ?? DROPPED_BOX.mediumFeature;
    const dpr = window.devicePixelRatio || 1;
    void readDropped(workspaceDir, droppedFile(workspaceDir, ref), Math.round(w * dpr), Math.round(h * dpr), variant === "header" ? "cover" : "contain").then(
      (u) => live && setUrl({ for: key, url: u }),
    );
    return () => {
      live = false;
    };
  }, [key, ref, workspaceDir, variant]);
  if (!key) return null;
  return url?.for === key ? url.url : undefined;
}

/** Stops [element] and drops its source when it goes, so nothing keeps playing or loading off screen. */
function useReleased(ref: React.RefObject<HTMLMediaElement | null>, src: string | null): void {
  useEffect(() => {
    const element = ref.current;
    return () => {
      if (!element) return;
      element.pause();
      element.removeAttribute("src");
      element.load();
    };
  }, [ref, src]);
}

const FIT: Record<string, React.CSSProperties["objectFit"]> = { contain: "contain", cover: "cover", fill: "fill", none: "none", scaleDown: "scale-down" };

export const PluginImage = createComponentImplementation(ImageApi, ({ props, accessibilityRef }) => {
  const variant = props.variant ?? "mediumFeature";
  const dropped = useDropped(isDroppedRef(props.url) ? props.url : null, variant);
  const src = isDroppedRef(props.url) ? (dropped ?? null) : loadable(props.url);
  const [failed, setFailed] = useState<string | null>(null);
  const description = str(props.description);
  const box = cx(styles.image, styles[variant]);
  if (dropped === undefined) {
    return <span ref={accessibilityRef} className={cx(box, styles.loading)} role="img" aria-label={description || undefined} aria-busy style={weightStyle(props.weight)} />;
  }
  if (!src || failed === src) {
    return (
      <span ref={accessibilityRef} className={cx(box, styles.missing)} role="img" aria-label={description || undefined} title={description || undefined} style={weightStyle(props.weight)}>
        <ImageOff size={16} aria-hidden />
      </span>
    );
  }
  return (
    <img
      ref={accessibilityRef}
      key={src}
      className={box}
      src={src}
      alt={description}
      referrerPolicy="no-referrer"
      loading="lazy"
      decoding="async"
      draggable={false}
      // A header fills its strip; anything else shows whole.
      style={{ objectFit: (props.fit && FIT[props.fit]) || (variant === "header" ? "cover" : "contain"), ...weightStyle(props.weight) }}
      onError={() => setFailed(src)}
    />
  );
});

function Failed(props: { weight: unknown }) {
  return (
    <div className={styles.failed} style={weightStyle(props.weight)}>
      {l10n.plugins.user.mediaFailed}
    </div>
  );
}

function Video(props: { src: string; poster: string | null; weight: unknown; accessibilityRef?: (element: Element | null) => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useReleased(ref, props.src);
  if (failed) return <Failed weight={props.weight} />;
  return (
    <video
      ref={(el) => {
        ref.current = el;
        props.accessibilityRef?.(el);
      }}
      className={styles.video}
      src={props.src}
      poster={props.poster ?? undefined}
      controls
      preload="none"
      playsInline
      disablePictureInPicture
      disableRemotePlayback
      controlsList="nodownload noremoteplayback"
      style={weightStyle(props.weight)}
      onError={() => setFailed(true)}
    />
  );
}

export const PluginVideo = createComponentImplementation(VideoApi, ({ props, accessibilityRef }) => {
  const src = loadable(props.url);
  if (!src) return <Failed weight={props.weight} />;
  // Keyed by its source: a new clip is a new element, which never plays on its own.
  return <Video key={src} src={src} poster={loadable(props.posterUrl)} weight={props.weight} accessibilityRef={accessibilityRef} />;
});

function Audio(props: { src: string; description: string; weight: unknown; accessibilityRef?: (element: Element | null) => void }) {
  const ref = useRef<HTMLAudioElement>(null);
  const [failed, setFailed] = useState(false);
  useReleased(ref, props.src);
  return (
    <div className={styles.audio} style={weightStyle(props.weight)}>
      {props.description && <span className={styles.caption}>{props.description}</span>}
      {failed ? (
        <Failed weight={undefined} />
      ) : (
        <audio
          ref={(el) => {
            ref.current = el;
            props.accessibilityRef?.(el);
          }}
          className={styles.player}
          src={props.src}
          controls
          preload="none"
          controlsList="nodownload noremoteplayback"
          aria-label={props.description || undefined}
          onError={() => setFailed(true)}
        />
      )}
    </div>
  );
}

export const PluginAudioPlayer = createComponentImplementation(AudioPlayerApi, ({ props, accessibilityRef }) => {
  const src = loadable(props.url);
  if (!src) return <Failed weight={props.weight} />;
  return <Audio key={src} src={src} description={str(props.description)} weight={props.weight} accessibilityRef={accessibilityRef} />;
});
