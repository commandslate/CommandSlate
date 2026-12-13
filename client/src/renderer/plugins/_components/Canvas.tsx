// The deck catalog's Canvas: a plugin's own HTML and scripts, drawn in a
// sandboxed frame with no origin and no network (plugins/_lib/canvasFrame.ts),
// in the app's theme, which it follows as it changes. The frame talks to the
// plugin only through the bridge (plugins/_lib/canvas.ts): `canvas.set(v)`
// writes the Canvas's value (the plugin hears `data`), `canvas.action(name,
// context)` raises one of its declared actions (the plugin hears `action`),
// and what its `send` binding holds is posted in, at first and on each change.
import { createComponentImplementation } from "@a2ui/react";
import { useEffect, useRef, useState, type Ref } from "react";

import { l10n } from "../../l10n.ts";
import { CanvasApi, CanvasRate, readCanvasMessage, sendPost, type CanvasPost } from "../_lib/canvas.ts";
import { canvasFrameUrl, canvasTheme } from "../_lib/canvasFrame.ts";
import { MAX_CANVAS_HEIGHT, MIN_CANVAS_HEIGHT } from "../_lib/limits.ts";
import { weightStyle } from "../_lib/weight.ts";
import { useDeckChanges } from "./EChart.tsx";
import styles from "./EChart.module.scss";

const DEFAULT_HEIGHT = 240;

/** Whether the operator has just pressed, clicked or typed, in the frame or anywhere in the window. */
const userActive = () => (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive === true;

type CanvasViewProps = {
  html: string;
  title: string;
  height: number | undefined;
  weight: unknown;
  send: unknown;
  actions: readonly string[];
  onSet: ((value: unknown) => void) | null;
  onAction: (name: string, context: Record<string, unknown>) => void;
  ref: Ref<HTMLElement> | undefined;
};

function CanvasView(props: CanvasViewProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const deck = useDeckChanges();
  const height = Math.min(MAX_CANVAS_HEIGHT, Math.max(MIN_CANVAS_HEIGHT, Number(props.height) || DEFAULT_HEIGHT));
  // The latest props the listener reads, so it is added once per frame, not once per render.
  const latest = useRef(props);
  latest.current = props;

  useEffect(() => {
    let live = true;
    setReady(false);
    setUrl(undefined);
    canvasFrameUrl(props.html).then(
      (u) => live && setUrl(u),
      () => live && setUrl(null),
    );
    return () => {
      live = false;
    };
  }, [props.html]);

  useEffect(() => {
    const rate = new CanvasRate();
    const heard = (e: MessageEvent) => {
      const now = latest.current;
      const fromFrame = !!frame.current && e.source === frame.current.contentWindow;
      // A message from anywhere else is another listener's; only this frame's are read, and dropped when they fail.
      if (!fromFrame) return;
      const request = readCanvasMessage(e.data, { fromFrame, actions: now.actions, hasValue: now.onSet !== null, userActive: userActive() });
      if (request.kind === "refused" || !rate.allows(request)) return;
      if (request.kind === "ready") setReady(true);
      else if (request.kind === "set") now.onSet?.(request.value);
      else now.onAction(request.name, request.context);
    };
    addEventListener("message", heard);
    return () => removeEventListener("message", heard);
  }, [url]);

  // The frame has an opaque origin, so "*" is the only target that reaches it; what goes is the theme and what the plugin sends, nothing of the window's.
  const post = (message: CanvasPost | null) => message && frame.current?.contentWindow?.postMessage(message, "*");

  useEffect(() => {
    if (ready) post(canvasTheme());
  }, [ready, deck]);

  const sendKey = props.send === undefined ? undefined : JSON.stringify(props.send);
  useEffect(() => {
    if (ready && props.send !== undefined) post(sendPost(props.send));
    // Posted again only when what it holds changes, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, sendKey]);

  const label = props.title || l10n.plugins.user.canvasLabel;
  return (
    <figure ref={props.ref as Ref<HTMLElement>} className={styles.chart} style={weightStyle(props.weight)}>
      {props.title && <figcaption className={styles.title}>{props.title}</figcaption>}
      {url === null ? (
        <span className={styles.note}>{l10n.plugins.user.canvasUnavailable}</span>
      ) : (
        <div className={styles.body} style={{ height }}>
          {url && <iframe key={url} ref={frame} className={styles.frame} src={url} sandbox="allow-scripts" title={label} data-canvas="" />}
        </div>
      )}
    </figure>
  );
}

export const PluginCanvas = createComponentImplementation(CanvasApi, ({ props, context, accessibilityRef }) => (
  <CanvasView
    html={props.html}
    title={props.title === undefined || props.title === null ? "" : String(props.title)}
    height={props.height}
    weight={props.weight}
    send={props.send}
    actions={props.actions ?? []}
    // The binder makes a setter whether or not a value is bound; a frame's set is refused when none is.
    onSet={context.componentModel.properties.value === undefined ? null : (v) => props.setValue(v)}
    onAction={(name, ctx) => void context.dispatchAction({ event: { name, context: ctx } })}
    ref={accessibilityRef as Ref<HTMLElement> | undefined}
  />
));
