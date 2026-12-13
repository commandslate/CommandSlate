import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fn, userEvent } from "storybook/test";

import type { CheckoutMode } from "../../store.ts";
import { CheckoutPicker } from "./CheckoutPicker.tsx";

const open = async ({ canvasElement }: { canvasElement: HTMLElement }) => userEvent.click(canvasElement.querySelector<HTMLElement>("[data-action='checkout']")!);

const meta = {
  title: "Projects/CheckoutPicker",
  component: CheckoutPicker,
  args: { mode: "worktree", onChange: fn() },
  argTypes: {
    mode: { control: "inline-radio", options: ["worktree", "local"] },
  },
} satisfies Meta<typeof CheckoutPicker>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A worktree of the picked repo, the default. */
export const Worktree: Story = {};

/** Working in the main checkout, where the repo is. */
export const Local: Story = { args: { mode: "local" } };

/** The menu open, each mode with why to pick it. */
export const MenuOpen: Story = { play: open };

export const MenuOpenOnLocal: Story = { args: { mode: "local" }, play: open };

/** A pick that sticks, as it does on the idea box's foot. */
export const Interactive: Story = {
  render: function Render(args) {
    const [mode, setMode] = useState<CheckoutMode>("worktree");
    return <CheckoutPicker mode={mode} onChange={(next) => (setMode(next), args.onChange(next))} />;
  },
};
