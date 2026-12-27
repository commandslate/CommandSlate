import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";

import { mocked, SAMPLE_MACHINE } from "../../../../.storybook/mocks/index.ts";
import { SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { PHONE_NEEDS, type PhoneStatus } from "../../../shared/phone.ts";
import { l10n } from "../../l10n.ts";
import { PhoneGroup } from "./PhoneGroup.tsx";

const t = l10n.environments.phone;
const MACHINE = "sample-desk.tail1234.ts.net";
const OFF: PhoneStatus = { on: false, state: "off", phones: [] };
const READY: PhoneStatus = { on: true, state: "ready", machine: MACHINE, address: `https://${MACHINE}/`, phones: [] };

const showing = (status: PhoneStatus) => ({
  parameters: mocked({
    store: { status: { ...SETTINGS_STATUS, capabilities: [...(SETTINGS_STATUS.capabilities ?? []), ...PHONE_NEEDS] }, machine: { ...SAMPLE_MACHINE, platform: "linux" } },
    bridge: { methods: { phone: async (action) => (action.do === "look" && status.state === "off" ? { ...status, machine: MACHINE } : status) } },
  }),
});

/** Settings > Environments' phone part. */
const meta = { title: "Settings/PhoneGroup", component: PhoneGroup, decorators: [settingsColumn], ...showing(OFF) } satisfies Meta<typeof PhoneGroup>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Off: Story = {};

/** The computer's name goes into public logs, so it is asked first. */
export const AsksFirst: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("switch", { name: t.toggle }));
    await within(document.body).findByText(t.confirmTitle);
  },
};

export const NotInstalled: Story = showing({ ...OFF, state: "missing" });
export const SignedOut: Story = showing({ ...OFF, state: "signedOut" });
export const NoHttps: Story = showing({ ...OFF, on: true, state: "noHttps", machine: MACHINE });
export const NotAllowed: Story = showing({ ...OFF, on: true, state: "denied", machine: MACHINE });
export const Funnel: Story = showing({ ...OFF, on: true, state: "funnel", machine: MACHINE });

/** The code to scan. */
export const Pairing: Story = showing({ ...READY, pairing: { link: `https://${MACHINE}/#pair=${"0123456789abcdef".repeat(4)}`, expiresAt: Date.now() + 280_000 } });

/** A phone used the code: the same digits are on it. */
export const Asking: Story = showing({ ...READY, pairing: { expiresAt: Date.now() + 200_000, request: { id: "r", digits: "042917", device: "iPhone, Safari", user: "sample@example.com" } } });

export const Paired: Story = showing({
  ...READY,
  phones: [
    { id: "one", name: "iPhone, Safari", pairedAt: Date.now() - 9e8, lastUsedAt: Date.now(), connected: true },
    { id: "two", name: "Android, Chrome", pairedAt: Date.now() - 9e8, lastUsedAt: Date.now() - 3 * 86_400_000, connected: false },
  ],
});
