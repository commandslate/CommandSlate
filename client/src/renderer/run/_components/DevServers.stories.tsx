import type { Meta, StoryObj } from "@storybook/react-vite";
import { fireEvent } from "storybook/test";

import { RUN_GROUPS } from "../../../../.storybook/samples/runTools.ts";
import { DevServers } from "./DevServers.tsx";

/**
 * Every run on the workspace, grouped: the workspace's own first, then a
 * thread each. Hover a row for its restart and stop (or close); its URL
 * opens in the Browser.
 */
const meta = {
  title: "Run/DevServers",
  component: DevServers,
  decorators: [(Story) => <div style={{ width: 300 }}>{Story()}</div>],
  args: { groups: RUN_GROUPS, busy: [] },
} satisfies Meta<typeof DevServers>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A dev server with its URL and a failed test run of the workspace's own, and a thread's agent's two. */
export const Grouped: Story = {};

/** One run going, with nothing else. */
export const One: Story = { args: { groups: [{ sessions: [RUN_GROUPS[0]!.sessions[0]!] }] } };

/** A restart is out for the dev server: its buttons wait. */
export const Busy: Story = { args: { busy: ["s-dev"] } };

/** An agent's server counting down to its idle stop, and one the idle stop ended (runlife1). */
export const IdleStop: Story = {
  args: {
    groups: [
      {
        threadId: "t-login",
        title: "Sign in with a passkey",
        sessions: [
          { ...RUN_GROUPS[1]!.sessions[0]!, idleStopsAt: Date.now() + 12 * 60_000 },
          { ...RUN_GROUPS[1]!.sessions[1]!, exitCode: undefined, stoppedBy: "idle", idleMinutes: 20 },
        ],
      },
    ],
  },
};

/** Nothing running: what to do instead. */
/** A right click on a run: show its output, open or copy its address, copy its command, restart, stop. */
export const MenuOpen: Story = {
  play: ({ canvasElement }) => {
    const row = canvasElement.querySelector<HTMLElement>('[data-run="s-dev"]');
    if (row) fireEvent.contextMenu(row, { clientX: row.getBoundingClientRect().left + 40, clientY: row.getBoundingClientRect().bottom });
  },
};

export const Empty: Story ={ args: { groups: [] } };

export const BothThemes: Story = { parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };
