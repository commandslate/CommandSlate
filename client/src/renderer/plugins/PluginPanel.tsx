// A user plugin's deck panel: its A2UI surface drawn with the deck catalog,
// under the line that says which thread made it. The surface is built anew
// only when the plugin's layout changes (componentsRevision); an agent's new
// data replaces the data model in place, and wins over anything typed but
// not yet saved. What the operator types or ticks is saved half a second
// after the last change, over the revision the panel showed. An action goes
// to the thread that made the plugin, as a chat turn.
import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import { MessageProcessor, STRICT_VALIDATION, type ActionPayload, type ProcessableMessage, type SurfaceModel } from "@a2ui/web_core/v1_0";
import { Component, useEffect, useRef, useState, type ReactNode } from "react";

import type { UserPlugin } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import { useStore } from "../store.ts";
import { Note } from "../ui/Text.tsx";
import { deckCatalog } from "./_lib/catalog.ts";
import { actionEnvelopeOf, createSurfaceOf, updateDataModelOf } from "./_lib/envelope.ts";
import { BROKEN, dataWithinLimits, mediaBindingsOk, pluginSurfaceId, overLimit } from "./_lib/limits.ts";
import { holdPlugin, savePluginData, sendPluginAction, useUserPlugins } from "./_lib/userPlugins.ts";
import styles from "./PluginPanel.module.scss";

/** How long after the operator's last change their data is saved. */
const SAVE_AFTER_MS = 500;

/** A surface; or why it cannot be drawn, as the renderer said it or as a broken-reason code; or nothing to draw. */
type Built =
  | { key: string; surface: SurfaceModel<ReactCatalogComponent> }
  | { key: string; error: string }
  | { key: string; broken: string }
  | { key: string; empty: true };

/** The data a panel showed and saves over, and its save in flight. */
type Sync = { revision: number; saving: boolean; again: boolean; timer: number | null; applying: boolean };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A stored file's envelope, unchecked until the processor validates it against the strict catalog. */
const asMessage = (envelope: object) => envelope as unknown as ProcessableMessage;

/**
 * Builds [plugin]'s surface, or says why it cannot be drawn; the strict catalog
 * refuses any component or property it does not declare. An error the
 * surface raises later, on new data, goes to [onLateError].
 */
function build(
  plugin: UserPlugin,
  onAction: (action: ActionPayload) => void,
  onLateError: (error: string) => void,
):
  | { processor: MessageProcessor<ReactCatalogComponent>; surface: SurfaceModel<ReactCatalogComponent> }
  | { error: string }
  | { broken: string }
  | { empty: true } {
  const limit = overLimit(plugin.components, plugin.dataModel);
  if (limit) return { broken: limit };
  // A file written past the guard is held to its media rule: nothing the operator types may reach a host.
  if (!mediaBindingsOk(plugin.components)) return { broken: BROKEN.media };
  const errors: string[] = [];
  let created = false;
  const processor = new MessageProcessor<ReactCatalogComponent>([deckCatalog], onAction, {
    version: "v1.0",
    validationConfig: STRICT_VALIDATION,
    reportErrorsOnly: true,
    errorHandler: (e) => {
      const line = e.error.path ? `${e.error.path}: ${e.error.message}` : e.error.message;
      if (created) onLateError(line);
      else errors.push(line);
    },
  });
  processor.processMessages([asMessage(createSurfaceOf(plugin.id, plugin.components, plugin.dataModel))]);
  created = true;
  const surface = processor.getSurface(pluginSurfaceId(plugin.id));
  if (errors.length > 0 || !surface) {
    processor.dispose();
    return errors.length > 0 ? { error: errors[0] } : { empty: true };
  }
  return { processor, surface };
}

/**
 * Holds a throw in a plugin's drawing to its own panel, as a broken panel,
 * rather than blanking the window; a new layout (a new key) tries again.
 */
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
 * [inChat]: drawn in the chat that made it, with no "Made by" line and a
 * capped height. [inSidebar]: drawn in the thread sidebar, the same but
 * smaller.
 */
export function PluginPanel(props: { pluginId: string; inChat?: boolean; inSidebar?: boolean }) {
  const { pluginId } = props;
  const plugin = useUserPlugins((s) => s.bodies[pluginId]);
  const unread = useUserPlugins((s) => s.failed[pluginId]);
  const ownerId = plugin?.createdBy.threadId;
  const owner = useStore((s) => (ownerId ? s.threads.find((t) => t.id === ownerId) : undefined));
  const [built, setBuilt] = useState<Built | null>(null);
  /** The first error new data raised on a built surface; the next data that goes in clears it. */
  const [dataError, setDataError] = useState<string | null>(null);
  const sync = useRef<Sync>({ revision: 0, saving: false, again: false, timer: null, applying: false });
  const surfaceRef = useRef<SurfaceModel<ReactCatalogComponent> | null>(null);
  const processorRef = useRef<MessageProcessor<ReactCatalogComponent> | null>(null);

  useEffect(() => holdPlugin(pluginId), [pluginId]);

  const empty = !!plugin && plugin.components.length === 0;
  const key = plugin && !empty ? `${plugin.id}:${plugin.componentsRevision}` : null;
  useEffect(() => {
    if (!plugin || !key) return;
    const s = sync.current;
    s.revision = plugin.revision;
    setDataError(null);
    const made = build(
      plugin,
      (action) => {
        if (!surfaceRef.current) return;
        const envelope = actionEnvelopeOf(action);
        // Typing not yet saved is saved first, so the turn and the file agree on what the operator wrote.
        void (async () => {
          if (s.timer !== null) {
            window.clearTimeout(s.timer);
            await save();
          }
          const surface = surfaceRef.current;
          if (surface) await sendPluginAction(pluginId, envelope, surface.dataModel.get("/") as Record<string, unknown>);
        })();
      },
      (error) => setDataError((was) => was ?? error),
    );
    if (!("surface" in made)) return setBuilt({ key, ...made });

    const save = async (): Promise<void> => {
      s.timer = null;
      if (s.saving) return void (s.again = true);
      const data = made.surface.dataModel.get("/") as Record<string, unknown>;
      if (!dataWithinLimits(data)) return;
      s.saving = true;
      const revision = await savePluginData(pluginId, s.revision, data);
      s.saving = false;
      if (revision !== null) s.revision = revision;
      if (s.again) {
        s.again = false;
        void save();
      }
    };
    const edited = made.surface.dataModel.subscribe("/", () => {
      if (s.applying) return;
      if (s.timer !== null) window.clearTimeout(s.timer);
      s.timer = window.setTimeout(() => void save(), SAVE_AFTER_MS);
    });
    surfaceRef.current = made.surface;
    processorRef.current = made.processor;
    setBuilt({ key, surface: made.surface });
    return () => {
      edited.unsubscribe();
      // Typing not yet saved is saved now, read before the processor goes.
      if (s.timer !== null) {
        window.clearTimeout(s.timer);
        const data = made.surface.dataModel.get("/") as Record<string, unknown>;
        if (dataWithinLimits(data)) void savePluginData(pluginId, s.revision, data);
      }
      s.timer = null;
      s.again = false;
      surfaceRef.current = null;
      processorRef.current = null;
      made.processor.dispose();
    };
    // Built again only for a new layout; new data goes in below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // An agent's write to the data alone: it goes in place, and an edit not yet saved gives way to it.
  // While a save is in flight the new revision is that save's own; an agent's write then fails it, and the reread comes here again.
  useEffect(() => {
    const surface = surfaceRef.current;
    const processor = processorRef.current;
    const s = sync.current;
    if (!plugin || !surface || !processor || built?.key !== key || s.saving || plugin.revision === s.revision) return;
    s.revision = plugin.revision;
    if (same(surface.dataModel.get("/"), plugin.dataModel)) return;
    // Held to the limits before the schema validator sees it, as a new layout is in build(); the panel shows it broken meanwhile.
    if (!dataWithinLimits(plugin.dataModel)) return;
    if (s.timer !== null) window.clearTimeout(s.timer);
    s.timer = null;
    s.again = false;
    s.applying = true;
    setDataError(null);
    try {
      processor.processMessages([asMessage(updateDataModelOf(pluginId, plugin.dataModel))]);
    } finally {
      s.applying = false;
    }
  }, [plugin, built, key, pluginId]);

  const madeBy = owner ? l10n.plugins.user.madeBy(owner.title || l10n.untitled) : plugin ? l10n.plugins.user.madeByGone : null;
  const ready = built && built.key === key ? built : null;
  const broken = ready && "broken" in ready ? ready.broken : plugin && !empty ? overLimit(plugin.components, plugin.dataModel) : null;
  const error = broken === null ? (ready && "error" in ready ? ready.error : dataError) : null;
  const shown = broken === null && error === null;
  return (
    <div
      className={styles.panel}
      data-panel={props.inSidebar ? `sidebar-plugin-${pluginId}` : props.inChat ? `chat-plugin-${pluginId}` : `plugin-${pluginId}`}
      data-in-chat={props.inChat || undefined}
      data-in-sidebar={props.inSidebar || undefined}
    >
      <div className={styles.body}>
        {!plugin && <Note>{unread === undefined ? l10n.plugins.user.panelLoading : l10n.plugins.user.panelUnread(unread)}</Note>}
        {(empty || (ready && "empty" in ready)) && <Note>{l10n.plugins.user.panelEmpty}</Note>}
        {broken !== null && (
          <Note>
            {l10n.plugins.user.panelBrokenFile}
            <br />
            {l10n.plugins.user.brokenReason(broken)}
          </Note>
        )}
        {error !== null && <Note>{l10n.plugins.user.panelBroken(error)}</Note>}
        {ready && "surface" in ready && shown && (
          <Contained key={ready.key}>
            <A2uiSurface surface={ready.surface} />
          </Contained>
        )}
      </div>
      {madeBy && !props.inChat && !props.inSidebar && <div className={styles.foot}>{madeBy}</div>}
    </div>
  );
}
