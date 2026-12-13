import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import { FileDrop } from "./FileDrop.tsx";

const meta = {
  title: "UI/FileDrop",
  component: FileDrop,
  args: { onFiles: fn() },
  argTypes: {
    label: { control: "text" },
    accept: { control: "text" },
    multiple: { control: "boolean" },
    maxSize: { control: "number" },
    disabled: { control: "boolean" },
    busy: { control: "boolean" },
    problem: { control: "text" },
  },
  decorators: [
    (Story) => (
      <div style={{ width: 360 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof FileDrop>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** Images only, with a size cap, as a wallpaper drop is. */
export const Wallpaper: Story = { args: { accept: "image/*", maxSize: 20 * 1024 * 1024 } };

export const Many: Story = { args: { multiple: true } };

export const Copying: Story = { args: { accept: "image/*", busy: true } };

export const Refused: Story = { args: { accept: "image/*", problem: "Couldn't copy beach.heic into the workspace." } };

export const Disabled: Story = { args: { disabled: true } };

/** A file of the wrong kind is turned away with a line saying why, and never handed on. */
export const WrongKind: Story = {
  args: { accept: "image/*" },
  play: async ({ canvasElement, args }) => {
    const input = canvasElement.querySelector<HTMLInputElement>("input[type=file]")!;
    // The picker's own filter is a hint; a file it lets through is checked again.
    input.removeAttribute("accept");
    await userEvent.upload(input, new File(["%PDF"], "notes.pdf", { type: "application/pdf" }));
    await expect(args.onFiles).not.toHaveBeenCalled();
    await expect(within(canvasElement).getByRole("alert")).toHaveTextContent("notes.pdf");
  },
};
