import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { deckFrame, WORKSPACE_DIR } from "../../../.storybook/samples/deck.tsx";
import {
  BUG_FORM,
  CHECKLIST,
  DASHBOARD,
  MEDIA,
  pluginAsks,
  pluginStore,
  OPEN_PRS,
  OWNER,
  SPRINT,
  summaryOf,
  userPlugin,
} from "../../../.storybook/samples/plugins.tsx";
import type { UserPlugin } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import { loadUserPlugins } from "./_lib/userPlugins.ts";
import { PluginPanel } from "./PluginPanel.tsx";

const withPlugins = (plugins: UserPlugin[], store = pluginStore()) => mocked({ store, bridge: { ask: pluginAsks(plugins) } });

/** The saves and actions a panel sends, watched by the stories that drive it. */
const savePluginData = fn(pluginAsks().savePluginData);
const pluginAction = fn(pluginAsks().pluginAction);

/**
 * A user plugin's deck panel: the plugin read whole from the engine (`plugin`), drawn
 * on the strict deck catalog, under the line naming the thread that made it.
 * Typing saves half a second after the last change; a Button's event goes
 * to that thread as a chat turn.
 */
const meta = {
  title: "Plugins/PluginPanel",
  component: PluginPanel,
  decorators: [deckFrame(380, 600)],
  args: { pluginId: OPEN_PRS.id },
  argTypes: { pluginId: { control: "select", options: [OPEN_PRS, CHECKLIST, DASHBOARD, BUG_FORM, SPRINT, MEDIA].map((m) => m.id) } },
  parameters: { layout: "centered", ...mocked({ store: pluginStore(), bridge: { ask: { ...pluginAsks(), savePluginData, pluginAction } } }) },
} satisfies Meta<typeof PluginPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The guide's open-PRs panel: a List of Cards from the data model, a Refresh for the agent, and the thread that made it in the foot. */
export const OpenPrs: Story = {
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(l10n.plugins.user.madeBy(OWNER.title ?? ""))).toBeVisible();
  },
};

/** A checklist that keeps what was ticked. */
export const Checklist: Story = { args: { pluginId: CHECKLIST.id } };

/** Every display component: a release dashboard. */
export const Dashboard: Story = { args: { pluginId: DASHBOARD.id } };

/** Every control: a bug report form. */
export const Form: Story = { args: { pluginId: BUG_FORM.id } };

/** Tabs, Cards, Lists and a Modal: a sprint board. */
export const SprintBoard: Story = { args: { pluginId: SPRINT.id } };

/** Pictures, a clip and a track. */
export const Media: Story = { args: { pluginId: MEDIA.id } };

/** The plugin is still being read: the panel stays blank, with no foot until it knows the owner. */
export const Reading: Story = { parameters: mocked({ bridge: { ask: { plugin: () => undefined } } }) };

/** A plugin saved with no components yet. */
export const Empty: Story = {
  args: { pluginId: "blank" },
  parameters: withPlugins([userPlugin("blank", "Blank", [], {})]),
};

/** A layout the strict catalog refuses: the panel says why rather than drawing part of it. */
export const Broken: Story = {
  args: { pluginId: "charts" },
  parameters: withPlugins([userPlugin("charts", "Charts", [{ id: "root", component: "Chart", series: [3, 1, 4] }], {})]),
};

/** A data model past the limits (128 KB) is held back before any validator sees it. */
export const OverLimit: Story = {
  args: { pluginId: "huge" },
  parameters: withPlugins([userPlugin("huge", "Huge", [{ id: "root", component: "Text", text: { "@path": "/log" } }], { log: "x".repeat(140_000) })]),
};

/** The thread that made it has been deleted: actions have nowhere to go, and the foot says so. */
export const OwnerGone: Story = { parameters: withPlugins([OPEN_PRS], pluginStore({ threads: [] })) };

/** Made by a thread with no title yet. */
export const UntitledOwner: Story = { parameters: withPlugins([OPEN_PRS], pluginStore({ threads: [{ ...OWNER, title: "" }] })) };

/** Typing into the form saves the data model half a second after the last key, over the revision the panel showed. */
export const SavesWhatIsTyped: Story = {
  args: { pluginId: BUG_FORM.id },
  play: async ({ canvasElement }) => {
    await userEvent.type(await within(canvasElement).findByRole("textbox", { name: "Title" }), "Sign-in loops on Safari");
    await waitFor(() => expect(savePluginData).toHaveBeenCalledWith(expect.objectContaining({ pluginId: BUG_FORM.id, revision: BUG_FORM.revision })), { timeout: 3000 });
  },
};

/** Refresh sends its event, with the whole data model, to the thread that made the panel. */
export const SendsAnAction: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(pluginAction).toHaveBeenCalledWith(expect.objectContaining({ pluginId: OPEN_PRS.id, workspaceDir: WORKSPACE_DIR })));
  },
};

/** Whether the agent has written new data, for [AgentWritesData]. */
let agentWrote = false;
const AGENT_CHECKLIST: UserPlugin = {
  ...CHECKLIST,
  revision: CHECKLIST.revision + 1,
  dataModel: { ...CHECKLIST.dataModel, done_share: 0.75, items: (CHECKLIST.dataModel.items as { label: string }[]).map((item, i) => ({ ...item, done: i < 3 })) },
};
const checklistNow = () => (agentWrote ? AGENT_CHECKLIST : CHECKLIST);

/** The agent ticks a step (plugin_update_data): the list's revision moves, and the panel takes the new data in place. */
export const AgentWritesData: Story = {
  args: { pluginId: CHECKLIST.id },
  parameters: mocked({
    bridge: {
      ask: {
        plugins: () => ({ type: "plugins", workspaceDir: WORKSPACE_DIR, plugins: [summaryOf(checklistNow())] }),
        plugin: () => ({ type: "plugin", workspaceDir: WORKSPACE_DIR, plugin: checklistNow() }),
      },
    },
  }),
  beforeEach: () => {
    agentWrote = false;
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const bar = await canvas.findByRole("progressbar", { name: "Done" });
    await waitFor(() => expect(bar).toHaveAttribute("aria-valuenow", "0.5"));
    await loadUserPlugins();
    agentWrote = true;
    await loadUserPlugins();
    await waitFor(() => expect(canvas.getByRole("progressbar", { name: "Done" })).toHaveAttribute("aria-valuenow", "0.75"));
  },
};
