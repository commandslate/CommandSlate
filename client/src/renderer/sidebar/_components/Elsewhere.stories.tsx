import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { inThreadList, sidebarStore } from "../../../../.storybook/samples/sidebar.tsx";
import { AddSpaceMenu } from "./AddSpaceMenu.tsx";
import { Elsewhere } from "./Elsewhere.tsx";

/**
 * The fold at the thread list's foot for the other spaces and the sidebar's
 * plugins. Its bar counts what waits in the other spaces, folded or not.
 */
const meta = {
  title: "Sidebar/Elsewhere",
  component: Elsewhere,
  decorators: [inThreadList],
  parameters: mocked({ store: sidebarStore() }),
  args: { open: false, onToggle: fn(), waiting: 0, add: <AddSpaceMenu /> },
  argTypes: { add: { table: { disable: true } } },
} satisfies Meta<typeof Elsewhere>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Folded, as it starts: one quiet bar. */
export const Folded: Story = {};

/** Two things wait in other spaces: the count stays on the bar while it is folded. */
export const Waiting: Story = { args: { waiting: 2 } };

/** Open with no other space: only its bar and add. */
export const Empty: Story = { args: { open: true } };
