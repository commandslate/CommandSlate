import type { Meta, StoryObj } from "@storybook/react-vite";
import { action } from "storybook/actions";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { l10n } from "../l10n.ts";
import { CopyButton } from "./CopyButton.tsx";

const meta = {
  title: "UI/CopyButton",
  component: CopyButton,
  args: { text: "npm install --save-dev sample-package" },
  argTypes: { text: { control: "text" }, label: { control: "text" } },
  // The page's own clipboard may refuse a frame without focus, so the
  // button writes to a stand-in that logs what it was given and always takes it.
  beforeEach: () => {
    const writeText = (text: string) => (action("clipboard.writeText")(text), Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    return () => void Reflect.deleteProperty(navigator, "clipboard");
  },
} satisfies Meta<typeof CopyButton>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Titled "Copy" until clicked. */
export const Default: Story = {};

/** Its own title, when Copy does not say what is copied. */
export const Labelled: Story = { args: { label: l10n.copyPath } };

/** After a click, a tick for a moment, titled "Copied". */
export const Copied: Story = {
  play: async ({ canvasElement }) => {
    const button = within(canvasElement).getByRole("button");
    await userEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute("title", l10n.copied));
  },
};

/** Text known only at the click, read from the page then. */
export const TextReadAtTheClick: Story = {
  args: { text: () => document.querySelector("[data-sample-source]")?.textContent ?? "" },
  parameters: { controls: { exclude: ["text"] } },
  render: (args) => (
    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
      <code data-sample-source>git switch -c feature/sample</code>
      <CopyButton {...args} />
    </div>
  ),
};
