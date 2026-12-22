import type { Meta, StoryObj } from "@storybook/react-vite";
import { Plus } from "lucide-react";

import { l10n } from "../l10n.ts";
import { Button } from "./Button.tsx";
import { EmptyState } from "./EmptyState.tsx";

const meta = {
  title: "UI/EmptyState",
  component: EmptyState,
  args: { headline: l10n.insights.emptyTitle, children: l10n.insights.emptyBody },
  argTypes: { headline: { control: "text" }, children: { control: "text" } },
  decorators: [
    (Story) => (
      <div style={{ width: 520, minHeight: 240, display: "flex", border: "1px dashed var(--cs-border)", borderRadius: 8 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof EmptyState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** With the view's mark in its tile. */
export const WithMark: Story = { args: { icon: Plus } };

/** The line alone, no headline. */
export const LineOnly: Story = { args: { headline: undefined, children: l10n.insights.unsupported } };

export const HeadlineOnly: Story = { args: { headline: l10n.insights.emptyTitle, children: undefined } };

/** What a failed read shows. */
export const Failed: Story = { args: { headline: l10n.insights.title, children: l10n.insights.failed("the engine stopped answering") } };

/** A next step under the line. */
export const WithAction: Story = {
  args: {
    children: (
      <>
        <p style={{ margin: "0 0 12px" }}>{l10n.insights.emptyBody}</p>
        <Button variant="primary">
          <Plus size={14} aria-hidden />
          {l10n.create}
        </Button>
      </>
    ),
  },
};
