import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, userEvent, within } from "storybook/test";

import { ModelPicker } from "../../providers/ModelPicker.tsx";
import type { ShipMode } from "../../store.ts";
import { ShipOverflow, ShipSwitch } from "./ShipChip.tsx";

/** The chip where the thread's composer foot has it: after the spacer, before the model chip, with the overflow it folds into. */
function Bar(props: { ship: ShipMode; follows?: boolean; width?: number }) {
  const [ship, setShip] = useState(props.ship);
  const onPick = async (next: ShipMode) => setShip(next);
  return (
    <div style={{ width: props.width ?? 640 }}>
      <div style={{ containerType: "inline-size", display: "flex", alignItems: "center", gap: 4, fontSize: "var(--cs-text-small)", color: "var(--cs-text-secondary)" }}>
        <span style={{ flex: 1 }} />
        <ShipSwitch ship={ship} follows={props.follows} onPick={onPick} />
        <ShipOverflow ship={ship} follows={props.follows} onPick={onPick} onEditRepos={() => {}} />
        <ModelPicker access tuning={null} onPick={() => {}} />
      </div>
    </div>
  );
}

const meta = {
  title: "Thread/ShipChip",
  component: Bar,
  args: { ship: { mode: "guard", merge: false } },
  // Under the composer, where the menu opens upward.
  decorators: [
    (Story) => (
      <div style={{ height: 380, display: "flex", alignItems: "flex-end" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Bar>;
export default meta;
type Story = StoryObj<typeof meta>;

const openMenu = async (canvasElement: HTMLElement) => {
  await userEvent.click(within(canvasElement).getByRole("button", { name: "Shipping for this thread" }));
  return within(document.body);
};

/** The default: a lock in the accent. */
export const PushGuard: Story = {};

export const AutoPush: Story = { args: { ship: { mode: "auto", merge: false } } };

export const AutoPushAndMerge: Story = { args: { ship: { mode: "auto", merge: true } } };

/** A narrow composer folds the chip into an overflow that keeps its mark, with the add-repos row under the choices. */
export const Narrow: Story = {
  args: { ship: { mode: "auto", merge: true }, width: 380 },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // Folded away: out of the accessibility tree as well as the row.
    await expect(canvas.queryByRole("button", { name: "Shipping for this thread" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Shipping and repos for this thread" }));
    const body = within(document.body);
    await expect(body.getByRole("menuitemradio", { name: /^Auto/ })).toHaveAttribute("aria-checked", "true");
    await expect(body.getByRole("menuitem", { name: /Add or remove repos/ })).toBeVisible();
  },
};

export const MenuOnGuard: Story = {
  play: async ({ canvasElement }) => {
    const body = await openMenu(canvasElement);
    await expect(body.getByText("Shipping for this thread", { selector: "div" })).toBeVisible();
    await expect(body.getByRole("menuitemradio", { name: /^Push card/ })).toHaveAttribute("aria-checked", "true");
    // The merge box shows only under Auto-push.
    await expect(body.queryByRole("checkbox")).toBeNull();
  },
};

export const MenuOnAutoPush: Story = {
  args: { ship: { mode: "auto", merge: false } },
  play: async ({ canvasElement }) => {
    const body = await openMenu(canvasElement);
    const box = body.getByRole("checkbox", { name: "Merges too, when you ask" });
    await expect(box).toHaveAttribute("aria-checked", "false");
    await userEvent.click(box);
    await expect(within(canvasElement).getByRole("button", { name: "Shipping for this thread" })).toHaveTextContent("Auto + merge");
    // Still open, the box ticked, for the operator to close themselves.
    await expect(body.getByRole("checkbox", { name: "Merges too, when you ask" })).toHaveAttribute("aria-checked", "true");
  },
};

/** Picking Auto-push leaves the menu open with the merge box under it, ready to tick. */
export const PickAutoKeepsMenuOpen: Story = {
  play: async ({ canvasElement }) => {
    const body = await openMenu(canvasElement);
    await userEvent.click(body.getByRole("menuitemradio", { name: /^Auto/ }));
    const chip = within(canvasElement).getByRole("button", { name: "Shipping for this thread" });
    await expect(chip).toHaveTextContent("Auto");
    await expect(chip).toHaveAttribute("aria-expanded", "true");
    const box = body.getByRole("checkbox", { name: "Merges too, when you ask" });
    await expect(box).toHaveAttribute("aria-checked", "false");
    await userEvent.click(box);
    await expect(chip).toHaveTextContent("Auto + merge");
    await expect(chip).toHaveAttribute("aria-expanded", "true");
    await expect(body.getByRole("checkbox", { name: "Merges too, when you ask" })).toHaveAttribute("aria-checked", "true");
  },
};

/** With the keyboard: Enter on Auto-push, then Tab reaches the merge box and Space ticks it. */
export const PickAutoByKeyboard: Story = {
  play: async ({ canvasElement }) => {
    const body = await openMenu(canvasElement);
    body.getByRole("menuitemradio", { name: /^Auto/ }).focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.tab();
    const box = body.getByRole("checkbox", { name: "Merges too, when you ask" });
    await expect(box).toHaveFocus();
    await userEvent.keyboard(" ");
    await expect(within(canvasElement).getByRole("button", { name: "Shipping for this thread" })).toHaveTextContent("Auto + merge");
  },
};

/** Push card has nothing under it, so picking it closes the menu. */
export const PickPushCardCloses: Story = {
  args: { ship: { mode: "auto", merge: true } },
  play: async ({ canvasElement }) => {
    const body = await openMenu(canvasElement);
    await userEvent.click(body.getByRole("menuitemradio", { name: /^Push card/ }));
    const chip = within(canvasElement).getByRole("button", { name: "Shipping for this thread" });
    await expect(chip).toHaveAttribute("aria-expanded", "false");
    await expect(chip).toHaveTextContent("Push card");
    await expect(body.queryByRole("menu")).toBeNull();
  },
};

/** A sub-thread shows its coordinator's mode and cannot change it. */
export const SubThreadFollows: Story = {
  args: { ship: { mode: "auto", merge: false }, follows: true },
  play: async ({ canvasElement }) => {
    const body = await openMenu(canvasElement);
    await expect(body.getByRole("menuitemradio", { name: /^Push card/ })).toBeDisabled();
  },
};
