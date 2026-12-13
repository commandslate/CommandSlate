import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { action } from "storybook/actions";

import { AGENT_READ, REVIEW_RUN, RUNS } from "../../../.storybook/samples/workflows.ts";
import type { WorkflowsFocus } from "../store.ts";
import { WorkflowsPanel } from "./Workflows.tsx";

/** The panel with its focus kept here, so phases open and agents drill in as they do in the app. */
function Live(props: { runs: typeof RUNS; focus?: WorkflowsFocus }) {
  const [focus, setFocus] = useState<WorkflowsFocus>(props.focus ?? { reveal: 0, open: [] });
  return (
    <WorkflowsPanel
      runs={props.runs}
      focus={focus}
      actions={{
        onToggle: (runId, phase) => {
          const key = `${runId}\n${phase}`;
          setFocus((f) => ({ ...f, open: f.open.includes(key) ? f.open.filter((k) => k !== key) : [...f.open, key] }));
        },
        onOpenAgent: (runId, agentId) => setFocus((f) => ({ ...f, runId, agentId })),
        onBack: () => setFocus((f) => ({ ...f, agentId: undefined, reveal: f.reveal + 1 })),
        onStop: action("stop"),
        read: async (runId, agentId) => ({ ...AGENT_READ, runId, agentId }),
      }}
    />
  );
}

const meta = {
  title: "Workflows/Workflows",
  component: Live,
  args: { runs: RUNS },
  // The panel fills a deck surface, so it needs one to fill.
  decorators: [
    (Story) => (
      <div style={{ height: 720, maxWidth: 420, display: "flex", flexDirection: "column", border: "1px solid var(--cs-border)", borderRadius: 8, background: "var(--cs-surface)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Live>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Working runs first, then the settled ones, each part newest first. */
export const Runs: Story = {};

/** A run asked for from its chat card, its phases open. */
export const Focused: Story = { args: { focus: { runId: REVIEW_RUN.id, reveal: 1, open: [`${REVIEW_RUN.id}\nFind`, `${REVIEW_RUN.id}\nVerify`] } } };

/** A phase of many agents, open, with its status filter. */
export const ManyAgents: Story = { args: { focus: { reveal: 0, open: ["wf-wide\nAudit"] } } };

/** An agent drilled into. */
export const Agent: Story = { args: { focus: { runId: REVIEW_RUN.id, agentId: "a2", reveal: 0, open: [] } } };

export const Empty: Story = { args: { runs: [] } };
