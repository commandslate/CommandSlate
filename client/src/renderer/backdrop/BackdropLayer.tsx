// The look behind the window, or nothing when none shows. Its layers lie
// bottom to top (colour, CSS, image, video, page), under a veil of the
// deck's ground and the frame's gradient as glass; the panels turn to glass
// over it (global.scss reads `data-backdrop` and the glass variables this
// puts on <html>).
//
// A page runs in a sandboxed frame served from the backdrops folder
// (main/localFiles.ts), never clickable, and is told the deck's colours as it
// loads and whenever they change, so a scene can follow the theme.
//
// A new look fades in over the old one; under reduce motion the switch is
// instant and a video holds its first frame.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import type { Look } from "../lib/backdrops.ts";
import { parseColour, toHex } from "../lib/colour.ts";
import { useShownLook } from "../lib/looks.ts";
import { useDeck } from "../lib/theme.ts";
import { isWindowActive, onWindowActivity } from "../lib/windowActivity.ts";
import styles from "./BackdropLayer.module.scss";
import { coreGlassAlpha, pageGlassAlpha, veilAlpha } from "./_lib/glass.ts";
import { useGlassKnobs } from "./_lib/knobs.ts";

/** A look and the key it is drawn under: the same look read again keeps its frame and video playing. */
type Shown = { key: string; look: Look };

/** The look shown now, as one object for as long as its content is the same. */
function useSteadyLook(): Shown | null {
  const look = useShownLook();
  const key = look ? JSON.stringify(look) : null;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the key is the look's content
  return useMemo(() => (look && key ? { key, look } : null), [key]);
}

/** The look behind everything, faded over the one before it. */
export function BackdropLayer() {
  const shown = useSteadyLook();
  // The look on top and the one it fades over, gone once the fade ends.
  const [stack, setStack] = useState<Shown[]>(shown ? [shown] : []);
  useEffect(() => {
    setStack((was) => {
      const top = was[was.length - 1];
      if (top?.key === shown?.key) return was;
      return shown ? [...(top ? [top] : []), shown] : [];
    });
  }, [shown]);

  useGlassOnPage(shown?.look ?? null);

  if (stack.length === 0) return null;
  return (
    <div className={styles.layer} aria-hidden data-backdrop-layer>
      {stack.map((s, i) => (
        <LookStack
          key={s.key}
          look={s.look}
          entering={i === stack.length - 1 && stack.length > 1}
          onEntered={() => setStack((was) => was.slice(was.findIndex((w) => w.key === s.key)))}
        />
      ))}
      <div className={styles.frame} />
    </div>
  );
}

const GLASS_VARS = ["--cs-glass-core", "--cs-glass-page", "--cs-glass-frost"];

function clearGlass(): void {
  const root = document.documentElement;
  delete root.dataset.backdrop;
  for (const name of GLASS_VARS) root.style.removeProperty(name);
}

/** Marks <html> while a look shows, with the core and page glass and the frost the panels are laid at. */
function useGlassOnPage(look: Look | null): void {
  const knobs = useGlassKnobs();
  const { dark } = useDeck();
  useLayoutEffect(() => {
    if (!look) return clearGlass();
    const root = document.documentElement;
    root.dataset.backdrop = "";
    root.style.setProperty("--cs-glass-core", String(coreGlassAlpha(look, knobs, dark)));
    root.style.setProperty("--cs-glass-page", String(pageGlassAlpha(look, knobs)));
    root.style.setProperty("--cs-glass-frost", `${look.frost}px`);
  }, [look, knobs.clarity, knobs.tint, dark]);
  useEffect(() => clearGlass, []);
}

/** How a fit lays an image: the CSS background size and repeat. */
const FIT: Record<NonNullable<Look["image"]>["fit"], { size: string; repeat: string }> = {
  cover: { size: "cover", repeat: "no-repeat" },
  contain: { size: "contain", repeat: "no-repeat" },
  fill: { size: "100% 100%", repeat: "no-repeat" },
  tile: { size: "auto", repeat: "repeat" },
  center: { size: "auto", repeat: "no-repeat" },
};

/** A blur that runs past the window's edges, so it does not fade out there. */
function blurred(px: number): CSSProperties | undefined {
  if (px <= 0) return undefined;
  const bleed = Math.ceil(px * 3);
  return { filter: `blur(${px}px)`, inset: -bleed, width: `calc(100% + ${bleed * 2}px)`, height: `calc(100% + ${bleed * 2}px)` };
}

const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** One look and the veil over it, as one piece a fade carries. */
function LookStack(props: { look: Look; entering: boolean; onEntered: () => void }) {
  const { look } = props;
  const knobs = useGlassKnobs();
  const deck = useDeck();
  const veil = veilAlpha(deck.dark, look, knobs);
  return (
    <div className={props.entering ? `${styles.stack} ${styles.entering}` : styles.stack} onAnimationEnd={props.entering ? props.onEntered : undefined}>
      {look.color && <div className={styles.fill} style={{ backgroundColor: look.color }} />}
      {look.css && <div className={styles.fill} style={{ background: look.css }} />}
      {look.image && (
        <div
          className={styles.fill}
          style={{
            backgroundImage: `url(${JSON.stringify(look.image.src)})`,
            backgroundSize: FIT[look.image.fit].size,
            backgroundRepeat: FIT[look.image.fit].repeat,
            backgroundPosition: look.image.position,
            opacity: look.image.opacity,
            ...blurred(look.image.blur),
          }}
        />
      )}
      {look.video && <LookVideo video={look.video} />}
      {look.html && <LookPage src={look.html} />}
      <div className={styles.fill} style={{ background: `color-mix(in srgb, var(--cs-bg) ${(veil * 100).toFixed(1)}%, transparent)` }} />
    </div>
  );
}

function LookVideo(props: { video: NonNullable<Look["video"]> }) {
  const { video } = props;
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.playbackRate = video.rate;
    const sync = (active: boolean) => {
      if (reduceMotion() || !active) el.pause();
      else void el.play().catch(() => undefined);
    };
    sync(isWindowActive());
    return onWindowActivity(sync);
  }, [video.rate]);
  return <video ref={ref} className={styles.fill} src={video.src} muted loop playsInline autoPlay={!reduceMotion() && isWindowActive()} style={{ objectFit: "cover", opacity: video.opacity, ...blurred(video.blur) }} />;
}

/** The deck tokens a page is told, under the names it reads them by. */
const PAGE_COLOURS: Record<string, string> = {
  background: "--cs-bg",
  surface: "--cs-surface",
  text: "--cs-text-primary",
  muted: "--cs-text-secondary",
  accent: "--cs-accent",
  success: "--cs-success-fill",
  warning: "--cs-warning-fill",
  danger: "--cs-danger-fill",
};

function themeMessage(dark: boolean) {
  const style = getComputedStyle(document.documentElement);
  const colors = Object.fromEntries(
    Object.entries(PAGE_COLOURS).map(([name, token]) => {
      const c = parseColour(style.getPropertyValue(token));
      return [name, c ? toHex(c) : "#808080"];
    }),
  );
  return { type: "commandslate:theme", dark, colors };
}

/** A page an agent or the operator wrote, in a sandbox: scripts run, nothing else reaches out of it. */
function LookPage(props: { src: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const deck = useDeck();
  const tell = () => {
    // The sandbox's origin is opaque, so the message cannot name it.
    ref.current?.contentWindow?.postMessage(themeMessage(deck.dark), "*");
    ref.current?.contentWindow?.postMessage({ type: "commandslate:active", active: isWindowActive() }, "*");
  };
  // The deck lands on <html> in App's own effect, after this one, so the colours are read a frame later.
  useEffect(() => {
    const frame = requestAnimationFrame(tell);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- told again when the deck changes, not on every render
  }, [deck.theme, deck.dark, deck.vision]);
  useEffect(
    () =>
      onWindowActivity((active) => {
        ref.current?.contentWindow?.postMessage({ type: "commandslate:active", active }, "*");
      }),
    [],
  );
  return <iframe ref={ref} className={styles.page} src={props.src} sandbox="allow-scripts" tabIndex={-1} title="" onLoad={tell} />;
}
