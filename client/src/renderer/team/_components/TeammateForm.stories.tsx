import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { PROVIDERS, REVIEWER_SETTINGS, SIDEBAR_STATUS, sidebarStore, TEAM_ROLES } from "../../../../.storybook/samples/sidebar.tsx";
import type { TeammateSettings } from "../../../engine/wire.ts";
import { TeammateForm } from "./TeammateForm.tsx";

/** The team view's body: a column the form scrolls in. */
const inView: Decorator = (Story) => (
  <div style={{ height: 780, display: "flex", flexDirection: "column", background: "var(--cs-bg)" }}>
    <Story />
  </div>
);

const pick = (selector: string) => document.querySelector<HTMLElement>(selector)!;

/** A new teammate's form, with the roles it starts from. */
const newForm = sidebarStore({ view: "team", teamRoles: TEAM_ROLES, teamForm: { teammate: null } });

/**
 * Makes or changes a teammate. Save asks `saveTeammate`, left pending, so
 * the form stays saving; Cancel closes the form in the store.
 */
const meta = {
  title: "Team/TeammateForm",
  component: TeammateForm,
  decorators: [inView],
  parameters: { layout: "fullscreen", ...mocked({ store: newForm }) },
  args: { teammate: null },
} satisfies Meta<typeof TeammateForm>;

export default meta;
type Story = StoryObj<typeof meta>;

/** New: start from a role or a blank page; Create team bot waits on an intent. */
export const New: Story = {};

/** The engine sent no roles: a blank page only. */
export const NewWithoutRoles: Story = { parameters: mocked({ store: { teamRoles: [] } }) };

/** A role picked fills in its intent and colour, and Create team bot is on. */
export const FromARole: Story = {
  play: async () => {
    await userEvent.click(pick("[data-role=researcher]"));
  },
};

/** Changing a saved teammate that only reads: more instructions open, and the read-only note. */
export const Editing: Story = {
  args: { teammate: REVIEWER_SETTINGS },
  parameters: mocked({ store: { teamForm: { teammate: REVIEWER_SETTINGS } } }),
};

/** A role that never offers threads may still start them: ticked it starts them, unticked it goes back to never. */
export const ResearcherStartsThreads: Story = {
  play: async () => {
    await userEvent.click(pick("[data-role=researcher]"));
    const box = () => pick("[data-action=starts-threads]");
    await expect(box()).toHaveAttribute("aria-checked", "false");
    await userEvent.click(box());
    await expect(box()).toHaveAttribute("aria-checked", "true");
    await userEvent.click(box());
    await expect(box()).toHaveAttribute("aria-checked", "false");
  },
};

/** Edit face opens the face builder. */
export const EditingTheFace: Story = {
  args: { teammate: REVIEWER_SETTINGS },
  parameters: mocked({ store: { teamForm: { teammate: REVIEWER_SETTINGS } } }),
  play: async () => {
    await userEvent.click(pick("[data-action=edit-face]"));
  },
};

/** Saved, the engine not answered yet. */
export const Saving: Story = {
  play: async () => {
    await userEvent.type(pick("[data-field=name]"), "Quill");
    await userEvent.type(pick("[data-field=intent]"), "Keep the README and the docs site true to the code.");
    await userEvent.click(pick("[data-action=save-teammate]"));
  },
};

/** The engine refused the save; its words take the foot. */
export const Refused: Story = {
  parameters: mocked({ bridge: { ask: { saveTeammate: () => ({ ok: false, reason: "A teammate named Quill is already on the team." }) } } }),
  play: Saving.play,
};

/** An engine that runs a teammate on every harness (run2, trun2), each of them installed. */
const everyHarness = {
  status: { ...SIDEBAR_STATUS, capabilities: [...SIDEBAR_STATUS.capabilities, "run2", "trun2"] },
  providers: PROVIDERS.map((p) => ({ ...p, installed: true })),
};

/** A teammate that may edit, on [providerId]: Triage, which fixes one-line breaks. */
const editorOn = (providerId: string, model?: string): TeammateSettings => ({
  ...REVIEWER_SETTINGS,
  id: "m-triage",
  name: "Triage",
  role: "triage",
  hue: 3,
  intent: "Keep the build green.",
  mayDo: "Fix one-line breaks directly.",
  threadStart: "auto",
  edits: true,
  providerId,
  model,
  effort: undefined,
});

/** [teammate]'s form on an engine that runs every harness. */
const onEveryHarness = (teammate: TeammateSettings) => ({
  args: { teammate },
  parameters: mocked({ store: { ...everyHarness, teamForm: { teammate } } }),
});

/** Opens the model picker, on [tab] when given. */
const openPicker = (tab?: string) => async () => {
  await userEvent.click(pick("[data-action=model]"));
  if (tab) await userEvent.click(pick(`[data-tab=${tab}]`));
};

/** The model picker has a tab per harness the engine runs a teammate on. */
export const EveryHarness: Story = { ...onEveryHarness(editorOn("claude", "opus")), play: openPicker() };

/** A teammate on Claude Code. */
export const OnClaudeCode: Story = onEveryHarness(editorOn("claude", "opus"));

/** A teammate on Codex. */
export const OnCodex: Story = onEveryHarness(editorOn("codex", "gpt-5.5"));

/** A teammate on Grok: it may edit, so Grok is offered. */
export const OnGrok: Story = onEveryHarness(editorOn("grok", "grok-code"));

/** A teammate on Antigravity. */
export const OnAntigravity: Story = onEveryHarness(editorOn("antigravity"));

/** A teammate that only reads: Grok's tab is open to it like the others. */
export const ReadOnlyGrokPickable: Story = { ...onEveryHarness(REVIEWER_SETTINGS), play: openPicker("grok") };

/** A read-only teammate on Grok: a note says it is told to stay read-only, and Save is open. */
export const ReadOnlyOnGrok: Story = onEveryHarness({ ...REVIEWER_SETTINGS, providerId: "grok", model: "grok-code", effort: undefined });

export const BothThemes: Story = {
  args: { teammate: REVIEWER_SETTINGS },
  parameters: { ...mocked({ store: { teamForm: { teammate: REVIEWER_SETTINGS } } }), layout: "fullscreen" },
  globals: { theme: "side-by-side" },
};
