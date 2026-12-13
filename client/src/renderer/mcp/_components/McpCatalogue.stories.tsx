import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent, within } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { mcpAsks, SAMPLE_CATALOG, SAMPLE_LISTING } from "../../../../.storybook/mocks/mcpSamples.ts";
import { SAMPLE_WORKSPACE, SETTINGS_STATUS } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { l10n } from "../../l10n.ts";
import { McpCatalogue } from "./McpCatalogue.tsx";

const open = (name: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await userEvent.click(within(canvasElement).getByRole("button", { name: new RegExp(`^${name}`) }));
};

const meta = {
  title: "MCP/McpCatalogue",
  component: McpCatalogue,
  args: { listed: SAMPLE_LISTING, onAdded: fn(), onClose: fn() },
  argTypes: { listed: { control: "object" } },
  parameters: {
    layout: "fullscreen",
    ...mocked({ store: { status: SETTINGS_STATUS, workspaceDir: SAMPLE_WORKSPACE }, bridge: { ask: mcpAsks() } }),
  },
} satisfies Meta<typeof McpCatalogue>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every tile, its badge, and Added on the one already in the workspace. */
export const Tiles: Story = {};

/** Nothing added yet. */
export const NoneAdded: Story = { args: { listed: { servers: [], catalog: SAMPLE_CATALOG } } };

/** A catalogue with no tiles. */
export const EmptyCatalogue: Story = { args: { listed: { servers: [], catalog: [] } } };

/** A tile opened: what it runs, the runtime it needs, its notes and docs. */
export const TileSheet: Story = { play: open("Blender") };

/** A self-managed tile asks for its host. */
export const TileWithHost: Story = { play: open("GitLab") };

/** A tile already in the workspace says so. */
export const TileAlreadyAdded: Story = { play: open("GitHub") };

/** A tile with no notes and no runtime. */
export const TilePlain: Story = { play: open("Sentry") };

/** Adding, while the engine works. */
export const Adding: Story = {
  parameters: mocked({ bridge: { ask: { addMcpServer: () => undefined } } }),
  play: async (context) => {
    await open("Blender")(context);
    await userEvent.click(within(context.canvasElement).getByRole("button", { name: l10n.mcp.addToWorkspace }));
  },
};

/** The engine refused the add: the reason, and Add again. */
export const AddRefused: Story = {
  parameters: mocked({ bridge: { ask: { addMcpServer: () => ({ ok: false, reason: "uv is not installed on this machine." }) } } }),
  play: async (context) => {
    await open("Blender")(context);
    await userEvent.click(within(context.canvasElement).getByRole("button", { name: l10n.mcp.addToWorkspace }));
  },
};
