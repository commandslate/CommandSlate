import type { Meta, StoryObj } from "@storybook/react-vite";
import { fireEvent } from "storybook/test";

import { SAMPLE_FOLDERS, SAMPLE_ROOT } from "../../../../.storybook/samples/hub.tsx";
import { ProjectRow } from "./ProjectRow.tsx";

const ago = (minutes: number) => Date.now() - minutes * 60_000;

// A click opens New thread on the row's folder through the store, which has no callback to log.
const meta = {
  title: "Projects/ProjectRow",
  component: ProjectRow,
  args: { folder: SAMPLE_FOLDERS[0]!, shown: "acme-api", threads: 2, lastActive: ago(120) },
  argTypes: {
    folder: { control: "text" },
    shown: { control: "text" },
    threads: { control: { type: "number", min: 0 } },
    lastActive: { control: "date" },
  },
  // A container, as the hub's list is, so the row's wide and narrow layouts apply.
  decorators: [(Story) => <div style={{ maxWidth: 720, containerType: "inline-size" }}><Story /></div>],
} satisfies Meta<typeof ProjectRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Open threads on it, the last active two hours ago; hover to see New thread light. */
export const Default: Story = {};

/** A right click on the row: New Thread, sync, open the folder in an app or the file manager, copy its path. */
export const MenuOpen: Story = {
  args: { onSync: () => {} },
  play: ({ canvasElement }) => {
    const row = canvasElement.querySelector<HTMLElement>("[data-project-row]");
    if (row) fireEvent.contextMenu(row, { clientX: row.getBoundingClientRect().left + 60, clientY: row.getBoundingClientRect().bottom });
  },
};

export const OneThread: Story ={ args: { threads: 1, lastActive: ago(5) } };

/** Nothing has run on it yet. */
export const NoThreadsYet: Story = { args: { threads: 0, lastActive: undefined } };

/** Last moved weeks ago, with every thread on it since archived. */
export const Quiet: Story = { args: { threads: 0, lastActive: ago(60 * 24 * 30) } };

/** A name too long for the row. */
export const LongName: Story = {
  args: {
    folder: `${SAMPLE_ROOT}/a-service-whose-name-runs-on-far-longer-than-the-row-can-hold-without-cutting-it`,
    shown: "a-service-whose-name-runs-on-far-longer-than-the-row-can-hold-without-cutting-it",
    threads: 12,
  },
};

/** Its last sync stopped short: the warnings, Fix with agent beside them, and Sync with Remote in the actions menu. */
export const SyncWarnings: Story = {
  args: {
    syncWarnings: ["Diverged from origin/main: 2 ahead, 3 behind"],
    syncDetail: "hint: Diverging branches can't be fast-forwarded",
    onSync: () => undefined,
    onFix: () => undefined,
  },
};

/** A sync running on it: Fix with agent waits for it. */
export const Syncing: Story = { args: { ...SyncWarnings.args, syncing: true } };

/** The hub's list: several rows stacked. */
export const List: Story = {
  parameters: { controls: { disable: true } },
  render: () => (
    <div style={{ display: "grid", gap: 4 }}>
      <ProjectRow folder={SAMPLE_FOLDERS[0]!} shown="acme-api" threads={2} lastActive={ago(12)} />
      <ProjectRow folder={SAMPLE_FOLDERS[1]!} shown="acme-web" threads={1} lastActive={ago(60 * 26)} />
      <ProjectRow folder={SAMPLE_FOLDERS[2]!} shown="acme-mobile" threads={0} />
    </div>
  ),
};

/** Rows that open their deck beside the hub, the first one chosen: only it shows New thread until another is pointed at. */
export const ChosenList: Story = {
  parameters: { controls: { disable: true } },
  render: () => (
    <div style={{ display: "grid", gap: 4 }}>
      <ProjectRow folder={SAMPLE_FOLDERS[0]!} shown="acme-api" threads={2} lastActive={ago(12)} onSelect={() => {}} selected />
      <ProjectRow folder={SAMPLE_FOLDERS[1]!} shown="acme-web" threads={1} lastActive={ago(60 * 26)} onSelect={() => {}} />
      <ProjectRow folder={SAMPLE_FOLDERS[2]!} shown="acme-mobile" threads={0} onSelect={() => {}} />
    </div>
  ),
};
