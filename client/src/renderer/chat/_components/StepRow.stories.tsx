import type { Meta, StoryObj } from "@storybook/react-vite";
import { Brain, CircleX, FileText, SquareTerminal, Wrench } from "lucide-react";

import { EDIT_DIFF } from "../../../../.storybook/fixtures/chat.ts";
import { clickFirst } from "../../../../.storybook/fixtures/play.ts";
import { l10n } from "../../l10n.ts";
import { DiffCount } from "../../ui/DiffBlock.tsx";
import { StepRow } from "./StepRow.tsx";

const ICONS = {
  terminal: <SquareTerminal size={15} />,
  file: <FileText size={15} />,
  thought: <Brain size={15} />,
  tool: <Wrench size={15} />,
};

const openRow = clickFirst("button[aria-expanded]");

const body = <pre style={{ margin: 0 }}>PASS test/session.test.ts{"\n"}Tests: 2 passed, 2 total</pre>;

const meta = {
  title: "Chat/StepRow",
  component: StepRow,
  decorators: [(Story) => <div style={{ maxWidth: 760 }}>{Story()}</div>],
  args: { icon: ICONS.terminal, verb: "Ran a command", detail: "npm test -- session", trailing: <span>8.4s</span>, children: body },
  argTypes: {
    icon: { control: "select", options: Object.keys(ICONS), mapping: ICONS },
    verb: { control: "text" },
    detail: { control: "text" },
    failed: { control: "boolean" },
    trailing: { control: false },
    children: { control: false },
  },
} satisfies Meta<typeof StepRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A row with a body: a button, closed. */
export const Default: Story = {};

export const Open: Story = { play: openRow };

/** Nothing to open: the row is not a button and has no chevron. */
export const NothingToOpen: Story = { args: { icon: ICONS.file, verb: "Read a file", detail: "src/session.ts", trailing: undefined, children: undefined } };

/** A diff count at the right, as an edit shows it. */
export const WithDiffCount: Story = { args: { icon: ICONS.tool, verb: "Edited a file", detail: "src/session.ts", trailing: <DiffCount diff={EDIT_DIFF} /> } };

export const Failed: Story = { args: { failed: true, verb: "Ran a command", detail: "npm run lint", trailing: <CircleX size={14} /> } };

/** No detail: the verb alone. */
export const VerbOnly: Story = { args: { icon: ICONS.thought, verb: l10n.thought, detail: undefined, trailing: undefined } };
