// The deck catalog's EChart: any Apache ECharts chart, from an option an
// agent or a plugin wrote, drawn in a sandboxed frame of its own (the one chart
// document, plugins/_lib/echartsFrame.ts) in the deck's inks. It follows the
// deck as it changes, and a chart ECharts cannot draw says why in a line.
import { createComponentImplementation } from "@a2ui/react";
import { useEffect, useMemo, useRef, useState, type Ref } from "react";

import { l10n } from "../../l10n.ts";
import { EChartApi, MAX_ECHART_HEIGHT, MIN_ECHART_HEIGHT } from "../_lib/apis.ts";
import { chartFrameUrl, chartTheme, deckInks, inDeckLook, withData, withDeckMarks, type ChartFrameEvent } from "../_lib/echartsFrame.ts";
import { weightStyle } from "../_lib/weight.ts";
import styles from "./EChart.module.scss";

const DEFAULT_HEIGHT = 280;

/** A count that goes up whenever the deck's inks may have changed: its theme, its vision, a custom theme, or the system's light or dark. */
export function useDeckChanges(): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const bump = () => setN((v) => v + 1);
    const watch = new MutationObserver(bump);
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-vision", "style"] });
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener("change", bump);
    return () => {
      watch.disconnect();
      scheme.removeEventListener("change", bump);
    };
  }, []);
  return n;
}

const isFrameEvent = (v: unknown): v is ChartFrameEvent => !!v && typeof v === "object" && (v as { type?: unknown }).type === "cs-echart";

function EChartView(props: { option: unknown; data: unknown; title: string; height: number | undefined; weight: unknown; ref: Ref<HTMLElement> | undefined }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const deck = useDeckChanges();
  const option = useMemo(() => inDeckLook(withData(props.option, props.data)), [props.option, props.data]);
  const height = Math.min(MAX_ECHART_HEIGHT, Math.max(MIN_ECHART_HEIGHT, Number(props.height) || DEFAULT_HEIGHT));

  useEffect(() => {
    let live = true;
    chartFrameUrl().then(
      (u) => live && setUrl(u),
      () => live && setUrl(null),
    );
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const heard = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || !isFrameEvent(e.data)) return;
      if (e.data.event === "ready") setReady(true);
      else if (e.data.event === "drawn") setError(null);
      else setError(String(e.data.message).slice(0, 300));
    };
    addEventListener("message", heard);
    return () => removeEventListener("message", heard);
  }, []);

  useEffect(() => {
    if (!ready) return;
    // The frame has an opaque origin, so "*" is the only target that reaches it; what goes is the option and the theme, nothing of the window's.
    const inks = deckInks(frame.current);
    frame.current?.contentWindow?.postMessage({ type: "cs-echart", option: withDeckMarks(option, inks.ground), theme: chartTheme(inks) }, "*");
  }, [ready, option, deck]);

  const label = props.title || l10n.plugins.user.echartLabel;
  return (
    <figure ref={props.ref as Ref<HTMLElement>} className={styles.chart} style={weightStyle(props.weight)}>
      {props.title && <figcaption className={styles.title}>{props.title}</figcaption>}
      {url === null ? (
        <span className={styles.note}>{l10n.plugins.user.echartUnavailable}</span>
      ) : (
        <div className={styles.body} style={{ height }}>
          {url && <iframe ref={frame} className={styles.frame} src={url} sandbox="allow-scripts" title={label} />}
        </div>
      )}
      {error && <span className={styles.note}>{l10n.plugins.user.echartFailed(error)}</span>}
    </figure>
  );
}

export const PluginEChart = createComponentImplementation(EChartApi, ({ props, accessibilityRef }) => (
  <EChartView
    option={props.option}
    data={props.data}
    title={props.title === undefined || props.title === null ? "" : String(props.title)}
    height={props.height}
    weight={props.weight}
    ref={accessibilityRef as Ref<HTMLElement> | undefined}
  />
));
