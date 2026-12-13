import type { Meta, StoryObj } from "@storybook/react-vite";

import { l10n } from "../../l10n.ts";
import { Shimmer } from "./Shimmer.tsx";

const meta = {
  title: "Chat/Shimmer",
  component: Shimmer,
  args: { active: true, children: l10n.turnFoldWorking(6) },
  argTypes: { active: { control: "boolean" }, children: { control: "text" }, className: { control: false } },
} satisfies Meta<typeof Shimmer>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Live work: a band of light crosses the words. */
export const Active: Story = {};

/** Finished: the same words, still. */
export const Still: Story = { args: { active: false, children: l10n.turnFoldWorked(6) } };
