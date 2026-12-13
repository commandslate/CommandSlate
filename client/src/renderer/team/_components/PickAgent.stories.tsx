import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";

import { mocked, type AskHandler } from "../../../../.storybook/mocks/index.ts";
import { ACME, MATE_SCOPER, PROVIDERS, SIDEBAR_STATUS, sidebarStore } from "../../../../.storybook/samples/sidebar.tsx";
import type { Provider } from "../../../engine/wire.ts";
import { PickAgent } from "./PickAgent.tsx";

/** The Team page's body at a window's height, as the chooser fills it. */
const inPage: Decorator = (Story) => (
  <div style={{ height: "100vh", minHeight: 420, display: "flex" }}>
    <Story />
  </div>
);

const waiting = { ...MATE_SCOPER, pickAgent: true };

/** Every agent offered (trun2), and the list the recheck on opening reads (prov1). */
function engine(providers: Provider[]) {
  const listed: AskHandler<"providers"> = () => ({ type: "providers", providers });
  const team: AskHandler<"listTeam"> = () => ({ type: "team", workspaceDir: ACME.workspaceDir, teammates: [waiting] });
  return mocked({
    store: { ...sidebarStore({ view: "team", teammateId: waiting.id, team: [waiting], providers }), status: { ...SIDEBAR_STATUS, capabilities: [...SIDEBAR_STATUS.capabilities, "prov1", "trun2"] } },
    bridge: { ask: { providers: listed, listTeam: team } },
  });
}

const ALL = PROVIDERS;

/**
 * A teammate with no agent yet, opened: the workspace's first Scoper where
 * the machine has none or several of the agents' CLIs. A pick asks
 * `saveTeammate` with the agent; unanswered, the tiles stay off.
 */
const meta = {
  title: "Team/PickAgent",
  component: PickAgent,
  decorators: [inPage],
  parameters: { layout: "fullscreen", ...engine(ALL) },
  args: { name: waiting.name },
} satisfies Meta<typeof PickAgent>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Several CLIs installed: a tile each, the agent's mark over its name. */
export const Default: Story = {};
/** Two installed: two tiles. */
export const Two: Story = { parameters: engine(ALL.filter((p) => p.id !== "antigravity")) };

/** No CLI found: the agents it could run on, faded, what to install, and a way to look again. */
export const NoneInstalled: Story = { parameters: engine(ALL.map((p) => ({ ...p, installed: false }))) };

export const LongName: Story = { args: { name: "Release notes and changelog keeper for the platform team" } };

/** The light theme: each mark in its light cut. */
export const Light: Story = { globals: { theme: "light" } };
