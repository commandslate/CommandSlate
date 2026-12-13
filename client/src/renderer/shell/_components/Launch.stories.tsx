import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { API, BOARD, SAMPLE_DIR, SAMPLE_ROOT, WEB, WORKSPACE } from "../../../../.storybook/mocks/sampleBoard.ts";
import barStyles from "../BottomBar.module.scss";
import { Launch } from "./Launch.tsx";

const open = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const trigger = canvasElement.querySelector<HTMLButtonElement>('[data-action="launch"]');
  if (trigger) await userEvent.click(trigger);
};

/** Clicks a row of the open list's foot. */
const pick = (action: string) => async (context: { canvasElement: HTMLElement }) => {
  await open(context);
  const item = document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
  if (item) await userEvent.click(item);
};

const workspace = (change: Partial<typeof WORKSPACE>) => mocked({ store: { workspaces: [{ ...WORKSPACE, ...change }] } });

const meta = {
  title: "Shell/Launch",
  component: Launch,
  args: { className: barStyles.item },
  argTypes: { className: { control: false } },
  parameters: mocked({ store: BOARD }),
  // At the bar's left, where the list opens up from.
  decorators: [
    (Story) => (
      <div style={{ height: 420, display: "flex", alignItems: "flex-end", fontSize: "var(--cs-text-small)", color: "var(--cs-text-secondary)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Launch>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The bottom bar's button, with the workspace's folder count. */
export const Closed: Story = {};

/** The list: each folder with New terminal and New thread; the first is where terminals open by default. */
export const Open: Story = { play: open };

/** A folder picked for new terminals: it wears the badge, and the list offers to go back to the default. */
export const WithTerminalRoot: Story = { parameters: mocked({ store: { terminalRoots: { [SAMPLE_DIR]: WEB } } }), play: open };

/** A workspace without folders: the hint says how to add one. */
export const NoFolders: Story = { parameters: workspace({ folders: [] }), play: open };

/** No root folder: Add folder opens the system chooser and there is no Clone. */
export const NoRoot: Story = { parameters: workspace({ root: undefined }), play: open };

/** Many folders with long names: the names truncate and the list scrolls. */
export const ManyFolders: Story = {
  parameters: workspace({
    folders: [
      API,
      WEB,
      ...["acme-docs", "acme-infra", "acme-mobile", "acme-platform-gateway-service", "acme-billing-reconciliation-worker", "acme-design-tokens", "acme-analytics-pipeline", "acme-status-page"].map(
        (name) => `${SAMPLE_ROOT}/${name}`,
      ),
    ],
  }),
  play: open,
};

/** Add folder with a root: the dialog that links one of the root's folders. Its listing waits on the engine. */
export const AddFolderDialog: Story = { play: pick("launch-add-folder") };

/** Clone a repo into the root. */
export const CloneDialog: Story = { play: pick("launch-clone") };

/** No workspace open: nothing shows. */
export const NoWorkspace: Story = { parameters: mocked({ store: { workspaceDir: null } }) };
