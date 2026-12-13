import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SETTINGS_STATUS } from "../../../.storybook/mocks/settingsEngine.tsx";
import { windowFrame } from "../../../.storybook/samples/hub.tsx";
import { looksAsks, withLooks } from "../../../.storybook/samples/looks.tsx";
import { ThemeStack } from "./ThemeStack.tsx";

/** The stack the theme picker shortcut opens, shown open over the window frame. Flip with the arrow keys. */
const meta = {
  title: "Shell/ThemeStack",
  component: ThemeStack,
  args: { enabled: true, startOpen: true },
  parameters: { layout: "fullscreen", ...mocked({ store: { status: SETTINGS_STATUS, settings: {} }, bridge: { ask: appSettingsAsks } }) },
  decorators: [windowFrame],
} satisfies Meta<typeof ThemeStack>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Default worn: its cover at the front, the other pairs and the scenes fanned beside it. */
export const Open: Story = {};

/** Two flips right: Netrunner at the front, worn on the window behind. */
export const Flipped: Story = {
  play: async ({ canvasElement }) => {
    // The stack opens from an effect after mount: flipping before it is up flips nothing.
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByRole("radio", { checked: true })).toHaveAttribute("data-cover", "default"));
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    await waitFor(() => expect(canvas.getByRole("radio", { checked: true })).toHaveAttribute("data-cover", "netrunner"));
  },
};

/** With saved themes (an agent's, or a plugin's): their covers follow the scenes. */
export const WithSavedThemes: Story = {
  decorators: [withLooks],
  parameters: mocked({ store: { status: { ...SETTINGS_STATUS, capabilities: [...(SETTINGS_STATUS.capabilities ?? []), "look1"] } }, bridge: { ask: { ...appSettingsAsks, ...looksAsks() } } }),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('[data-cover="custom.harbour"]')).not.toBeNull());
    await userEvent.keyboard("{End}");
  },
};
