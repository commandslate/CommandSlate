import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { l10n } from "../l10n.ts";
import { Dot } from "./Dot.tsx";
import { HoverCard } from "./HoverCard.tsx";

/** A thread's card, as the thread list hangs one off a row: neutral sample values under the app's labels. */
function SampleCard() {
  const row = { display: "flex", justifyContent: "space-between", gap: 12, fontSize: 12 } as const;
  const label = { color: "var(--cs-text-tertiary)" } as const;
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", fontWeight: 600 }}>
        <Dot state="working" />
        Sample thread
      </div>
      <div style={row}>
        <span style={label}>{l10n.threadCardRepos}</span>
        <span>acme-api, acme-web</span>
      </div>
      <div style={row}>
        <span style={label}>{l10n.threadCardModel}</span>
        <span>sample-model</span>
      </div>
      <div style={row}>
        <span style={label}>{l10n.threadCardTimeWorking}</span>
        <span>{l10n.threadCardWorkingNow}</span>
      </div>
    </div>
  );
}

const rowStyle = { padding: "6px 10px", borderRadius: 6, border: "1px solid var(--cs-border)", width: 220, cursor: "default" } as const;

const meta = {
  title: "UI/HoverCard",
  component: HoverCard,
  args: {
    card: fn(() => <SampleCard />) as () => ReactNode,
    children: <div style={rowStyle}>Sample thread</div>,
    disabled: false,
  },
  argTypes: { disabled: { control: "boolean" }, card: { control: false }, children: { control: false } },
} satisfies Meta<typeof HoverCard>;

export default meta;
type Story = StoryObj<typeof meta>;

const openCard = async (canvasElement: HTMLElement) => {
  await userEvent.hover(within(canvasElement).getByText("Sample thread"));
  // A pointer must rest 450ms before the card opens.
  await waitFor(() => expect(document.querySelector("[data-hover-card]")).not.toBeNull(), { timeout: 2000 });
};

/** Rest the pointer on the row for a moment to open the card. */
export const Default: Story = {};

/** Opened by a resting pointer; the card is built only then. */
export const Open: Story = {
  play: async ({ canvasElement, args }) => {
    await openCard(canvasElement);
    await expect(args.card).toHaveBeenCalled();
  },
};

/** Near the window's right edge the card opens on the left instead. */
export const AtTheRightEdge: Story = {
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <div style={{ display: "flex", justifyContent: "flex-end", padding: 16 }}>
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => openCard(canvasElement),
};

/** Disabled, as while the row's menu is open: no card. */
export const Disabled: Story = {
  args: { disabled: true },
  play: async ({ canvasElement }) => {
    await userEvent.hover(within(canvasElement).getByText("Sample thread"));
    await new Promise((resolve) => setTimeout(resolve, 700));
    await expect(document.querySelector("[data-hover-card]")).toBeNull();
  },
};

/** A tall card is held inside the window and scrolls. */
export const LongCard: Story = {
  args: {
    card: () => (
      <div style={{ display: "grid", gap: 6, fontSize: 12 }}>
        {Array.from({ length: 40 }, (_, i) => (
          <div key={i}>Sample line {i + 1}</div>
        ))}
      </div>
    ),
  },
  play: async ({ canvasElement }) => openCard(canvasElement),
};
