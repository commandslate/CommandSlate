import type { Meta, StoryObj } from "@storybook/react-vite";
import { Ellipsis } from "lucide-react";
import { fn } from "storybook/test";

import { mocked, SAMPLE_MACHINE } from "../../../.storybook/mocks/index.ts";
import { l10n } from "../l10n.ts";
import { Button } from "../ui/Button.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { View } from "./View.tsx";

const meta = {
  title: "Shell/View",
  component: View,
  parameters: { layout: "fullscreen", ...mocked({ store: { sidebarOpen: true, machine: SAMPLE_MACHINE } }) },
  args: {
    title: "Add rate limiting to the public API",
    children: <EmptyState headline={l10n.pickThread}>{l10n.pickThreadBody}</EmptyState>,
  },
  argTypes: {
    title: { control: "text" },
    sub: { control: "text" },
    ruled: { control: "boolean" },
    actions: { control: false },
    children: { control: false },
  },
  decorators: [
    (Story) => (
      <div style={{ display: "flex", height: 360 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof View>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The title alone, with the thread list open. */
export const Default: Story = {};

/** A thread's bar: its agent under the title, and a rule over the chat. */
export const WithSubtitle: Story = { args: { sub: "Claude Code", ruled: true } };

export const WithActions: Story = {
  args: {
    sub: "Codex",
    ruled: true,
    actions: (
      <>
        <Button onClick={fn()}>{l10n.threadPutBack}</Button>
        <IconButton title={l10n.paletteActions} onClick={fn()}>
          <Ellipsis size={16} />
        </IconButton>
      </>
    ),
  },
};

/** With the thread list folded the bar offers it back; on macOS it starts under the traffic lights. */
export const SidebarClosedMac: Story = { parameters: mocked({ store: { sidebarOpen: false, machine: SAMPLE_MACHINE } }) };

/** Folded on Linux or Windows: no traffic lights to clear. */
export const SidebarClosedLinux: Story = { parameters: mocked({ store: { sidebarOpen: false, machine: { ...SAMPLE_MACHINE, platform: "linux", home: "/home/sample" } } }) };

/** A long title and subtitle truncate rather than push the actions out. */
export const LongTitle: Story = {
  args: {
    title: "Move every public endpoint behind the new gateway, keep the old routes answering for a release, and write the migration notes",
    sub: "Claude Code · acme-api, acme-web, acme-docs, acme-infra, acme-mobile",
    ruled: true,
    actions: <Button onClick={fn()}>{l10n.threadPutBack}</Button>,
  },
};

/** An empty title, as the centre is before a thread is picked. */
export const NoTitle: Story = { args: { title: "" } };
