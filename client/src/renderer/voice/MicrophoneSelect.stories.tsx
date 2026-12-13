import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SETTINGS_STATUS } from "../../../.storybook/mocks/settingsEngine.tsx";
import { l10n } from "../l10n.ts";
import { MicrophoneSelect } from "./MicrophoneSelect.tsx";

type Device = { id: string; label: string };

const MICS: Device[] = [
  { id: "built-in", label: "MacBook Pro Microphone" },
  { id: "usb-mic", label: "Sample USB Microphone" },
  { id: "headset", label: "Sample Bluetooth Headset" },
];

/**
 * Puts [devices] behind `enumerateDevices` for one story, since a headless
 * browser lists none; the browser's own default alias comes first, as it
 * does in Chromium, and the chooser leaves it out.
 */
const attached = (devices: Device[]) => () => {
  const media = navigator.mediaDevices;
  if (!media) return;
  const listed = [{ id: "default", label: "Default" }, ...devices].map(
    (d) => ({ deviceId: d.id, kind: "audioinput", label: d.label, groupId: "", toJSON: () => d }) as MediaDeviceInfo,
  );
  Object.defineProperty(media, "enumerateDevices", { configurable: true, value: async () => listed });
  return () => void delete (media as unknown as { enumerateDevices?: unknown }).enumerateDevices;
};

const meta = {
  title: "Voice/MicrophoneSelect",
  component: MicrophoneSelect,
  decorators: [
    (Story) => (
      <div style={{ width: 360 }}>
        <Story />
      </div>
    ),
  ],
  beforeEach: attached(MICS),
  parameters: mocked({ store: { status: SETTINGS_STATUS, settings: {} }, bridge: { ask: appSettingsAsks } }),
} satisfies Meta<typeof MicrophoneSelect>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Three mics attached, the system default picked; picking one saves it. */
export const SystemDefault: Story = {};

/** A mic picked and attached. */
export const Picked: Story = { parameters: mocked({ store: { settings: { dictation: { inputDeviceId: "usb-mic", inputDeviceLabel: "Sample USB Microphone" } } } }) };

/** The saved mic is not attached: the select falls back to the system default and says which mic is missing. */
export const SavedMicMissing: Story = {
  parameters: mocked({ store: { settings: { dictation: { inputDeviceId: "studio", inputDeviceLabel: "Sample Studio Microphone" } } } }),
};

/** No mic attached at all. */
export const NoDevices: Story = { beforeEach: attached([]) };

/** A device the OS names nothing shows its id. */
export const UnnamedDevice: Story = { beforeEach: attached([{ id: "a1b2c3d4", label: "" }]) };

/** The list, open. */
export const Open: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: l10n.voice.microphone }));
  },
};
