import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { CHAT_ANSWERING, CHAT_BROUGHT, CHAT_TTL } from "../../../../.storybook/fixtures/side.ts";
import { SideHead } from "./SideHead.tsx";

/** The panel's strip: the side chat on show and its others, a new one, Bring into thread, and delete. */
const meta = {
  title: "Side/SideHead",
  component: SideHead,
  decorators: [(Story) => <div style={{ maxWidth: 460, border: "1px solid var(--cs-border)" }}>{Story()}</div>],
  args: { chats: [CHAT_BROUGHT, CHAT_TTL], shown: CHAT_TTL, onPick: fn(), onNew: fn(), onBring: fn(), onRemove: fn() },
} satisfies Meta<typeof SideHead>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Two answers to bring: the last, or the whole side chat. */
export const Default: Story = {};

/** One answer: only the last can be brought. */
export const Brought: Story = { args: { shown: CHAT_BROUGHT } };

/** Nothing answered yet, so there is nothing to bring. */
export const NothingToBring: Story = { args: { chats: [CHAT_ANSWERING], shown: CHAT_ANSWERING } };

/** A new side chat: only the pick of the others. */
export const NewChat: Story = { args: { shown: null } };

export const NoChats: Story = { args: { chats: [], shown: null } };
