import type { Meta, StoryObj } from "@storybook/react-vite";

import { inThreadList } from "../../../../.storybook/samples/sidebar.tsx";
import { RowEnd } from "./RowEnd.tsx";

/**
 * What a thread row says of itself at the end of its title's line: a send
 * that did not go, setup, a send's wake, nothing for a running turn (its spinner is at the row's bottom right).
 */
const meta = {
  title: "Sidebar/RowEnd",
  component: RowEnd,
  decorators: [inThreadList],
  args: { busy: false },
} satisfies Meta<typeof RowEnd>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A turn running: nothing here; the row's spinner is at its bottom right. */
export const Busy: Story = { args: { busy: true } };

/** A message sent to the sleeping agent waits on its start. */
export const Waking: Story = { args: { wake: "waking" } };

/** Its checkouts' installs wait their turn behind other threads' on the engine's setup queue. */
export const SetupQueued: Story = { args: { setup: "queued", wake: "waking" } };

/** Its checkouts' installs and setup commands are running. */
export const SettingUp: Story = { args: { setup: "running" } };

/** The agent's start failed, so the message did not go: that beats everything. */
export const NotSent: Story = { args: { wake: "notSent", busy: true } };
