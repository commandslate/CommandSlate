// The theme picker the shortcut opens anywhere on the board: every theme as a
// stack of album covers (the built-in pairs, the scenes, then the themes an
// agent or a plugin saved). Flipping wears the front theme for real, a beat
// after the last key, so the window behind shows it exactly as it will be,
// backdrop and glass included; the backdrop follows the theme, so a plain
// theme shows none and a scene its own. Left and Right flip, Up and Down pick a pair's
// light or dark side, Enter (or the shortcut again, or a click on the front
// cover) keeps it, and Esc or a click off the stack puts the theme you had back.
import { useEffect, useRef, useState, type CSSProperties, type WheelEvent } from "react";

import { LookPreview } from "../backdrop/LookPreview.tsx";
import { l10n } from "../l10n.ts";
import { SCENE_LOOKS, type Look } from "../lib/backdrops.ts";
import { triggered } from "../lib/keybindings.ts";
import { lookState, pickBackdrop, useLooks } from "../lib/looks.ts";
import { defaultIsDark, pinnedTheme, SCENE_THEMES, sideOf, THEME_PAIRS, wornBuiltIn, type ThemePair, type ThemeSide } from "../lib/theme.ts";
import { getState, setSettings } from "../store.ts";
import styles from "./ThemeStack.module.scss";

/** One cover: a built-in pair, which has two sides, or a theme with the one; [look] is the backdrop it brings. */
type Cover = { key: string; name: string; tag: string; look: Look | null } & ({ pair: ThemePair } | { theme: string });

const sideName = (side: ThemeSide) => (side === "light" ? l10n.prefs.themeLight : l10n.prefs.themeDark);

/** The theme key [cover] wears on [side]. */
const wornKey = (cover: Cover, side: ThemeSide) => ("pair" in cover ? cover.pair[side] : cover.theme);

/** The settings that wear [cover]: Default is worn unpinned in [side]'s mode, any other a theme of its own. */
const settingsFor = (cover: Cover, side: ThemeSide): Record<string, unknown> =>
  "pair" in cover && cover.pair.key === "default" ? { themeId: null, themeMode: side } : { themeId: wornKey(cover, side) };

/** How long flipping rests before the front theme is worn. */
const SETTLE_MS = 140;

/** Mounted once on the board; [enabled] off leaves the shortcut to others. [startOpen] is for a story. */
export function ThemeStack(props: { enabled: boolean; startOpen?: boolean }) {
  const { themes: saved, backdrop } = useLooks();
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState(0);
  const [side, setSide] = useState<ThemeSide>("dark");
  const stage = useRef<HTMLDivElement>(null);
  const wheelAt = useRef(0);
  // The theme settings as they stood when the stack opened, for Esc to put back.
  const before = useRef<Record<string, unknown>>({});
  const backdropBefore = useRef<string | null>(null);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A cover shows its theme's own backdrop or none: wearing one from here sets the backdrop to follow the theme.
  const covers: Cover[] = [
    ...THEME_PAIRS.map((pair) => ({ key: pair.key, name: l10n.prefs.themePairs[pair.key], tag: "", look: null, pair })),
    ...SCENE_THEMES.map((t) => ({ key: t.key, name: l10n.themes[t.key], tag: l10n.prefs.themeScene, look: SCENE_LOOKS[t.key] ?? null, theme: t.key })),
    ...saved.map((t) => ({ key: t.key, name: t.name, tag: t.dark ? l10n.prefs.themeDark : l10n.prefs.themeLight, look: t.backdrop, theme: t.key })),
  ];
  const last = covers.length - 1;
  const current = covers[Math.min(focus, last)]!;

  const cancelSettle = () => {
    if (settle.current) clearTimeout(settle.current);
    settle.current = null;
  };

  /** Wears [values]; a chosen backdrop gives way to the theme's own (or none), so a plain theme is never left over one. */
  const wear = (values: Record<string, unknown>, backdropTo: string | null = null) => {
    void setSettings(values);
    if (lookState().backdrop !== backdropTo) void pickBackdrop(backdropTo);
  };

  const start = () => {
    const stored = getState().settings;
    before.current = { themeId: stored.themeId ?? null, themeMode: stored.themeMode ?? null };
    backdropBefore.current = backdrop;
    const worn = sideOf(wornBuiltIn(stored, saved));
    const pinned = pinnedTheme(stored, saved);
    const at = worn ? covers.findIndex((c) => "pair" in c && c.pair === worn.pair) : covers.findIndex((c) => c.key === pinned);
    setFocus(Math.max(0, at));
    setSide(worn?.side ?? (defaultIsDark(stored) ? "dark" : "light"));
    setOpen(true);
  };
  const close = (kept: boolean) => {
    cancelSettle();
    setOpen(false);
    if (kept) wear(settingsFor(current, side));
    else wear(before.current, backdropBefore.current);
  };

  useEffect(() => {
    if (props.startOpen) start();
    // Only on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Worn for real once flipping rests, so the window shows the theme whole: deck, backdrop, glass, terminal.
  const wearing = open ? JSON.stringify(settingsFor(current, side)) : null;
  useEffect(() => {
    if (!wearing) return;
    cancelSettle();
    settle.current = setTimeout(() => wear(JSON.parse(wearing) as Record<string, unknown>), SETTLE_MS);
    return cancelSettle;
  }, [wearing]);

  useEffect(() => {
    if (open) stage.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!props.enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (triggered("themePicker", event)) {
        event.preventDefault();
        event.stopPropagation();
        if (open) close(true);
        else start();
        return;
      }
      if (!open) return;
      const moves: Record<string, () => void> = {
        ArrowLeft: () => setFocus((f) => Math.max(0, f - 1)),
        ArrowRight: () => setFocus((f) => Math.min(last, f + 1)),
        Home: () => setFocus(0),
        End: () => setFocus(last),
        ArrowUp: () => setSide("light"),
        ArrowDown: () => setSide("dark"),
        Enter: () => close(true),
        " ": () => close(true),
        Escape: () => close(false),
      };
      const move = moves[event.key];
      if (!move) return;
      // Ahead of the page, so the composer under the stack does not take the keys too.
      event.preventDefault();
      event.stopPropagation();
      move();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  if (!open) return null;

  const onWheel = (event: WheelEvent) => {
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    const now = performance.now();
    if (Math.abs(delta) < 8 || now - wheelAt.current < 140) return;
    wheelAt.current = now;
    setFocus((f) => Math.max(0, Math.min(last, f + Math.sign(delta))));
  };

  return (
    <div className={styles.scrim} onClick={() => close(false)} onWheel={onWheel} data-theme-stack>
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-label={l10n.themeStack.title} onClick={(e) => e.stopPropagation()}>
        <div className={styles.stage} ref={stage} tabIndex={-1} role="radiogroup" aria-label={l10n.themeStack.title}>
          {covers.map((cover, i) => {
            const offset = i - focus;
            const tag = "pair" in cover ? sideName(side) : cover.tag;
            return (
              <button
                key={cover.key}
                className={styles.cover}
                role="radio"
                aria-checked={offset === 0}
                aria-label={l10n.themeStack.cover(cover.name, tag)}
                data-theme={wornKey(cover, side)}
                data-cover={cover.key}
                data-far={Math.abs(offset) > 7 || undefined}
                style={{ "--offset": offset, "--depth": Math.abs(offset), zIndex: 100 - Math.abs(offset) } as CSSProperties}
                tabIndex={-1}
                onClick={() => (offset === 0 ? close(true) : setFocus(i))}
              >
                <Art look={cover.look} />
              </button>
            );
          })}
        </div>
        <div className={styles.caption}>
          <span className={styles.title}>{current.name}</span>
          <span className={styles.meta}>
            {"pair" in current ? (
              <span className={styles.sides}>
                {(["light", "dark"] as const).map((s) => (
                  <button key={s} className={styles.side} aria-pressed={side === s} onClick={() => setSide(s)}>
                    {sideName(s)}
                  </button>
                ))}
              </span>
            ) : (
              <span className={styles.tag}>{current.tag}</span>
            )}
            <span className={styles.count}>
              {focus + 1} / {covers.length}
            </span>
          </span>
        </div>
        <div className={styles.keys}>
          <span>
            <kbd>←</kbd>
            <kbd>→</kbd> {l10n.themeStack.flip}
          </span>
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> {l10n.themeStack.side}
          </span>
          <span>
            <kbd>↩</kbd> {l10n.themeStack.keep}
          </span>
          <span>
            <kbd>esc</kbd> {l10n.themeStack.back}
          </span>
        </div>
      </div>
    </div>
  );
}

/** The terminal's lines on a cover, each as runs of [width %, ANSI colour index]. */
const TERM_LINES: readonly (readonly [number, number][])[] = [
  [[10, 2], [30, 7]],
  [[14, 4], [22, 8], [18, 3]],
  [[8, 5], [40, 7]],
  [[26, 8]],
  [[12, 2], [16, 6], [20, 7]],
  [[10, 1], [34, 8]],
  [[6, 4], [8, 7]],
];

/**
 * A cover's face: the whole app as a screenshot in the theme it wears, its
 * sidebar, chat, composer and terminal. Over a backdrop the look is drawn
 * behind and the panels are glass at the look's own solidity, as on the board.
 */
function Art(props: { look: Look | null }) {
  const { look } = props;
  return (
    <span className={styles.art} data-over-look={look ? "" : undefined} style={look ? ({ "--glass": look.glass } as CSSProperties) : undefined}>
      {look && (
        <span className={styles.look}>
          <LookPreview look={look} />
        </span>
      )}
      <span className={styles.bar}>
        <span />
        <span />
        <span />
      </span>
      <span className={styles.body}>
        <span className={styles.list}>
          <span className={styles.row} />
          <span className={styles.row} data-on />
          <span className={styles.row} />
          <span className={styles.row} data-short />
          <span className={styles.row} />
          <span className={styles.dots}>
            <span style={{ background: "var(--cs-state-working)" }} />
            <span style={{ background: "var(--cs-state-done)" }} />
            <span style={{ background: "var(--cs-state-error)" }} />
          </span>
        </span>
        <span className={styles.chat}>
          <span className={styles.ask} />
          <span className={styles.text} />
          <span className={styles.text} data-mid />
          <span className={styles.code}>
            <span style={{ background: "var(--cs-term-ansi-5)", width: "18%" }} />
            <span style={{ background: "var(--cs-text-secondary)", width: "46%" }} />
          </span>
          <span className={styles.text} data-short />
          <span className={styles.input}>
            <span />
          </span>
        </span>
        <span className={styles.term}>
          {TERM_LINES.map((line, i) => (
            <span key={i} className={styles.termLine}>
              {line.map(([width, ansi], j) => (
                <span key={j} style={{ width: `${width}%`, background: `var(--cs-term-ansi-${ansi})` }} />
              ))}
            </span>
          ))}
          <span className={styles.cursor} />
        </span>
      </span>
    </span>
  );
}
