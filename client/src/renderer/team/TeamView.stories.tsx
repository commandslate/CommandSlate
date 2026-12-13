import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";

import type { TeammateHomeReply, TeammateMemoryReply } from "../../engine/wire.ts";

import { mocked, SAMPLE_STATUS, type BridgeMock } from "../../../.storybook/mocks/index.ts";
import { ACME, MATE_REVIEWER, REVIEWER_AGENT_CHAT, REVIEWER_CHAT, REVIEWER_CHAT_WITH_AGENTS, REVIEWER_SETTINGS, SIDEBAR_STATUS, sidebarStore, TEAM_ROLES } from "../../../.storybook/samples/sidebar.tsx";
import { TeamView } from "./TeamView.tsx";

/** The centre panel at a window's size, flush to its edges as on the board. */
const inWindow: Decorator = (Story) => (
  <div style={{ height: "100vh", minHeight: 640, display: "flex" }}>
    <Story />
  </div>
);

/** The team view with Ada open and her chat read. */
const withChat = sidebarStore({ view: "team", teammateId: MATE_REVIEWER.id, teammateChat: REVIEWER_CHAT });

/**
 * The Team page: the teammate picked in the list with its chat, or the
 * form. Sending runs the store's `sendToTeammate`, which asks the engine
 * and is left pending.
 */
const meta = {
  title: "Team/TeamView",
  component: TeamView,
  decorators: [inWindow],
  parameters: { layout: "fullscreen", ...mocked({ store: withChat }) },
} satisfies Meta<typeof TeamView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A teammate's chat, with edit and remove in the bar. */
export const Chat: Story = {};

/** An engine whose teammate turns take thread references (tref2): `@` in the composer offers every thread of the space but the archived ones. */
const REFS_STATUS = { ...SIDEBAR_STATUS, capabilities: [...SIDEBAR_STATUS.capabilities, "trun1", "tref1", "tref2"] };

/** A teammate's chat with thread references: the sent message keeps its chips, and `@` lists the space's threads with their state and branch. */
export const ThreadRefs: Story = {
  parameters: mocked({
    store: {
      status: REFS_STATUS,
      teammateChat: {
        ...REVIEWER_CHAT,
        messages: [
          {
            ...REVIEWER_CHAT.messages[0]!,
            text: "Merge these two into one integration branch and check they build together.",
            threadRefs: [
              { threadId: "t-rate-limit", title: "Rate limit the public API" },
              { threadId: "t-shared-types", title: "Share types between web and api" },
            ],
          },
          REVIEWER_CHAT.messages[1]!,
        ],
      },
    },
  }),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector('[data-thread-ref="t-shared-types"]')).toBeInTheDocument();
    await userEvent.type(within(canvasElement).getByRole("textbox"), "@");
    await waitFor(() => expect(canvasElement.querySelector('[data-mention-thread="t-rate-limit"]')).toBeInTheDocument());
  },
};

/** Mid-turn. */
export const Working: Story = { parameters: mocked({ store: { teammateChat: { ...REVIEWER_CHAT, working: true } } }) };

/** Outside agents hold chats of their own with it: a switch over the chat, on the operator's. */
export const OutsideChats: Story = { parameters: mocked({ store: { teammateChat: REVIEWER_CHAT_WITH_AGENTS } }) };

/** An outside agent's chat picked on the switch: read-only, its tool approval answerable. */
export const OutsideChatShown: Story = {
  parameters: mocked({
    store: { teammateChat: REVIEWER_CHAT_WITH_AGENTS, teammateAgent: { workspaceDir: ACME.workspaceDir, teammateId: MATE_REVIEWER.id, agentId: "codex" }, teammateAgentChat: REVIEWER_AGENT_CHAT },
  }),
};

/** Its chat not read yet. */
export const ChatLoading: Story = { parameters: mocked({ store: { teammateChat: null } }) };

/** A refused send under the composer. */
export const SendError: Story = { parameters: mocked({ store: { sendError: "The teammate's chat could not start: claude was not found on PATH." } }) };

/** An engine that cannot write the team: no edit, remove or new teammate. */
export const ReadOnlyEngine: Story = { parameters: mocked({ store: { status: SAMPLE_STATUS } }) };

/** Team, nobody picked. */
export const PickATeammate: Story = { parameters: mocked({ store: { teammateId: null, teammateChat: null } }) };

/** No teammates yet. */
export const EmptyTeam: Story = { parameters: mocked({ store: { team: [], teammateId: null, teammateChat: null } }) };

/** The form on a new teammate. */
export const NewTeammate: Story = { parameters: mocked({ store: { teammateId: null, teamForm: { teammate: null }, teamRoles: TEAM_ROLES } }) };

/** The form on Ada's settings. */
export const EditTeammate: Story = { parameters: mocked({ store: { teamForm: { teammate: REVIEWER_SETTINGS } } }) };

/** A skill as `teammateSkills` lists it. */
const skill = (name: string, origin: string, description: string) => ({
  name,
  skill: name,
  description,
  path: `/Users/sample/.claude/skills/${name}/SKILL.md`,
  origin,
  source: "claude",
  userInvocable: true,
  modelInvocable: true,
  native: false,
});
const SKILLS = [
  skill("grilling", "user", "Grill the user relentlessly about a plan, decision, or idea."),
  skill("rust-skills", "user", "Rust rules for writing, reviewing, and refactoring Rust code."),
  skill("release-a-nightly", "command-slate", "Cut and publish a nightly build of the desktop app."),
];

/** A `/` in the composer: the built-in /deep-dive and /brainstorm first, then its skills (tskill1). */
export const SlashCommands: Story = {
  parameters: mocked({
    store: { status: { ...SIDEBAR_STATUS, capabilities: [...SIDEBAR_STATUS.capabilities, "trun1", "tskill1"] }, teammateSkills: { [MATE_REVIEWER.id]: SKILLS } },
    bridge: { ask: { teammateSkills: () => ({ type: "threadSkills", skills: SKILLS }) } },
  }),
  play: async ({ canvasElement }) => {
    await userEvent.type(within(canvasElement).getByRole("textbox"), "/");
  },
};

/** An engine that acts on a pick and clears a conversation (tbar1), running every agent's chat. */
const BAR_STATUS = { ...SIDEBAR_STATUS, capabilities: [...SIDEBAR_STATUS.capabilities, "wake1", "run2", "trun1", "trun2", "tskill1", "tbar1"] };
const onBar = (mate: Partial<typeof MATE_REVIEWER> = {}, working = false) =>
  mocked({
    store: {
      status: BAR_STATUS,
      team: [{ ...MATE_REVIEWER, model: "opus", effort: "high", edits: false, ...mate }],
      teammateSkills: { [MATE_REVIEWER.id]: SKILLS },
      teammateChat: { ...REVIEWER_CHAT, working },
    },
    bridge: { ask: { teammateSkills: () => ({ type: "threadSkills", skills: SKILLS }) } },
  });

/** The bar under the composer: Clear conversation on the left, the model picker in place of the agent's name (tbar1). */
export const Bar: Story = { parameters: onBar() };

/** The picker's panel: every agent a teammate runs on, with no access toggle and no extra. */
export const BarPicker: Story = {
  parameters: onBar(),
  play: async ({ canvasElement }) => {
    await userEvent.click(canvasElement.querySelector<HTMLElement>("[data-action=model]")!);
  },
};

/** A read-only teammate on an agent that is only told to stay so: the mark beside the picker says it. */
export const BarAskedReadOnly: Story = { parameters: onBar({ provider: "antigravity", model: undefined, effort: undefined }) };

/** Clear conversation asks first, and says a running turn stops. */
export const Clearing: Story = {
  parameters: onBar({}, true),
  play: async ({ canvasElement }) => {
    await userEvent.click(canvasElement.querySelector<HTMLElement>("[data-action=clear-chat]")!);
  },
};

/** `/clear` asks the same question, and is never sent. */
export const SlashClear: Story = {
  parameters: onBar(),
  play: async ({ canvasElement }) => {
    await userEvent.type(within(canvasElement).getByRole("textbox"), "/clear{Enter}");
  },
};

/** Remove in the bar asks first. */
export const Removing: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(canvasElement.querySelector<HTMLElement>("[data-action=remove-teammate]")!);
  },
};

/** An engine with Homes (tauto1), memory (tmem1) and mod triggers (ttrig1). */
const HOME_STATUS = { ...SIDEBAR_STATUS, capabilities: [...SIDEBAR_STATUS.capabilities, "tauto1", "tmem1", "ttrig1"] };
const HOUR = 3_600_000;
const NOW = Date.now();
const HOME: TeammateHomeReply = {
  type: "teammateHome",
  automations: [
    { id: "triage", name: "Morning triage", prompt: "Triage new issues.", when: { every: "weekdays", at: "09:00" }, nextMs: NOW + 14 * HOUR },
    { id: "review", name: "Review finished threads", prompt: "Review it.", when: { on: "thread.finished" } },
    { id: "changelog", name: "Changelog draft", prompt: "Draft it.", when: { every: "weekly", day: "mon", at: "08:30" }, paused: true },
  ],
  runs: [
    { id: "r2", automationId: "triage", name: "Morning triage", trigger: "weekdays at 09:00", startedMs: NOW - 26 * HOUR, endedMs: NOW - 25 * HOUR, status: "done", result: "3 new issues labelled, 1 thread proposed.", late: true },
    { id: "r1", automationId: "review", name: "Review finished threads", trigger: "thread.finished", startedMs: NOW - 50 * HOUR, endedMs: NOW - 49 * HOUR, status: "failed", result: "The checkout was gone." },
  ],
  refused: [{ id: "x1", source: "linear-mod", text: "Triage ENG-412: uploads time out on large files.", atMs: NOW - HOUR }],
  threads: [
    { threadId: "t-blocked", title: "Fix the flaky upload test", status: "blocked", note: "Which retry cap: 3 or 5?" },
    { threadId: "t-running", title: "Add retry to the webhook sender", status: "other" },
  ],
};
const MEMORY: TeammateMemoryReply = {
  type: "teammateMemory",
  soul: "I review the engine's teammate code and start threads for what I find.",
  soulPath: "/w/team/m-ada/SOUL.md",
  memory: "- main is protected; changes land by MR.\n- Engine tests: cargo test in rust/engine.",
  memoryPath: "/w/team/m-ada/MEMORY.md",
  canUndoSoul: false,
  canUndoMemory: true,
};
const onHome = (home: TeammateHomeReply = HOME, more: NonNullable<BridgeMock["ask"]> = {}) =>
  mocked({
    store: { status: HOME_STATUS, teammatePage: "home", teammateHome: home, teammateMemory: MEMORY, team: [{ ...MATE_REVIEWER, homeWaiting: 2 }] },
    bridge: {
      ask: {
        teammateHome: () => home,
        teammateMemory: () => MEMORY,
        runTeammateAutomation: (body) => ({
          ...home,
          runs: [{ id: "r3", automationId: body.automationId, name: "Morning triage", trigger: "run now", startedMs: Date.now(), status: "running" }, ...home.runs],
        }),
        setTeammateAutomation: (body) => ({ ...home, automations: home.automations.map((a) => (a.id === body.automationId ? { ...a, paused: body.paused, nextMs: undefined } : a)) }),
        answerRefusedTrigger: (body) => ({
          ...home,
          refused: home.refused.filter((r) => r.id !== body.refusedId),
          runs: body.allow ? [{ id: "r4", automationId: "mod-linear-mod", name: "Asked by linear-mod", trigger: "bot.trigger: linear-mod", startedMs: Date.now(), status: "running" }, ...home.runs] : home.runs,
        }),
        saveTeammateMemory: (body) => ({ ...MEMORY, [body.file === "soul" ? "soul" : "memory"]: body.text ?? "" }),
        ...more,
      },
    },
  });

/** Its Home: what needs you, what runs, its automations and what is done, beside its memory. */
export const Home: Story = { parameters: onHome() };

/** Run now: the run shows in progress at once. */
export const HomeRunNow: Story = {
  parameters: onHome(),
  play: async ({ canvasElement }) => {
    const lane = canvasElement.querySelector<HTMLElement>("[data-lane=planned]")!;
    await userEvent.click(lane.querySelector<HTMLElement>("[data-action=run-automation]")!);
    const progress = canvasElement.querySelector<HTMLElement>("[data-lane=inProgress]")!;
    await waitFor(() => expect(within(progress).getByText("Morning triage")).toBeInTheDocument());
  },
};

/** A refused run now: the teammate is busy, and the Home says so. */
export const HomeBusy: Story = {
  parameters: onHome(HOME, { runTeammateAutomation: () => ({ ok: false, reason: "Ada is busy. Run it again once its turn is over." }) }),
  play: async ({ canvasElement }) => {
    await userEvent.click(canvasElement.querySelector<HTMLElement>("[data-lane=planned] [data-action=run-automation]")!);
    await waitFor(() => expect(canvasElement.querySelector("[data-home-error]")).toHaveTextContent("busy"));
  },
};

/** Allow a mod that was refused: it may ask from now on, and its turn runs. */
export const HomeAllowTrigger: Story = {
  parameters: onHome(),
  play: async ({ canvasElement }) => {
    await userEvent.click(canvasElement.querySelector<HTMLElement>("[data-lane=needsYou] [data-kind=refused] [data-action=allow-source]")!);
    await waitFor(() => expect(canvasElement.querySelector("[data-kind=refused]")).toBeNull());
    await waitFor(() => expect(within(canvasElement.querySelector<HTMLElement>("[data-lane=inProgress]")!).getByText("Asked by linear-mod")).toBeInTheDocument());
  },
};

/** Dismiss a refused trigger: it leaves Home and nothing runs. */
export const HomeDismissTrigger: Story = {
  parameters: onHome(),
  play: async ({ canvasElement }) => {
    await userEvent.click(canvasElement.querySelector<HTMLElement>("[data-kind=refused] [data-action=dismiss]")!);
    await waitFor(() => expect(canvasElement.querySelector("[data-kind=refused]")).toBeNull());
    expect(within(canvasElement.querySelector<HTMLElement>("[data-lane=inProgress]")!).queryByText("Asked by linear-mod")).toBeNull();
  },
};

/** Back to its chat from the switch. */
export const HomeToChat: Story = {
  parameters: onHome(),
  play: async ({ canvasElement }) => {
    await userEvent.click(canvasElement.querySelector<HTMLElement>("[data-page=chat]")!);
    await waitFor(() => expect(canvasElement.querySelector("[data-lane]")).toBeNull());
  },
};
