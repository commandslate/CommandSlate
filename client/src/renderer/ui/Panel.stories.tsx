import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";

import { l10n } from "../l10n.ts";
import { EmptyState } from "./EmptyState.tsx";
import { Eyebrow } from "./Eyebrow.tsx";
import { Panel, PanelJoin } from "./Panel.tsx";

/** Sample content with some room, so the card's edge and fill show. */
function Body(props: { label: string; children?: ReactNode }) {
  return (
    <div style={{ padding: 12, display: "grid", gap: 8, alignContent: "start", flex: 1 }}>
      <Eyebrow>{props.label}</Eyebrow>
      {props.children}
    </div>
  );
}

// The app sizes a panel from its box (`Sized`); a grid cell stretches it the same way here.
const meta = {
  title: "UI/Panel",
  component: Panel,
  args: { as: "section", children: <Body label={l10n.workspacesHeading} /> },
  argTypes: {
    as: { control: "inline-radio", options: ["section", "aside", "main"] },
    className: { control: "text" },
    children: { control: false },
  },
  decorators: [
    (Story, context) =>
      context.parameters.ownFrame ? (
        <Story />
      ) : (
        <div style={{ display: "grid", width: 360, height: 240 }}>
          <Story />
        </div>
      ),
  ],
} satisfies Meta<typeof Panel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A card on the window's deck: border, rounding and the panel fill. */
export const Default: Story = {};

export const AsAside: Story = { args: { as: "aside", children: <Body label={l10n.threadDropToPin} /> } };

export const WithEmptyState: Story = {
  args: { as: "main", children: <EmptyState headline={l10n.insights.emptyTitle}>{l10n.insights.emptyBody}</EmptyState> },
};

/** Inside PanelJoin a panel draws no card: the shared one does, with a line between the two. */
export const Joined: Story = {
  render: (args) => (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1px 140px", background: "var(--cs-panel-chat)", border: "1px solid var(--cs-border)", borderRadius: 12, overflow: "hidden" }}>
      <PanelJoin.Provider value>
        <Panel {...args} as="main">
          <Body label={l10n.threadViewChanges} />
        </Panel>
        <div style={{ background: "var(--cs-border)" }} />
        <Panel as="aside">
          <Body label={l10n.worktreesButton} />
        </Panel>
      </PanelJoin.Provider>
    </div>
  ),
};

/** Panels flush side by side, parted by 1px seams, as the thread list, the view and the dock sit. */
export const Deck: Story = {
  parameters: { layout: "fullscreen", controls: { disable: true }, ownFrame: true },
  decorators: [
    (Story) => (
      <div style={{ display: "grid", gridTemplateColumns: "240px 1fr 300px", gap: 1, height: 360, background: "var(--cs-border)" }}>
        <Story />
      </div>
    ),
  ],
  render: () => (
    <>
      <Panel as="aside">
        <Body label={l10n.threads} />
      </Panel>
      <Panel as="main">
        <EmptyState headline={l10n.insights.emptyTitle}>{l10n.insights.emptyBody}</EmptyState>
      </Panel>
      <Panel>
        <Body label={l10n.worktreesButton} />
      </Panel>
    </>
  ),
};
