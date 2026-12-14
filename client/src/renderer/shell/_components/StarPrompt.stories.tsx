import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import { StarCard, StarPopup } from "./StarPrompt.tsx";

const meta = {
  title: "Shell/StarPrompt",
  component: StarPopup,
  args: { onStar: fn(), onLater: fn(), onNever: fn() },
} satisfies Meta<typeof StarPopup>;
export default meta;
type Story = StoryObj<typeof meta>;

/** With `gh` signed in, after the first thread: Star on GitHub stars through it. */
export const Popup: Story = {
  play: async ({ args }) => {
    const body = within(document.body);
    await expect(body.getByRole("dialog", { name: "Enjoying CommandSlate?" })).toBeVisible();
    await userEvent.click(body.getByRole("button", { name: "Star on GitHub" }));
    await expect(args.onStar).toHaveBeenCalled();
  },
};

/** Escape is "Maybe later", as the scrim is. */
export const PopupLater: Story = {
  play: async ({ args }) => {
    await userEvent.keyboard("{Escape}");
    await expect(args.onLater).toHaveBeenCalled();
    await expect(args.onStar).not.toHaveBeenCalled();
  },
};

/** Don't ask again. */
export const PopupNever: Story = {
  play: async ({ args }) => {
    await userEvent.click(within(document.body).getByRole("button", { name: "Don't ask again" }));
    await expect(args.onNever).toHaveBeenCalled();
  },
};

/** Without `gh`: the card at the window's foot, after five threads on three days. */
export const Card: Story = {
  render: (args) => <StarCard {...args} />,
};
