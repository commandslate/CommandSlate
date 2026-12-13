// A plugin's connectors (`contributes.connectors`): remote MCP servers it
// pins under the composer's + > Connectors, each switched on and off by the
// operator like the built-in ones. Remote only, by design: a plugin may be an
// agent's work, and a connector that ran a local command would run it on the
// operator's click. Decoded with Effect Schema, so a bad one is refused at
// install with the field it failed on.
import { Result, Schema } from "effect";

/** How many connectors one plugin may pin. */
export const PLUGIN_CONNECTORS = 3;

const Id = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/), Schema.isMaxLength(40));

const Text = (max: number) => Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty(), Schema.isMaxLength(max));

/** An `https://` URL with a host: never plain http, a file or a command. */
const Https = Schema.String.check(
  Schema.isMaxLength(500),
  Schema.makeFilter((url: string) => {
    try {
      const parsed = new URL(url);
      return (parsed.protocol === "https:" && parsed.hostname !== "") || "must be an https:// URL";
    } catch {
      return "must be an https:// URL";
    }
  }),
);

const IconName = Text(64);

/** A Lucide name, or `{ lucide, material, phosphor }` names, as the manifest's other icons. */
const Icon = Schema.Union([
  IconName,
  Schema.Struct({ lucide: Schema.optionalKey(IconName), material: Schema.optionalKey(IconName), phosphor: Schema.optionalKey(IconName) }).check(Schema.isMinProperties(1)),
]);

export const PluginConnectorSpec = Schema.Struct({
  /** Unique in the plugin; its MCP server is saved as `<plugin id>-<id>`. */
  id: Id,
  /** The row's name in + > Connectors. */
  title: Text(40),
  /** The line under it: what agents get, and any catch worth knowing first. */
  hint: Text(120),
  /** The server's Streamable HTTP endpoint. */
  url: Https,
  icon: Schema.optionalKey(Icon),
  /** Where the operator reads about the server; the MCP servers manager links it. */
  docsUrl: Schema.optionalKey(Https),
});

export type PluginConnectorSpec = typeof PluginConnectorSpec.Type;

const PluginConnectors = Schema.Array(PluginConnectorSpec).check(
  Schema.isMaxLength(PLUGIN_CONNECTORS),
  Schema.makeFilter((list) => new Set(list.map((c) => c.id)).size === list.length || "two connectors share an id"),
);

const decode = Schema.decodeUnknownResult(PluginConnectors, { onExcessProperty: "error", errors: "first" });

/** Why [raw] is not a manifest's `contributes.connectors`, or null when it is one (or absent). */
export function connectorsProblem(raw: unknown): string | null {
  if (raw === undefined) return null;
  if (Array.isArray(raw) && raw.some((c) => c && typeof c === "object" && ("command" in c || "args" in c)))
    return "contributes.connectors are remote MCP servers (a url), never a local command";
  const decoded = decode(raw);
  return Result.isFailure(decoded) ? `contributes.connectors: ${decoded.failure.message.replace(/\n\s*/g, " ")}` : null;
}

/** The MCP server id a plugin's connector is saved under. */
export const connectorServerId = (pluginId: string, connectorId: string) => `${pluginId}-${connectorId}`;
