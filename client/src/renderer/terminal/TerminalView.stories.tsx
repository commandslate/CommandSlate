import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, type ReactNode } from "react";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { BOARD, echoInput, feedTerminals } from "../../../.storybook/mocks/sampleBoard.ts";
import { TerminalView } from "./TerminalView.tsx";

/** Prints the sample output once the view below it has its terminal open: a child's effects run first. */
function Fed(props: { ids: string[]; children: ReactNode }) {
  useEffect(() => feedTerminals(props.ids), []);
  return <>{props.children}</>;
}

/**
 * xterm takes its colours from the theme when it opens, so a theme picked
 * in the toolbar opens the terminal again; the sample output is printed
 * each time, as an attach's catch-up would replay it.
 */
const screen: Decorator = (Story, context) => (
  <div key={`${String(context.globals.theme)} ${String(context.args.sessionId)}`} style={{ position: "relative", height: 300, width: 640, background: "var(--cs-term-bg)", borderRadius: "var(--cs-radius-sm)" }}>
    <Fed ids={[String(context.args.sessionId)]}>
      <Story />
    </Fed>
  </div>
);

const meta = {
  title: "Terminal/TerminalView",
  component: TerminalView,
  // The engine's attach and resize stay unanswered; typed keys are echoed back.
  parameters: mocked({ store: BOARD, bridge: { methods: { input: echoInput } } }),
  args: { sessionId: "s-zsh", shown: true, active: true },
  argTypes: {
    sessionId: { control: "select", options: ["s-zsh", "s-dev", "s-test", "s-unknown"] },
    shown: { control: "boolean" },
    active: { control: "boolean" },
  },
  decorators: [screen],
} satisfies Meta<typeof TerminalView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A shell with some history; click in and type, the keys come back as a shell would echo them. */
export const Shell: Story = {};

export const DevServer: Story = { args: { sessionId: "s-dev" } };

/** A run that failed, in the theme's red. */
export const FailedTests: Story = { args: { sessionId: "s-test" } };

/** Settings > Terminal: a larger font and a bar cursor that does not blink. */
export const LargerFontBarCursor: Story = {
  parameters: mocked({ store: { ...BOARD, settings: { terminalFontSize: 16, terminalCursorStyle: "bar", terminalCursorBlink: false } } }),
};

/** A session the store does not know: the view draws nothing until it does. */
export const UnknownSession: Story = { args: { sessionId: "s-unknown" } };
