import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked, SAMPLE_MACHINE } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { GeneralSection } from "./GeneralSection.tsx";

/** Appearance as the General page shows it; Notifications is a page of its own. */
const meta = {
  title: "Settings/GeneralSection",
  component: GeneralSection,
  decorators: [settingsColumn],
  parameters: mocked({
    store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, settings: {}, permissions: { type: "permissions", steps: { notifications: "allowed" }, recommendedReposFolder: "/Users/sample/Workspaces", recommendedExists: true } },
    bridge: { ask: appSettingsAsks },
  }),
} satisfies Meta<typeof GeneralSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Appearance, then Notifications under its own heading. */
export const Default: Story = {};

/** A few settings changed: their rows carry the dot and Reset. */
export const Changed: Story = { parameters: mocked({ store: { settings: { language: "en", iconPack: "phosphor", colorVision: "deuteranopia" } } }) };
