import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { VOICE_CALL_DEFAULTS, VOICE_CALL_UNAVAILABLE, type VoiceCallStatus } from "../../shared/voiceCall.ts";
import { CallButton } from "./CallButton.tsx";

const ON: VoiceCallStatus = { ...VOICE_CALL_UNAVAILABLE, supported: true, state: "ready", settings: { ...VOICE_CALL_DEFAULTS, enabled: true } };

const meta: Meta<typeof CallButton> = {
  title: "Voice/CallButton",
  component: CallButton,
  args: { threadId: "thread-1", fallback: null },
  parameters: mocked({ bridge: { methods: { voiceCallStatus: async () => ON } } }),
};
export default meta;
type Story = StoryObj<typeof CallButton>;

/** Talk at rest, as it stands in Send's place while the message box is empty: its bars sway slowly. */
export const Talk: Story = {};
