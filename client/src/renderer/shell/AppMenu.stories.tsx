import type { Meta, StoryObj } from "@storybook/react-vite";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { BOARD, SAMPLE_DIR, THREADS } from "../../../.storybook/mocks/sampleBoard.ts";
import type { Asking } from "../store.ts";
import { AppMenu } from "./AppMenu.tsx";

/**
 * AppMenu draws nothing of its own: it tells the main process what the menu
 * bar shows (the `menu` call in Actions) and opens the dialog an item asked for.
 */
const meta = {
  title: "Shell/AppMenu",
  component: AppMenu,
  parameters: {
    layout: "fullscreen",
    ...mocked({
      store: BOARD,
      bridge: {
        ask: {
          threads: () => ({ type: "threads", workspaceDir: SAMPLE_DIR, threads: THREADS }),
          workspacesRoot: () => ({ type: "workspacesRoot", root: "/Users/sample/Workspaces", custom: false, exists: true, folders: [] }),
        },
      },
    }),
  },
  decorators: [
    (Story) => (
      <div style={{ height: 640 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AppMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

const asking = (what: Asking) => mocked({ store: { asking: what } });

/** Nothing asked for: no dialog, only the menu bar's state sent to the main process. */
export const NothingAsked: Story = {};

/** View > Command Palette. */
export const Palette: Story = { parameters: asking("palette") };

/** Go to File: search across the thread's repos. */
export const Search: Story = { parameters: asking("search") };

/** File > New Space: the palette on its first page, the space's name. */
export const NewWorkspace: Story = { parameters: mocked({ store: { asking: "newSpace" } }) };

/** The worktrees dialog; its rows wait on the engine. */
export const Worktrees: Story = { parameters: asking("worktrees") };

/** A workspace's settings, asked for from its menu. */
export const WorkspaceSettings: Story = { parameters: mocked({ store: { workspaceSettingsFor: SAMPLE_DIR } }) };
