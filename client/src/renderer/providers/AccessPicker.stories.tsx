import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fn, userEvent } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { hubStore } from "../../../.storybook/samples/hub.tsx";
import { AccessToggle, ConfirmFullAccess } from "./AccessPicker.tsx";

/** The engine storing the workspace's pick, as `setWorkspaceSettings` answers it. */
const stores = mocked({
  bridge: {
    ask: {
      setWorkspaceSettings: (body) => ({ type: "workspaceSettings", values: body.values, defaults: {} }),
    },
  },
});

const meta = {
  title: "Providers/AccessPicker",
  component: AccessToggle,
  args: { onFull: fn() },
  parameters: mocked({ store: hubStore(), bridge: stores.bridge }),
} satisfies Meta<typeof AccessToggle>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Full access, the default; picking Full again asks nothing. */
export const FullAccess: Story = {};

/** Asking before every tool. Picking Full calls `onFull` for the question first. */
export const AskBeforeTools: Story = { parameters: mocked({ store: hubStore({ approvalMode: "prompt" }) }) };

/** Ask picked: the engine stores it and the toggle follows. */
export const PickingAsk: Story = {
  play: async ({ canvasElement }) => userEvent.click(canvasElement.querySelector<HTMLElement>("[data-action='access-ask']")!),
};

/** The question before full access, open. */
export const ConfirmDialog: Story = {
  parameters: { controls: { disable: true } },
  render: () => <ConfirmFullAccess onClose={fn()} />,
};

/** The toggle and its question together, as the model picker's foot has them. */
export const WithConfirm: Story = {
  parameters: mocked({ store: hubStore({ approvalMode: "prompt" }) }),
  render: function Render() {
    const [asking, setAsking] = useState(false);
    return (
      <>
        <AccessToggle onFull={() => setAsking(true)} />
        {asking && <ConfirmFullAccess onClose={() => setAsking(false)} />}
      </>
    );
  },
};
