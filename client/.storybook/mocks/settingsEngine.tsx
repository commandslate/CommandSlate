// What the Settings, MCP server and agent stories share: an engine that keeps
// the app's settings and one workspace's settings as a story changes them, a
// status that serves what those pages check for, sample harnesses, and the
// column a settings page sits in.
import type { Decorator } from "@storybook/react-vite";

import type { Provider, Reply } from "../../src/engine/wire.ts";
import type { Answer, EngineStatus } from "../../src/shared/bridge.ts";
import { getState } from "../../src/renderer/store.ts";
import { ANTIGRAVITY } from "../fixtures/antigravity.ts";
import { SAMPLE_STATUS, type BridgeMock } from "./bridge.ts";

type Asks = NonNullable<BridgeMock["ask"]>;

/**
 * [reply] sent whole as `{ ok: true, reply }`. A reply with an `ok` field of
 * its own would otherwise be read by the bridge mock as a whole Answer and lose its body.
 */
export const answered = (reply: Reply): Answer => ({ ok: true, reply });

/** The open workspace in every settings story that needs one. */
export const SAMPLE_WORKSPACE = "/Users/sample/Workspaces/acme";

/** The sample status serving exactly [capabilities]. */
export const statusWith = (...capabilities: string[]): EngineStatus => ({ ...SAMPLE_STATUS, capabilities });

/** Every capability a settings page, the MCP dialog or the agents dialog checks. */
export const SETTINGS_STATUS = statusWith("set1", "wset1", "wtm2", "mcp1", "gtw1", "tauto2");

/** The three harnesses, each with a short model list, as the engine names them. */
export const SAMPLE_PROVIDERS: Provider[] = [
  {
    id: "claude",
    name: "Claude Code",
    installed: true,
    takesTurns: true,
    steer: "join",
    models: [
      { id: "opus", name: "Opus", primary: true },
      { id: "sonnet", name: "Sonnet", primary: true },
      { id: "haiku", name: "Haiku", primary: true },
    ],
    efforts: ["low", "medium", "high"],
  },
  {
    id: "codex",
    name: "Codex",
    installed: true,
    takesTurns: true,
    steer: "native",
    models: [
      { id: "gpt-codex",name: "GPT Codex", primary: true },
      { id: "gpt-codex-mini", name: "GPT Codex mini", primary: true },
    ],
    efforts: ["low", "medium", "high"],
  },
  { id: "grok", name: "Grok", installed: true, takesTurns: false, steer: "none", models: [{ id: "grok-code", name: "Grok Code", primary: true }], efforts: [] },
  ANTIGRAVITY,
];

/** [base] with [patch] written over it; a null in the patch clears its key, as the engine stores it. */
function merged(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = value;
  }
  return out;
}

/** `settings` and `setSettings` over the store's own settings, so a switch moves as it is clicked. */
export const appSettingsAsks: Asks = {
  settings: () => ({ type: "settings", values: getState().settings }),
  setSettings: (body) => ({ type: "settings", values: merged(getState().settings, body.values) }),
};

/**
 * One workspace's settings: [values] as stored and [defaults] for the
 * built-in prompts. Every read starts again from [values], so a story opened
 * a second time shows what it was given rather than what was clicked.
 */
export function workspaceSettingsAsks(values: Record<string, unknown> = {}, defaults: Record<string, string> = {}): Asks {
  let kept = { ...values };
  return {
    workspaceSettings: () => {
      kept = { ...values };
      return { type: "workspaceSettings", values: kept, defaults };
    },
    setWorkspaceSettings: (body) => {
      kept = merged(kept, body.values);
      return { type: "workspaceSettings", values: kept, defaults };
    },
  };
}

/** A settings page's column, as the dialog's page lays its groups out. */
export const settingsColumn: Decorator = (Story) => (
  <div style={{ width: "min(780px, 100%)", display: "flex", flexDirection: "column", gap: "var(--cs-space-xl)" }}>
    <Story />
  </div>
);
