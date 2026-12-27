import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { action } from "storybook/actions";

import { ABORTED, EXPLORER, LONG_FEED, MIGRATOR, QUIET, REVIEWER, UNSTREAMED } from "../../../.storybook/samples/subAgents.tsx";
import type { ChatSubAgent } from "../../engine/wire.ts";
import { SubAgentsPanel } from "./SubAgents.tsx";

const ALL = [EXPLORER, REVIEWER, MIGRATOR, { ...QUIET, canStop: true }, UNSTREAMED, ABORTED];

/** The panel with the opened agent kept here, so one opens and goes back as in the app. */
function Live(props: { agents: ChatSubAgent[]; openId?: string }) {
  const [openId, setOpenId] = useState(props.openId);
  return <SubAgentsPanel agents={props.agents} openId={openId} onOpen={setOpenId} onBack={() => setOpenId(undefined)} onStop={action("stop")} />;
}

const meta = {
  title: "SubAgents/SubAgents",
  component: Live,
  args: { agents: ALL },
  // The panel fills a deck surface, so it needs one to fill.
  decorators: [
    (Story) => (
      <div style={{ height: 640, maxWidth: 420, display: "flex", flexDirection: "column", border: "1px solid var(--cs-border)", borderRadius: 8, background: "var(--cs-surface)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Live>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The working ones first; only one a running Claude Code chat can stop has Stop. */
export const List: Story = {};

/** At work: its plan, and its log at the newest line. */
export const Working: Story = { args: { agents: [{ ...EXPLORER, canStop: true }], openId: EXPLORER.id } };

/** Done: from what it was asked to its result. */
export const Finished: Story = { args: { openId: REVIEWER.id } };

export const Failed: Story = { args: { openId: MIGRATOR.id } };

/** A long log opens at its end, its earlier steps offered. */
export const LongLog: Story = { args: { agents: [{ ...EXPLORER, feed: LONG_FEED }], openId: EXPLORER.id } };

export const Empty: Story = { args: { agents: [] } };
