import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";

import { mocked, SAMPLE_MACHINE } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SETTINGS_STATUS, settingsColumn } from "../../../../.storybook/mocks/settingsEngine.tsx";
import type { PermissionsReply } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { NotificationsSection } from "./NotificationsSection.tsx";

const t = l10n.notices;

const permitted = (notifications: string): PermissionsReply => ({
  type: "permissions",
  steps: { notifications },
  recommendedReposFolder: "/Users/sample/Workspaces",
  recommendedExists: true,
});

const sendTest = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await userEvent.click(within(canvasElement).getByRole("button", { name: t.testSend }));
};

const meta = {
  title: "Settings/NotificationsSection",
  component: NotificationsSection,
  decorators: [settingsColumn],
  parameters: mocked({
    store: { status: SETTINGS_STATUS, machine: SAMPLE_MACHINE, settings: {}, permissions: permitted("allowed") },
    bridge: { ask: appSettingsAsks },
  }),
} satisfies Meta<typeof NotificationsSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** macOS, every notice at its default, the system permission granted. */
export const Default: Story = {};

/** Paused for the hour: the select reads Paused and the row says until when. */
export const Paused: Story = { parameters: mocked({ store: { settings: { notifications: { pausedUntil: Date.now() + 3_600_000 } } } }) };

/** Replies and teammates off, so the minimum reply length goes inert. */
export const RepliesOff: Story = { parameters: mocked({ store: { settings: { notifications: { replies: false, teammates: false } } } }) };

/** Custom timings: a minimum reply length and notices that stay. */
export const CustomTimings: Story = { parameters: mocked({ store: { settings: { notifications: { minReplySeconds: 60, clearAfterSeconds: 0, sound: false } } } }) };

/** The system said no to notifications. */
export const PermissionDeclined: Story = { parameters: mocked({ store: { permissions: permitted("declined") } }) };

/** The first run has not asked the system yet. */
export const PermissionPending: Story = { parameters: mocked({ store: { permissions: null } }) };

/** Off macOS there is no Dock and no permission row. */
export const Windows: Story = { parameters: mocked({ store: { machine: { ...SAMPLE_MACHINE, platform: "win32", home: "C:\\Users\\sample" } } }) };

/** A test notice the system showed. */
export const TestSent: Story = { parameters: mocked({ bridge: { methods: { postNotice: async () => true } } }), play: sendTest };

/** A test notice the system did not show: the permission row says declined too. */
export const TestNotShown: Story = { play: sendTest };

/** A test on its way: the button waits. */
export const Testing: Story = { parameters: mocked({ bridge: { methods: { postNotice: () => new Promise<boolean>(() => {}) } } }), play: sendTest };
