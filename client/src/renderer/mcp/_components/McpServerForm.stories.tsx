import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent, within } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { mcpAsks, SAMPLE_SERVERS } from "../../../../.storybook/mocks/mcpSamples.ts";
import { SAMPLE_PROVIDERS, SAMPLE_WORKSPACE, SETTINGS_STATUS } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { l10n } from "../../l10n.ts";
import { McpServerForm } from "./McpServerForm.tsx";

const m = l10n.mcp;

const [github, postgres, docsSearch, playwright] = SAMPLE_SERVERS as [(typeof SAMPLE_SERVERS)[number], (typeof SAMPLE_SERVERS)[number], (typeof SAMPLE_SERVERS)[number], (typeof SAMPLE_SERVERS)[number]];

const meta = {
  title: "MCP/McpServerForm",
  component: McpServerForm,
  args: { server: null, onSaved: fn(), onClose: fn() },
  argTypes: {
    server: { control: "select", options: ["new", ...SAMPLE_SERVERS.map((s) => s.id)], mapping: { new: null, ...Object.fromEntries(SAMPLE_SERVERS.map((s) => [s.id, s])) } },
  },
  parameters: {
    layout: "fullscreen",
    ...mocked({
      store: { status: SETTINGS_STATUS, workspaceDir: SAMPLE_WORKSPACE, providers: SAMPLE_PROVIDERS },
      bridge: { ask: mcpAsks() },
    }),
  },
} satisfies Meta<typeof McpServerForm>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A new server: the id follows the name until it is typed itself; Add waits for an id. */
export const New: Story = {};

/** A new server with its name typed: the id fills in. */
export const NewTyped: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.type(within(canvasElement).getByPlaceholderText(m.namePlaceholder), "Acme Tracker");
  },
};

/** Editing a command server with its arguments and environment; the id is fixed. */
export const EditCommand: Story = { args: { server: postgres } };

/** Editing a remote server: URL and headers in place of the command. */
export const EditRemote: Story = { args: { server: { ...github, headers: { "X-Team": "acme" } } } };

/** Given to two of the three harnesses. */
export const SomeHarnesses: Story = { args: { server: docsSearch } };

/** Given to none. */
export const NoHarnesses: Story = { args: { server: playwright } };

/** Remote, picked by changing the transport on a new server. */
export const SwitchToHttp: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: m.transport }));
    await userEvent.click(await within(document.body).findByText(m.transports.http!));
  },
};

/** No harnesses known yet: no checkboxes. */
export const NoProviders: Story = { parameters: mocked({ store: { providers: [] } }) };

/** The engine refused the save: the reason, and Save again. */
export const SaveRefused: Story = {
  args: { server: postgres },
  parameters: mocked({ bridge: { ask: { saveMcpServer: () => ({ ok: false, reason: "A server with this id already exists." }) } } }),
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: m.save }));
  },
};

/** Saving, while the engine works: Save is inert. */
export const Saving: Story = {
  args: { server: postgres },
  parameters: mocked({ bridge: { ask: { saveMcpServer: () => undefined } } }),
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: m.save }));
  },
};
