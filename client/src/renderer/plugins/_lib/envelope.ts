// The A2UI v1.0 envelopes a plugin's panel builds from its stored file.
// The agent never sends an envelope: the surface and catalog ids are ours.
import { DECK_CATALOG_ID, pluginSurfaceId, PROTOCOL_VERSION } from "./limits.ts";

export const createSurfaceOf = (id: string, components: Record<string, unknown>[], dataModel: Record<string, unknown>) => ({
  version: PROTOCOL_VERSION,
  createSurface: { surfaceId: pluginSurfaceId(id), catalogId: DECK_CATALOG_ID, sendDataModel: true, components, dataModel },
});

/** Puts [dataModel] whole on [id]'s surface. */
export const updateDataModelOf = (id: string, dataModel: Record<string, unknown>) => ({
  version: PROTOCOL_VERSION,
  updateDataModel: { surfaceId: pluginSurfaceId(id), path: "/", value: dataModel },
});

/** What a renderer's action carries, as web_core's `ActionPayload` holds it. */
type ActionFields = { name: string; surfaceId: string; sourceComponentId: string; timestamp: string; userMessage?: unknown; context?: Record<string, unknown> };

/** The v1.0 `action` envelope, keys in the protocol's order, `userMessage` only when it holds more than whitespace. */
export function actionEnvelopeOf(a: ActionFields): Record<string, unknown> {
  const message = typeof a.userMessage === "string" ? a.userMessage.trim() : "";
  return {
    version: PROTOCOL_VERSION,
    action: {
      name: a.name,
      surfaceId: a.surfaceId,
      sourceComponentId: a.sourceComponentId,
      timestamp: a.timestamp,
      ...(message ? { userMessage: message } : {}),
      context: contextOf(a.context),
    },
  };
}

/** A context value that resolved to nothing is null; JSON would drop an undefined one and its key with it. */
const contextOf = (context: Record<string, unknown> | undefined): Record<string, unknown> =>
  Object.fromEntries(Object.entries(context ?? {}).map(([k, v]) => [k, v === undefined ? null : v]));
