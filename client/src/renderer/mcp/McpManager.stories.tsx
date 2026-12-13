import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent, within } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { mcpAsks, SAMPLE_SERVERS } from "../../../.storybook/mocks/mcpSamples.ts";
import { SAMPLE_PROVIDERS, SAMPLE_WORKSPACE, SETTINGS_STATUS } from "../../../.storybook/mocks/settingsEngine.tsx";
import { l10n } from "../l10n.ts";
import { McpManager } from "./McpManager.tsx";

const m = l10n.mcp;

const click = (name: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await userEvent.click(await within(canvasElement).findByRole("button", { name }));
};

const meta = {
  title: "MCP/McpManager",
  component: McpManager,
  args: { onClose: fn() },
  argTypes: { startAt: { control: "inline-radio", options: [undefined, "catalogue"] } },
  parameters: {
    layout: "fullscreen",
    ...mocked({
      store: { status: SETTINGS_STATUS, workspaceDir: SAMPLE_WORKSPACE, providers: SAMPLE_PROVIDERS },
      bridge: { ask: mcpAsks() },
    }),
  },
} satisfies Meta<typeof McpManager>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * CommandSlateMCP, then the workspace's servers: one signing in with Claude
 * Code, one with secrets, one for a folder and two harnesses, one off and
 * given to no harness. The switches, edit and remove all work.
 */
export const Servers: Story = {};

/** Only CommandSlateMCP. */
export const Empty: Story = { parameters: mocked({ bridge: { ask: mcpAsks([]) } }) };

/** Waiting for the engine's list: the catalogue button waits too. */
export const Loading: Story = { parameters: mocked({ bridge: { ask: { mcpServers: () => undefined } } }) };

/** The list could not be read. */
export const LoadFailed: Story = { parameters: mocked({ bridge: { ask: { mcpServers: () => ({ ok: false, reason: "The workspace's MCP file could not be read." }) } } }) };

/** A switch the engine refused: the reason under the list. */
export const ToggleRefused: Story = {
  parameters: mocked({ bridge: { ask: { setMcpServerEnabled: () => ({ ok: false, reason: "The workspace's MCP file is read-only." }) } } }),
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("switch", { name: m.enabled(SAMPLE_SERVERS[0]!.name) }));
  },
};

/** Removing a server asks first. */
export const ConfirmRemove: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click((await within(canvasElement).findAllByRole("button", { name: m.remove }))[0]!);
  },
};

/** Opened straight on the catalogue, as the composer's + menu does. */
export const StartAtCatalogue: Story = { args: { startAt: "catalogue" } };

/** The catalogue, reached from the list. */
export const ToCatalogue: Story = { play: click(m.addFromCatalogue) };

/** Add manually opens an empty form. */
export const AddManually: Story = { play: click(m.addManually) };

/** Edit opens the form on that server. */
export const Edit: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click((await within(canvasElement).findAllByRole("button", { name: m.edit }))[1]!);
  },
};

/** In the light theme. */
export const Light: Story = { globals: { theme: "light" } };
