import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import { TeammateHome, type HomeLanes, type HomeMemory } from "./TeammateHome.tsx";

/** At a page's size, as the Team page shows it. */
const inPage: Decorator = (Story) => (
  <div style={{ height: "100vh", minHeight: 640, display: "flex", containerType: "inline-size" }}>
    <Story />
  </div>
);

const LANES: HomeLanes = {
  needsYou: [
    { id: "q1", kind: "question", title: "Should the retry cap be 3 or 5?", detail: "The nightly sync failed twice on the same rate limit; I can raise the cap or back off longer.", when: "4 min ago" },
    { id: "p1", kind: "thread", title: "Fix flaky upload test", detail: "command-slate · fix/flaky-upload-test", when: "20 min ago" },
    { id: "r1", kind: "refused", title: "linear-mod asked for a run", detail: "linear-mod is not allowed to ask this bot.", source: "linear-mod", when: "1 h ago" },
  ],
  inProgress: [
    { id: "t1", kind: "threadRunning", title: "Add retry to webhook sender", detail: "Coordinator with 2 sub-threads, 1 merged", state: "working" },
    { id: "a1", kind: "automation", title: "Morning triage", detail: "Running since 09:00", state: "working" },
  ],
  planned: [
    { id: "a2", kind: "automation", title: "Daily dependency check", detail: "Every day at 09:00", when: "in 14 h" },
    { id: "a3", kind: "automation", title: "Review finished threads", detail: "When a thread I started finishes", when: "On event" },
    { id: "a4", kind: "automation", title: "Weekly changelog draft", detail: "Mondays at 08:30", paused: true },
  ],
  closed: [
    { id: "c1", kind: "run", title: "Morning triage", detail: "3 new issues labelled, 1 thread proposed.", when: "yesterday", state: "done", caughtUp: true },
    { id: "c2", kind: "run", title: "Daily dependency check", detail: "Failed: npm registry timed out.", when: "2 days ago", state: "error" },
  ],
};

const MEMORY: HomeMemory = {
  soul: "I keep the engine's teammate code honest: I review changes to team.rs and the prompts, and I start threads for the fixes I find.",
  memory: "- main is protected; changes land by MR.\n- Engine tests: `cargo test` in rust/engine.\n- The operator prefers one commit per logical change.",
  canUndoSoul: false,
  canUndoMemory: true,
};

/**
 * A bot's Home: what needs you, what it is doing, what its automations will
 * do next and what is done, beside its memory.
 */
const meta = {
  title: "Team/TeammateHome",
  component: TeammateHome,
  decorators: [inPage],
  parameters: { layout: "fullscreen" },
  args: {
    lanes: LANES,
    memory: MEMORY,
    onOpen: fn(),
    onDismiss: fn(),
    onPause: fn(),
    onRunNow: fn(),
    onAllow: fn(),
    onSaveMemory: fn(),
    onUndoMemory: fn(),
  },
} satisfies Meta<typeof TeammateHome>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A busy bot: a question, a proposal and a refused trigger wait on you. */
export const Busy: Story = {};

/** A new bot: every lane empty, its memory not written yet. */
export const Empty: Story = {
  args: {
    lanes: { needsYou: [], inProgress: [], planned: [], closed: [] },
    memory: { soul: "", memory: "", canUndoSoul: false, canUndoMemory: false },
  },
};

/** Editing MEMORY.md: Save sends the whole file. */
export const EditingMemory: Story = {
  play: async ({ canvasElement, args }) => {
    const page = within(canvasElement);
    const note = canvasElement.querySelector<HTMLElement>('[data-file="memory"]')!;
    await userEvent.click(within(note).getByRole("button", { name: "Edit" }));
    const box = within(note).getByRole("textbox");
    await userEvent.clear(box);
    await userEvent.type(box, "Releases are cut on Thursdays.");
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await expect(args.onSaveMemory).toHaveBeenCalledWith("memory", "Releases are cut on Thursdays.");
  },
};
