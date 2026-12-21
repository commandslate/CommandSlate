import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, within } from "storybook/test";

import type { Provider } from "../../../engine/wire.ts";
import { mocked, SAMPLE_MACHINE } from "../../../../.storybook/mocks/index.ts";
import { appSettingsAsks, SAMPLE_PROVIDERS, SETTINGS_STATUS, settingsColumn, statusWith } from "../../../../.storybook/mocks/settingsEngine.tsx";
import { l10n } from "../../l10n.ts";
import { DEFAULT_DIFF_LOOK, DIFF_PRESETS } from "../../ui/diffLook.ts";
import { ChatSection } from "./ChatSection.tsx";

/** With `queue1`, so a message can be sent into a running reply. */
const STATUS = statusWith(...(SETTINGS_STATUS.capabilities ?? []), "queue1");

const meta = {
  title: "Settings/ChatSection",
  component: ChatSection,
  decorators: [settingsColumn],
  parameters: mocked({ store: { status: STATUS, machine: SAMPLE_MACHINE, settings: {} }, bridge: { ask: appSettingsAsks } }),
} satisfies Meta<typeof ChatSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing stored: steps collapsed, Enter queues, a diff drawn plain. */
export const Default: Story = {};

/** Quiet picked, and the tool-steps select open on its four modes. */
export const ToolStepsOpen: Story = {
  parameters: mocked({ store: { settings: { chatToolSteps: "quiet" } } }),
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: l10n.prefs.chatToolSteps }));
  },
};

/** Enter set to steer: the row says what Enter and the modifier each do now. */
export const SteerDuringReply: Story = { parameters: mocked({ store: { settings: { sendDuringReply: "steer" } } }) };

/** An engine with `steer1`, and the harnesses' modes as it sends them. */
const STEER1_STATUS = statusWith(...(STATUS.capabilities ?? []), "steer1");
type SteerFields = Pick<Provider, "steer" | "steerReason">;
const steering = (modes: Record<string, SteerFields>) => SAMPLE_PROVIDERS.map((p) => ({ ...p, ...modes[p.id] }));
const GROK_NONE: SteerFields = { steer: "none", steerReason: "Grok can not take a message mid-reply yet, so it waits for the reply to end." };

/** Enter steers on an engine that says each harness's mode: the row names where it joins the reply and why Grok waits. */
export const SteerByHarness: Story = {
  parameters: mocked({
    store: {
      status: STEER1_STATUS,
      providers: steering({ claude: { steer: "join" }, codex: { steer: "native" }, antigravity: { steer: "join" }, grok: GROK_NONE }),
      settings: { sendDuringReply: "steer" },
    },
  }),
};

/** A harness that interrupts its step: Steer leaves it queued on Enter, and a third choice steers it too. */
export const SteerWithInterruptingHarness: Story = {
  parameters: mocked({
    store: {
      status: STEER1_STATUS,
      providers: steering({ claude: { steer: "join" }, codex: { steer: "native" }, antigravity: { steer: "interrupt" }, grok: GROK_NONE }),
      settings: { sendDuringReply: "steer" },
    },
  }),
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: l10n.keys.sendDuringReply }));
  },
};

/** An engine that cannot send into a running reply: the choice is off and says why. */
export const SteerUnavailable: Story = { parameters: mocked({ store: { status: SETTINGS_STATUS, settings: { sendDuringReply: "steer" } } }) };

/** Every chat setting changed: work logs open, full width, Enter steers, diffs numbered and coloured. */
export const Customised: Story = {
  parameters: mocked({ store: { settings: { chatToolSteps: "expanded", chatFullWidth: true, sendDuringReply: "steer", chatDiffs: { ...DEFAULT_DIFF_LOOK, ...DIFF_PRESETS.rich } } } }),
};

export const BothThemes: Story = { parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
