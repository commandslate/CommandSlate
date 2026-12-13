import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { forgetHubPicks, HUB_STATUS, hubStore, SAMPLE_FOLDERS } from "../../../../.storybook/samples/hub.tsx";
import { IdeaBox } from "./IdeaBox.tsx";

const idea = (text: string, repos: string[] = [], files: string[] = []) => ({ idea: { text, repos, files, focus: 0 } });

/** The first match in the story's canvas; side by side there are two. */
const first = (root: HTMLElement, selector: string) => root.querySelector<HTMLElement>(selector)!;

const meta = {
  title: "Projects/IdeaBox",
  component: IdeaBox,
  args: { folders: SAMPLE_FOLDERS },
  argTypes: { folders: { control: "object" } },
  decorators: [(Story) => <div style={{ maxWidth: 880 }}><Story /></div>],
  parameters: mocked({ store: hubStore() }),
  beforeEach: forgetHubPicks,
} satisfies Meta<typeof IdeaBox>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Empty: Enter does nothing until something is typed. */
export const Default: Story = {};

/** Typed and untagged: it starts on no project, so there is no checkout chip. */
export const Typed: Story = {
  parameters: mocked({ store: hubStore(idea("Add a health check endpoint that reports the database and the queue")) }),
};

/** Asked for in words: "coordinate…" switches the Coordinate chip on; a click overrides it. */
export const Coordinate: Story = {
  parameters: mocked({
    store: hubStore(idea("Coordinate 6 threads to rebuild the checkout flow: 2 Claude, 2 Codex, 2 Grok")),
  }),
};

/** Asked for a plugin in words: the Plugin chip switches on, so the agent builds it with the plugin tools; a click overrides it. */
export const Plugin: Story = {
  parameters: mocked({ store: hubStore(idea("Make a plugin that lists my open pull requests")) }),
};

/** Tagged with repos: each `@name` in the text shows as a folder chip, the checkout chip picks Worktree or Main checkout for them, and Add a repo offers the rest. */
export const Tagged: Story = {
  parameters: mocked({ store: hubStore(idea("Share the request types between @acme-api and @acme-web", [SAMPLE_FOLDERS[0]!, SAMPLE_FOLDERS[1]!])) }),
};

/** A tag that starts the text: its chip keeps the room on its left, as one mid-line does. */
export const TagFirst: Story = {
  parameters: mocked({ store: hubStore(idea("@acme-api share the request types with @acme-web", [SAMPLE_FOLDERS[0]!, SAMPLE_FOLDERS[1]!])) }),
};

/** Files dropped, pasted or picked: they sit as chips over the text and go with the first turn. */
export const WithFiles: Story = {
  parameters: mocked({
    store: hubStore(idea("Match the login screen to this mock-up", [], ["/home/sam/Desktop/login-mockup.png", "/home/sam/notes/auth-spec.md"])),
  }),
};

/** Every repo tagged, so there is nothing left to add. */
export const AllTagged: Story = {
  parameters: mocked({ store: hubStore(idea("Bump the shared lint config everywhere", SAMPLE_FOLDERS)) }),
};

/** A long request: the box grows to its cap, then scrolls. */
export const LongRequest: Story = {
  parameters: mocked({
    store: hubStore(idea(Array.from({ length: 14 }, (_, i) => `Step ${i + 1}: a line of the request that keeps going so the box has to grow.`).join("\n"))),
  }),
};

/** Typing `@` lists the workspace's folders under the box. */
export const MentionList: Story = {
  play: async ({ canvasElement }) => {
    const box = first(canvasElement, "textarea[data-action='idea']");
    await userEvent.click(box);
    await userEvent.type(box, "Fix the login on @acme");
  },
};

/** An `@` that matches no folder and is no folder name, so nothing can be made of it. */
export const MentionNoMatch: Story = {
  play: async ({ canvasElement }) => {
    const box = first(canvasElement, "textarea[data-action='idea']");
    await userEvent.click(box);
    await userEvent.type(box, "@nothing_like_it");
  },
};

/** An `@` naming a folder the space has not got: Enter makes it as a new project and tags it. */
export const MentionCreate: Story = {
  play: async ({ canvasElement }) => {
    const box = first(canvasElement, "textarea[data-action='idea']");
    await userEvent.click(box);
    await userEvent.type(box, "Bill the orders from @acme-billing");
  },
};

const skill = (name: string, origin: string, description: string) => ({
  name,
  skill: name,
  description,
  path: `/Users/sample/.claude/skills/${name}/SKILL.md`,
  origin,
  source: "claude",
  userInvocable: true,
  modelInvocable: true,
  native: true,
});
/** The thread's skills: a repo's, the operator's, and one named like `/clear`, which `/` leaves out. */
const SKILLS = [
  skill("release", "acme-web", "Cut and publish a release of the web app."),
  skill("grilling", "user", "Grill the user relentlessly about a plan, decision, or idea."),
  skill("clear", "user", "Tidy the scratch folder."),
];
/** An engine that lists a new thread's skills (skills2). */
const withSkills = mocked({
  store: hubStore({ status: { ...HUB_STATUS, capabilities: [...HUB_STATUS.capabilities, "skills2"] } }),
  bridge: { ask: { draftSkills: () => ({ type: "threadSkills", skills: SKILLS }) } },
});

/** Typing `$` lists the skills the thread will have, as a thread's composer does; a pick finishes the name. */
export const SkillList: Story = {
  parameters: withSkills,
  play: async ({ canvasElement }) => {
    const box = first(canvasElement, "textarea[data-action='idea']");
    await userEvent.click(box);
    await userEvent.type(box, "Ship it with $");
  },
};

/** A `/` opening the request lists the same skills, never a session command such as `/clear`. */
export const SlashSkills: Story = {
  parameters: withSkills,
  play: async ({ canvasElement }) => {
    const box = first(canvasElement, "textarea[data-action='idea']");
    await userEvent.click(box);
    await userEvent.type(box, "/");
  },
};

/** The model picker, open over the box, with the access toggle on its foot. */
export const ModelMenuOpen: Story = {
  play: async ({ canvasElement }) => userEvent.click(first(canvasElement, "[data-action='model']")),
};

/** Enter pressed in the box: it starts the thread, and the box says so until the engine answers. */
const pressEnter = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  const box = first(canvasElement, "textarea[data-action='idea']");
  await userEvent.click(box);
  await userEvent.keyboard("{Enter}");
};

/** Enter pressed: the engine has not answered, so it reads Starting. */
export const Starting: Story = {
  parameters: mocked({ store: hubStore(idea("Add a health check endpoint to @acme-api", [SAMPLE_FOLDERS[0]!])) }),
  play: pressEnter,
};

/** The engine refused the new thread; its reason shows on the foot. */
export const Refused: Story = {
  parameters: mocked({
    store: hubStore(idea("Add a health check endpoint to @acme-api", [SAMPLE_FOLDERS[0]!])),
    bridge: { ask: { createThread: () => ({ ok: false, reason: "The workspace folder is not writable." }) } },
  }),
  play: pressEnter,
};

/** A workspace that asks before tools: the access chip beside the model chip says so. */
export const AskingBeforeTools: Story = {
  parameters: mocked({ store: hubStore({ approvalMode: "prompt", ...idea("Add a health check endpoint to @acme-api", [SAMPLE_FOLDERS[0]!]) }) }),
};

/** A workspace with no folders: only the repo chips' row is left, and it is empty. */
export const NoFolders: Story = { args: { folders: [] } };
