import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";

import { step } from "../../../../.storybook/fixtures/chat.ts";
import { mocked } from "../../../../.storybook/mocks/index.ts";
import { CHECKLIST_COMPONENTS, CHECKLIST_DATA, pluginAsks, pluginStore, OPEN_PRS, userPlugin, withPluginList } from "../../../../.storybook/samples/plugins.tsx";
import type { UserPlugin } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { ChatPluginCard } from "./ChatPluginCard.tsx";

const CHAT_CHECKLIST = userPlugin("chat-checklist", "Release checklist", CHECKLIST_COMPONENTS, CHECKLIST_DATA, { icon: "check", placement: { kind: "chat" } });

/** The `plugin_save` call that put [plugin] in the chat. */
const saved = (id: string) => step("mcp__commandslate-mcp__plugin_save", "Saved a plugin", id, 90, { chatPluginId: id });

const withPlugins = (plugins: UserPlugin[]) => mocked({ store: pluginStore(), bridge: { ask: pluginAsks(plugins) } });

/**
 * A plugin its agent saved into the chat, drawn live at its latest save: its
 * name, Open in deck, and the same panel a deck tab draws. A plugin switched
 * off or deleted leaves a line; one saved again as a deck tab falls back to
 * the plain step.
 */
const meta = {
  title: "Chat/ChatPluginCard",
  component: ChatPluginCard,
  decorators: [withPluginList, (Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { step: saved(CHAT_CHECKLIST.id), pluginId: CHAT_CHECKLIST.id },
  parameters: withPlugins([CHAT_CHECKLIST]),
} satisfies Meta<typeof ChatPluginCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The checklist, live in the chat, with Open in deck at the far right of its head. */
export const Drawn: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(l10n.plugins.user.chatOpenInDeck)).toBeVisible();
  },
};

/** Switched off in Settings > Plugins: a line says so. */
export const SwitchedOff: Story = {
  parameters: withPlugins([{ ...CHAT_CHECKLIST, enabled: false }]),
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(l10n.plugins.user.chatOff(CHAT_CHECKLIST.name))).toBeVisible();
  },
};

/** Deleted since: a line says so, and there is nothing to open. */
export const Deleted: Story = {
  parameters: withPlugins([]),
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText(l10n.plugins.user.chatGone)).toBeVisible();
  },
};

/** Saved again as a deck tab: the plain step shows instead. */
export const NowInDeck: Story = {
  args: { step: saved(OPEN_PRS.id), pluginId: OPEN_PRS.id },
  parameters: withPlugins([OPEN_PRS]),
};
