import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";

import { l10n } from "../l10n.ts";
import { useSetting } from "../lib/settings.ts";
import { useDeck } from "../lib/theme.ts";
import { ask, onOutput, sendInput, sessionById, sessionEnvironment, setTerminalTitle, useStore } from "../store.ts";
import { fitToBox } from "./_lib/fit.ts";
import { fontStack, LINE_HEIGHT, SCROLLBACK } from "./_lib/grid.ts";
import { agentTitle } from "./_lib/title.ts";
import { ContextMenu, MenuItem, MenuSeparator } from "../ui/Menu.tsx";
import styles from "./TerminalView.module.scss";

const ANSI = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const;
const BRIGHT = ["brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"] as const;

/** The terminal's colours on the deck in force: the app's own palette, carried by tokens.css. */
function xtermTheme() {
  const css = getComputedStyle(document.documentElement);
  const token = (name: string) => css.getPropertyValue(`--cs-${name}`).trim();
  return {
    background: token("term-bg"),
    foreground: token("term-fg"),
    cursor: token("term-cursor"),
    cursorAccent: token("term-bg"),
    selectionBackground: token("term-selection"),
    ...Object.fromEntries(ANSI.map((name, i) => [name, token(`term-ansi-${i}`)])),
    ...Object.fromEntries(BRIGHT.map((name, i) => [name, token(`term-ansi-${i + 8}`)])),
  };
}

type CursorStyle = "block" | "bar" | "underline";
const cursorStyle = (stored: string): CursorStyle => (stored === "bar" || stored === "underline" ? stored : "block");

/** One engine PTY drawn by xterm. It stays mounted while another terminal shows, so its screen is kept. */
export function TerminalView(props: { sessionId: string; shown: boolean; active: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const fit = useRef<FitAddon | null>(null);
  const term = useRef<Terminal | null>(null);
  const deck = useDeck();
  const fontFamily = useSetting("terminalFontFamily");
  const fontSize = useSetting("terminalFontSize");
  const cursorBlink = useSetting("terminalCursorBlink");
  const cursor = cursorStyle(useSetting("terminalCursorStyle"));
  const ligatures = useSetting("terminalLigatures");
  const session = useStore((s) => sessionById(s.sessions, props.sessionId));
  const key = session?.key;
  // Whether the engine holding it is there: this computer's, or the paired host's it runs on (env1).
  const ready = useStore((s) => {
    const host = sessionEnvironment(props.sessionId);
    return host ? s.environments.find((e) => e.id === host)?.state === "ready" : s.status?.state === "ready";
  });
  const wasReady = useRef(ready);
  const [menu, setMenu] = useState<{ x: number; y: number; selected: boolean } | null>(null);
  const refit = () => {
    if (term.current && fit.current) fitToBox(term.current, fit.current);
  };

  useEffect(() => {
    if (!host.current || !key) return;
    const terminal = new Terminal({
      fontFamily: fontStack(fontFamily),
      fontSize,
      lineHeight: LINE_HEIGHT,
      cursorBlink,
      cursorStyle: cursor,
      scrollback: SCROLLBACK,
      allowProposedApi: true,
      theme: xtermTheme(),
    });
    const fitter = new FitAddon();
    terminal.loadAddon(fitter);
    terminal.open(host.current);
    // GPU-accelerated terminal rendering with automatic fallback to canvas/DOM on context loss.
    let webgl: WebglAddon | null = null;
    try {
      const addon = new WebglAddon();
      addon.onContextLoss(() => {
        addon.dispose();
        if (webgl === addon) webgl = null;
      });
      terminal.loadAddon(addon);
      webgl = addon;
    } catch {
      // Headless / WebGL-less environments fall back to xterm's default renderer.
    }
    term.current = terminal;
    (host.current as HTMLDivElement & { __xterm?: Terminal }).__xterm = terminal;
    fit.current = fitter;
    const stop = onOutput(props.sessionId, (bytes) => terminal.write(bytes));
    const typed = terminal.onData((data) => sendInput(props.sessionId, data));
    // An AI CLI's title names the tab; a shell's prompt title puts its own name back.
    const titled = terminal.onTitleChange((title) => setTerminalTitle(props.sessionId, agentTitle(title)));
    // One fit can resize twice, the height and then the width: the shell hears of the grid it ends on, once.
    let telling = false;
    const resized = terminal.onResize(() => {
      if (telling) return;
      telling = true;
      queueMicrotask(() => {
        telling = false;
        void ask({ type: "resize", sessionId: props.sessionId, cols: terminal.cols, rows: terminal.rows }, "ok").catch(() => {});
      });
    });
    // The attach's catch-up replays the ring, so a reopened terminal has its scrollback. It waits for
    // the grid to be fitted: the ring was written at the shell's width, and replayed at xterm's first
    // 80 columns a prompt's end-of-line mark (zsh's `%` padded to the width) wraps and the prompt is
    // drawn lines lower, as if printed again. A terminal that cannot be fitted soon attaches anyway.
    let attached = false;
    const attach = () => {
      if (attached) return;
      attached = true;
      clearTimeout(late);
      // By its id too: a key names no computer, and the id is how one on a paired host is reached.
      void ask({ type: "attach", key, sessionId: props.sessionId }, "attached").catch(() => {});
    };
    const late = setTimeout(attach, 500);
    const observer = new ResizeObserver(() => {
      if (!host.current?.offsetParent) return;
      fitToBox(terminal, fitter);
      if (fitter.proposeDimensions()) attach();
    });
    observer.observe(host.current);
    return () => {
      clearTimeout(late);
      observer.disconnect();
      stop();
      typed.dispose();
      titled.dispose();
      resized.dispose();
      setTerminalTitle(props.sessionId, null);
      webgl?.dispose();
      webgl = null;
      if (host.current) delete (host.current as HTMLDivElement & { __xterm?: Terminal }).__xterm;
      terminal.dispose();
      term.current = null;
    };
    // The key is a session's identity; a new object for the same session is not a new terminal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.sessionId, key?.boardDir, key?.paneId]);

  // The engine came back (it updated itself, or restarted): the connection
  // this terminal streamed on is gone, so it is drawn again from the ring.
  useEffect(() => {
    const back = ready && !wasReady.current;
    wasReady.current = ready;
    if (!back || !term.current || !key) return;
    term.current.reset();
    void ask({ type: "attach", key, sessionId: props.sessionId }, "attached").catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  // The deck's attributes are set by App's effect, which runs after this one; a frame later they are in.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (term.current) term.current.options.theme = xtermTheme();
    });
    return () => cancelAnimationFrame(frame);
  }, [deck.theme, deck.vision]);

  // A changed font changes the cell size, so the grid is fitted again.
  useEffect(() => {
    if (!term.current) return;
    term.current.options.fontFamily = fontStack(fontFamily);
    term.current.options.fontSize = fontSize;
    term.current.options.cursorBlink = cursorBlink;
    term.current.options.cursorStyle = cursor;
    if (host.current?.offsetParent) refit();
  }, [fontFamily, fontSize, cursorBlink, cursor]);

  // Of the terminals on screen, the one in use takes the keys.
  useEffect(() => {
    if (props.shown) refit();
    if (props.shown && props.active) term.current?.focus();
  }, [props.shown, props.active]);

  return (
    <>
      <div
        ref={host}
        className={styles.terminal}
        data-ligatures={ligatures}
        // The terminal's own menu: cancelling the event keeps the window's text-field menu
        // (`main/editContextMenu.ts`) off xterm's hidden textarea, whose Cut and Undo mean nothing here.
        onContextMenu={(e) => {
          e.preventDefault();
          // xterm handles the event first, so a right-click that selects a word (macOS) is already in.
          setMenu({ x: e.clientX, y: e.clientY, selected: !!term.current?.hasSelection() });
        }}
      />
      {menu && <TerminalMenu at={menu} selected={menu.selected} terminal={term.current} onClose={() => setMenu(null)} />}
    </>
  );
}

/** Copy, Paste, Select All and Clear for one terminal; each gives the keys back to it. */
function TerminalMenu(props: { at: { x: number; y: number }; selected: boolean; terminal: Terminal | null; onClose: () => void }) {
  const { terminal } = props;
  const text = l10n.terminalMenu;
  const then = (act: (terminal: Terminal) => void) => () => {
    if (!terminal) return;
    act(terminal);
    terminal.focus();
  };
  return (
    <ContextMenu at={props.at} onClose={props.onClose} data-panel="terminal-menu">
      <MenuItem data-action="copy" disabled={!props.selected} onClick={then((t) => void navigator.clipboard.writeText(t.getSelection()).catch(() => undefined))}>
        {text.copy}
      </MenuItem>
      {/* Through xterm's paste, so a shell in bracketed-paste mode gets it marked as pasted. */}
      <MenuItem data-action="paste" onClick={then((t) => void navigator.clipboard.readText().then((pasted) => pasted && t.paste(pasted), () => undefined))}>
        {text.paste}
      </MenuItem>
      <MenuSeparator />
      <MenuItem data-action="select-all" onClick={then((t) => t.selectAll())}>
        {text.selectAll}
      </MenuItem>
      <MenuItem data-action="clear" onClick={then((t) => t.clear())}>
        {text.clear}
      </MenuItem>
    </ContextMenu>
  );
}
