// One of an installed plugin's surfaces (a page, or a deck widget) as its
// logic last rendered it, drawn with the page catalog. The processor is made
// once per surface; each render upserts its components and each data write
// replaces the model, so what the operator has open is never torn down. An
// action, and every edit to the data model, goes to the plugin's logic.
import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import { MessageProcessor, STRICT_VALIDATION, type ProcessableMessage, type SurfaceModel } from "@a2ui/web_core/v1_0";
import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { PROTOCOL_VERSION } from "../../plugins/_lib/limits.ts";
import { Note } from "../../ui/Text.tsx";
import { PageContextValue, type PageContext } from "../_lib/pageContext.ts";
import { PAGE_CATALOG_ID, pageCatalog } from "../_lib/pageCatalog.ts";
import { liveData, surfaceKey, usePlugins } from "../_lib/plugins.ts";
import { emitTo, requestPlugin } from "../_lib/runtime.ts";

/** How long after the operator's last edit the model goes to the plugin. */
const EDITS_AFTER_MS = 80;

/** The component a surface starts from: the logic names its root `root`. */
const ROOT = "root";

/**
 * Strict, except that a component left unreachable from root is allowed: renders
 * only upsert and the processor keeps every component it was sent, so a page
 * that swaps what root holds (a sign-in screen for the list) leaves the old one
 * behind, undrawn.
 */
const VALIDATION = { ...STRICT_VALIDATION, allowOrphanComponents: true };

const asMessage =(m: object) => m as unknown as ProcessableMessage;

class Contained extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(e: unknown) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  render() {
    return this.state.error === null ? this.props.children : <Note>{l10n.plugins.user.panelBroken(this.state.error)}</Note>;
  }
}

/**
 * [onAction] sees each action first, and keeps it from the plugin by
 * answering true: a dialog's body closes it on `submit` and `cancel`.
 */
export function PluginSurface(props: { plugin: string; surface: string; onAction?: (name: string, context: Record<string, unknown>) => boolean }) {
  const { plugin, surface } = props;
  const key = surfaceKey(plugin, surface);
  const model = usePlugins((s) => s.surfaces[key]);
  const surfaceId = `plugin:${key}`;
  const [error, setError] = useState<string | null>(null);
  const built = useRef<{ processor: MessageProcessor<ReactCatalogComponent>; surface: SurfaceModel<ReactCatalogComponent> } | null>(null);
  const sent = useRef({ version: 0, dataVersion: 0, timer: null as number | null, applying: false });
  const [, redraw] = useState(0);
  const intercept = useRef(props.onAction);
  intercept.current = props.onAction;

  const context = useMemo<PageContext>(
    () => ({
      plugin,
      surface,
      emit: (name, ctx) => {
        if (intercept.current?.(name, ctx ?? {})) return;
        emitTo(plugin, "action", { page: surface, name, context: ctx ?? {} });
      },
      request: (name, args) => requestPlugin(plugin, name, args, surface),
    }),
    [plugin, surface],
  );

  // Made once per surface.
  useEffect(() => {
    const processor = new MessageProcessor<ReactCatalogComponent>(
      [pageCatalog],
      (action) => {
        if (intercept.current?.(action.name, action.context ?? {})) return;
        emitTo(plugin, "action", { page: surface, name: action.name, context: action.context ?? {}, source: action.sourceComponentId });
      },
      { version: "v1.0", validationConfig: VALIDATION, reportErrorsOnly: true, errorHandler: (e) => setError(e.error.path ? `${e.error.path}: ${e.error.message}` : e.error.message) },
    );
    // No components here: the protocol refuses an empty list, and they come with the first render.
    processor.processMessages([asMessage({ version: PROTOCOL_VERSION, createSurface: { surfaceId, catalogId: PAGE_CATALOG_ID, sendDataModel: true, dataModel: {} } })]);
    const made = processor.getSurface(surfaceId);
    if (!made) return () => processor.dispose();
    built.current = { processor, surface: made };
    const read = () => made.dataModel.get("/") as Record<string, unknown>;
    liveData.set(key, read);
    sent.current = { version: 0, dataVersion: 0, timer: null, applying: false };
    // The operator's edits go back to the logic, gathered.
    const watch = made.dataModel.subscribe?.("/", () => {
      const s = sent.current;
      if (s.applying) return;
      if (s.timer !== null) window.clearTimeout(s.timer);
      s.timer = window.setTimeout(() => {
        s.timer = null;
        emitTo(plugin, "data", { page: surface, value: made.dataModel.get("/") });
      }, EDITS_AFTER_MS);
    });
    redraw((n) => n + 1);
    return () => {
      if (sent.current.timer !== null) window.clearTimeout(sent.current.timer);
      watch?.unsubscribe?.();
      built.current = null;
      if (liveData.get(key) === read) liveData.delete(key);
      processor.dispose();
    };
  }, [plugin, surface]);

  // Each render and data write, in.
  useEffect(() => {
    const b = built.current;
    if (!b || !model) return;
    const s = sent.current;
    const messages: object[] = [];
    if (model.version !== s.version) {
      messages.push({ version: PROTOCOL_VERSION, updateComponents: { surfaceId, components: Object.values(model.components) } });
      s.version = model.version;
    }
    if (model.dataVersion !== s.dataVersion) {
      // Flush any pending operator edit before overwriting the data model from the plugin, so a background render never swallows a click.
      if (s.timer !== null) {
        window.clearTimeout(s.timer);
        s.timer = null;
        emitTo(plugin, "data", { page: surface, value: b.surface.dataModel.get("/") });
      }
      messages.push({ version: PROTOCOL_VERSION, updateDataModel: { surfaceId, path: "/", value: model.data } });
      s.dataVersion = model.dataVersion;
    }
    if (messages.length === 0) return;
    setError(null);
    s.applying = true;
    try {
      b.processor.processMessages(messages.map(asMessage));
    } finally {
      s.applying = false;
    }
  });

  const b = built.current;
  if (!model || !(ROOT in model.components)) return null;
  return (
    <PageContextValue.Provider value={context}>
      {error && <Note>{l10n.plugins.user.panelBroken(error)}</Note>}
      <Contained key={key}>{b && <A2uiSurface surface={b.surface} />}</Contained>
    </PageContextValue.Provider>
  );
}
