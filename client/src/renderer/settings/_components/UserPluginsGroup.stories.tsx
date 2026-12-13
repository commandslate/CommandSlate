import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";

import { clickFirst, clickInPage } from "../../../../.storybook/fixtures/play.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { BROKEN_SUMMARY, CHECKLIST, pluginAsks, pluginStore, OPEN_PRS, SAMPLE_PLUGINS, summaryOf, userPlugin, withPluginList } from "../../../../.storybook/samples/plugins.tsx";
import { l10n } from "../../l10n.ts";
import { UserPluginsGroup } from "./UserPluginsGroup.tsx";

/** A plugin the operator switched off, and one whose thread has since been deleted. */
const SWITCHED_OFF = summaryOf(userPlugin("standup-notes", "Stand-up notes", [], {}, { description: "What each repo did since yesterday." }), { enabled: false });
const ORPHANED = summaryOf(userPlugin("deploy-log", "Deploy log", [], {}, { description: "The last ten deploys.", createdBy: { threadId: "t-deleted", harness: "codex" } }));

const user = l10n.plugins.user;

/**
 * Settings > Plugins, below the built-in ones: the panels the open workspace's
 * agents made, read from the engine's `plugins` once the page is up, each with
 * Show in deck, Delete and its switch.
 */
const meta = {
  title: "Settings/UserPluginsGroup",
  component: UserPluginsGroup,
  decorators: [withPluginList, settingsColumn],
  parameters: mocked({ store: pluginStore({ settings: {} }), bridge: { ask: pluginAsks(SAMPLE_PLUGINS, [SWITCHED_OFF, ORPHANED, BROKEN_SUMMARY]) } }),
} satisfies Meta<typeof UserPluginsGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every kind of row: on, switched off, made by a deleted thread, and a file that can't be shown. */
export const Default: Story = {};

/** None made yet: the note says how to ask for one. */
export const Empty: Story = { parameters: mocked({ bridge: { ask: pluginAsks([]) } }) };

/** No workspace open. */
export const NoWorkspace: Story = { parameters: mocked({ store: { workspaceDir: null } }) };

/** Not on a thread: Show in deck is inert and says why on hover. */
export const NotOnAThread: Story = { parameters: mocked({ store: { view: "projects", threadId: null } }) };

/** Only the two guide examples, with long descriptions that wrap. */
export const LongDescriptions: Story = {
  parameters: mocked({
    bridge: {
      ask: pluginAsks([
        { ...OPEN_PRS, description: "My open pull requests in this thread's repos, with who is reviewing each, what the checks say, and a button that copies the link." },
        { ...CHECKLIST, name: "A release checklist whose name runs right up to the limit", description: "Steps before tagging a release." },
      ]),
    },
  }),
};

/** Switching a plugin off: the engine keeps it in plugins/disabled.json and its tabs close in every deck. */
export const SwitchedOff: Story = {
  play: async (context) => {
    await clickFirst(`[data-setting="plugin.user.${OPEN_PRS.id}"]`)(context);
    await waitFor(() => expect(context.canvasElement.querySelector(`[data-setting="plugin.user.${OPEN_PRS.id}"]`)).toHaveAttribute("aria-checked", "false"));
  },
};

/** The engine refused the switch: its reason shows under the group. */
export const SwitchRefused: Story = {
  parameters: mocked({ bridge: { ask: { setPluginEnabled: () => ({ ok: false, reason: "plugins/disabled.json is read-only." }) } } }),
  play: async (context) => {
    await clickFirst(`[data-setting="plugin.user.${OPEN_PRS.id}"]`)(context);
    await expect(await within(context.canvasElement).findByText("plugins/disabled.json is read-only.")).toBeVisible();
  },
};

/** Delete asks first. */
export const DeleteConfirm: Story = {
  play: async (context) => {
    await clickFirst(`[data-action="plugin-user-delete-${OPEN_PRS.id}"]`)(context);
    await expect(await within(document.body).findByText(user.deleteTitle(OPEN_PRS.name))).toBeVisible();
  },
};

/** Deleted: the row goes. */
export const Deleted: Story = {
  play: async (context) => {
    await clickFirst(`[data-action="plugin-user-delete-${OPEN_PRS.id}"]`)(context);
    await clickInPage('[data-action="confirm"]')(context);
    await waitFor(() => expect(context.canvasElement.querySelector(`[data-action="plugin-user-delete-${OPEN_PRS.id}"]`)).toBeNull());
  },
};

/** The engine refused the delete: the confirm stays open and says why. */
export const DeleteRefused: Story = {
  parameters: mocked({ bridge: { ask: { deletePlugin: () => ({ ok: false, reason: "plugins/open-prs.json could not be removed." }) } } }),
  play: async (context) => {
    await clickFirst(`[data-action="plugin-user-delete-${OPEN_PRS.id}"]`)(context);
    await clickInPage('[data-action="confirm"]')(context);
    await expect(await within(document.body).findByText("plugins/open-prs.json could not be removed.")).toBeVisible();
  },
};
