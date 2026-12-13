import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";

import { mocked, SAMPLE_MACHINE } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { l10n } from "../../l10n.ts";
import { AboutSection } from "./AboutSection.tsx";

const openNotices = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await userEvent.click(within(canvasElement).getByRole("button", { name: l10n.prefs.thirdPartyNotices }));
};

const meta = {
  title: "Settings/AboutSection",
  component: AboutSection,
  decorators: [settingsColumn],
  parameters: mocked({
    store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, settings: {} },
    bridge: { ask: appSettingsAsks },
  }),
} satisfies Meta<typeof AboutSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** macOS: updates install at startup, then the notices. */
export const Default: Story = {};

/** Updates switched off. */
export const AutoUpdateOff: Story = { parameters: mocked({ store: { settings: { autoUpdateOnStart: false } } }) };

/** Windows: early builds can be switched on; on macOS the row is inert, since only the Windows updater reads that channel. */
export const Windows: Story = {
  parameters: mocked({ store: { machine: { ...SAMPLE_MACHINE, platform: "win32", home: "C:\\Users\\sample" }, settings: { earlyBuilds: true } } }),
};

/** Linux has nothing to install, so the updates group is gone. */
export const Linux: Story = { parameters: mocked({ store: { machine: { ...SAMPLE_MACHINE, platform: "linux", home: "/home/sample" } } }) };

/** The engine refused the switch: its reason shows under the group. */
export const SaveRefused: Story = {
  parameters: mocked({ bridge: { ask: { setSettings: () => ({ ok: false, reason: "settings.json is read-only." }) } } }),
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("switch", { name: l10n.prefs.autoUpdate }));
  },
};

/** The notices dialog, with the system voice reading aloud. */
export const NoticesDialog: Story = { parameters: { layout: "fullscreen" }, play: openNotices };

/** The notices dialog crediting the Kokoro voice in use. */
export const NoticesWithKokoroVoice: Story = {
  parameters: { layout: "fullscreen", ...mocked({ store: { settings: { voiceId: "kokoro:af_heart" } } }) },
  play: openNotices,
};
