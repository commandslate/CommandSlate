import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent } from "storybook/test";

import type { PermissionsReply } from "../../engine/wire.ts";
import { mocked, SAMPLE_MACHINE } from "../../../.storybook/mocks/index.ts";
import { windowFrame } from "../../../.storybook/samples/hub.tsx";
import { l10n } from "../l10n.ts";
import { PERMISSION_STEPS } from "../store.ts";
import { PermissionsScreen } from "./PermissionsScreen.tsx";

const record = (rest: Partial<PermissionsReply> = {}): PermissionsReply => ({
  type: "permissions",
  steps: {},
  recommendedReposFolder: "/Users/sample/Developer",
  recommendedExists: true,
  ...rest,
});

/** Never settles: the system prompt is still on screen. */
const waiting = () => new Promise<never>(() => {});

const click = (selector: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) =>
  userEvent.click(canvasElement.querySelector<HTMLElement>(selector)!);

const meta = {
  title: "Onboarding/PermissionsScreen",
  component: PermissionsScreen,
  args: { steps: [...PERMISSION_STEPS] },
  argTypes: { steps: { control: "check", options: PERMISSION_STEPS } },
  decorators: [windowFrame],
  parameters: { layout: "fullscreen", ...mocked({ store: { machine: SAMPLE_MACHINE, permissions: record() } }) },
} satisfies Meta<typeof PermissionsScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The first run on a Mac: notifications, the local network and the repos folder, none asked yet. */
export const Default: Story = {};

/** The recommended repos folder is not there yet, so using it makes it. */
export const RecommendedFolderNew: Story = {
  parameters: mocked({ store: { permissions: record({ recommendedExists: false }) } }),
};

/** No recommendation: the repos folder is chosen in the system picker. */
export const NoRecommendation: Story = {
  parameters: mocked({ store: { permissions: record({ recommendedReposFolder: "" }) } }),
};

/** One step left to ask about. */
export const OneStep: Story = { args: { steps: ["localNetwork"] } };

/** Set up pressed on notifications: the system prompt is up, so every button waits. */
export const Asking: Story = {
  parameters: mocked({ bridge: { methods: { askPermission: waiting } } }),
  play: click("[data-step='notifications'] [data-action='set-up']"),
};

/** Notifications allowed in the system prompt. */
export const Allowed: Story = {
  play: click("[data-step='notifications'] [data-action='set-up']"),
};

/** The system prompt was declined: Try again, which opens System Settings. */
export const Declined: Story = {
  parameters: mocked({ bridge: { methods: { askPermission: async () => "declined" } } }),
  play: click("[data-step='notifications'] [data-action='set-up']"),
};

/** Not now on the local network. */
export const Skipped: Story = {
  play: click("[data-step='localNetwork'] [data-action='not-now']"),
};

/** Set up all: notifications and the network allowed, the recommended folder used. */
export const AllSetUp: Story = {
  play: async ({ canvasElement }) => {
    const all = [...canvasElement.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === l10n.permissionsSetUpAll);
    if (all) await userEvent.click(all);
  },
};

/** The engine refused to save the record; why shows under the rows. */
export const ContinueRefused: Story = {
  parameters: mocked({ bridge: { ask: { settlePermissions: () => ({ ok: false, reason: "Could not write permissions.json: the disk is full." }) } } }),
  play: click("[data-action='continue']"),
};
