import type { Meta, StoryObj } from "@storybook/react-vite";

import { l10n } from "../l10n.ts";
import { Eyebrow } from "./Eyebrow.tsx";

const meta = {
  title: "UI/Eyebrow",
  component: Eyebrow,
  args: { children: l10n.workspacesHeading },
  argTypes: { children: { control: "text" } },
} satisfies Meta<typeof Eyebrow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Recent: Story = { args: { children: l10n.threads } };

/** A long label in a narrow column. */
export const LongInANarrowColumn: Story = {
  args: { children: l10n.threadDropToArchive },
  decorators: [
    (Story) => (
      <div style={{ width: 120 }}>
        <Story />
      </div>
    ),
  ],
};
