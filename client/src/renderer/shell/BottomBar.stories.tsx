import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, type ReactNode } from "react";
import { userEvent, within } from "storybook/test";

import { emitBridgeEvent, mocked } from "../../../.storybook/mocks/index.ts";
import { BOARD, HARNESS_USAGE, READY, RESOURCES } from "../../../.storybook/mocks/sampleBoard.ts";
import { l10n } from "../l10n.ts";
import { BottomBar } from "./BottomBar.tsx";

/** The bar at the window's foot, with room above it for the menus it opens upward. */
const foot: Decorator = (Story) => (
  <div style={{ height: 560, display: "flex", flexDirection: "column", justifyContent: "flex-end", background: "var(--cs-frame)" }}>
    <Story />
  </div>
);

/** Tells the bar a warm whisper server is loading, once its indicator listens: a child's effects run first. */
function WhisperLoading(props: { children: ReactNode }) {
  useEffect(() => emitBridgeEvent({ type: "whisperLoading", count: 1 }), []);
  return <>{props.children}</>;
}

const meta = {
  title: "Shell/BottomBar",
  component: BottomBar,
  parameters: {
    layout: "fullscreen",
    ...mocked({
      store: { ...BOARD, terminals: ["s-zsh", "s-dev", "s-test"] },
      bridge: { ask: { resources: () => RESOURCES, harnessUsage: () => ({ type: "harnessUsage", harnesses: HARNESS_USAGE }) } },
    }),
  },
  decorators: [foot],
} satisfies Meta<typeof BottomBar>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Ready: the terminal switch and Launch at the left; resources, the phone,
 * plan use, sessions and the engine at the right. Each segment opens its own menu.
 */
export const Ready: Story = {};

/** The terminal panel open: its switch is pressed. Clicking it toggles the panel in the store. */
export const TerminalOpen: Story = { parameters: mocked({ store: { terminalOpen: true } }) };

/** The engine starting: only the left half and the engine's state. */
export const Starting: Story = { parameters: mocked({ store: { status: { ...READY, state: "starting" } } }) };

/** The engine lost, with its reason in the tooltip. */
export const Lost: Story = { parameters: mocked({ store: { status: { ...READY, state: "lost", why: "The engine's socket closed (exit code 1)." } } }) };

/**
 * The engine updating in place to this app's build, waiting on an agent's
 * turn: its tooltip says so, and a click offers to stop the turns and update now.
 */
export const EngineUpdating: Story = {
  parameters: mocked({
    store: { status: { ...READY, update: { from: "0.1.51", to: "0.1.52", inPlace: true, waitingOn: "an agent is finishing a turn" } } },
  }),
};

/** An engine that cannot update in place (Windows, or too old): ready, restarted on a click or once idle. */
export const EngineRestartNeeded: Story = {
  parameters: mocked({
    store: { status: { ...READY, update: { from: "0.1.51", to: "0.1.52", inPlace: false, waitingOn: null } } },
  }),
};

/** No terminals, no harness signed in, no workspace: the bar at its barest. */
export const Bare: Story = {
  parameters: {
    ...mocked({
      store: { terminals: [], workspaceDir: null, sessions: [] },
      bridge: { ask: { harnessUsage: () => ({ type: "harnessUsage", harnesses: [] }) } },
    }),
  },
};

/** A warm whisper server loading its model, at the right before the rest. */
export const LoadingWhisper: Story = {
  decorators: [
    (Story) => (
      <WhisperLoading>
        <Story />
      </WhisperLoading>
    ),
  ],
};

/** Customised: Launch moved to the right, the engine to the left, and usage and sessions hidden. */
export const Customised: Story = {
  parameters: mocked({
    store: {
      bottomBar: {
        order: ["engine", "terminal", "runs", "gap", "whisper", "resources", "accounts", "usage", "sessions", "launch"],
        hidden: ["usage", "sessions"],
      },
    },
  }),
};

/** A right click on the bar: a tick per segment shown, and Customise for the order. */
export const RightClickMenu: Story = {
  play: async ({ canvasElement }) => {
    const bar = canvasElement.querySelector("footer");
    if (bar) await userEvent.pointer({ keys: "[MouseRight]", target: bar, coords: { clientX: 300, clientY: 540 } });
  },
};

/** The Customise dialog, opened from the right-click menu. */
export const CustomiseDialog: Story = {
  play: async ({ canvasElement }) => {
    const bar = canvasElement.querySelector("footer");
    if (!bar) return;
    await userEvent.pointer({ keys: "[MouseRight]", target: bar, coords: { clientX: 300, clientY: 540 } });
    await userEvent.click(await within(document.body).findByText(l10n.bottomBar.customise));
  },
};

/** A narrow window: the segments keep to one line. */
export const Narrow: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 520 }}>
        <Story />
      </div>
    ),
  ],
};
