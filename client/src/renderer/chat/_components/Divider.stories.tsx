import type { Meta, StoryObj } from "@storybook/react-vite";

import { l10n } from "../../l10n.ts";
import { Divider } from "./Divider.tsx";

const meta = {
  title: "Chat/Divider",
  component: Divider,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { children: l10n.olderLeftOut },
  argTypes: { children: { control: "text" } },
} satisfies Meta<typeof Divider>;

export default meta;
type Story = StoryObj<typeof meta>;

/** At the top of a chat that left its oldest messages out. */
export const OlderLeftOut: Story = {};

/** A chat with nothing in it yet. */
export const Empty: Story = { args: { children: l10n.noMessages } };

/** The divider an older CLI's compaction leaves. */
export const Compacted: Story = { args: { children: l10n.compacted } };
