import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { pictureStore, readSamplePicture, samplePicture } from "../../../../.storybook/samples/chatImages.ts";
import { hubStore, SAMPLE_FOLDERS } from "../../../../.storybook/samples/hub.tsx";
import { withPointsPlugin } from "../../../../.storybook/samples/plugins.tsx";
import { l10n } from "../../l10n.ts";
import type { ThreadOption } from "../../lib/mention.ts";
import { keepDraft, keepQuotes } from "../_lib/drafts.ts";
import { catalog, type ArgumentOption, type SlashCommand } from "../_lib/slash.ts";
import { Composer } from "./Composer.tsx";

/** A Claude chat's commands, with two the CLI reported. */
const COMMANDS = catalog("claude", ["security-review", "pr-comments"], ["slash1", "slash2", "btw1"]);

const MODELS: ArgumentOption[] = [
  { value: "opus", label: "Opus", description: "Most capable, for complex work", primary: true },
  { value: "sonnet", label: "Sonnet", description: "Fast and capable, for everyday work", primary: true },
  { value: "haiku", label: "Haiku", description: "Fastest, for quick questions", primary: false },
];

const argumentOptions = (command: SlashCommand): ArgumentOption[] => (command.name === "model" ? MODELS : []);

/** The space's other threads, as a thread on acme-api is offered them. */
const THREADS: ThreadOption[] = [
  { id: "t-1", title: "Rate limit the public API", repos: ["acme-api"], branches: ["feature/rate-limit"], state: "finished", shared: true, at: 3 },
  { id: "t-3", title: "Share types between web and api", repos: ["acme-api", "acme-web"], branches: ["feature/shared-types"], state: "needsYou", shared: true, at: 2 },
  { id: "t-2", title: "Sign-in page redesign", repos: ["acme-web"], branches: ["feature/sign-in-redesign"], state: "open", shared: false, at: 1 },
];

/** A busy space: more threads than a bare `@` lists, some with like titles, one merged. */
const MANY: ThreadOption[] = [
  ...THREADS,
  ...["Billing export", "Billing webhooks", "Docs search", "Onboarding emails", "Dark mode tokens", "Audit log retention", "Billing webhooks retry"].map(
    (title, i): ThreadOption => ({
      id: `t-${10 + i}`,
      title,
      repos: [i % 2 ? "acme-web" : "acme-api"],
      branches: [`feature/${title.toLowerCase().replaceAll(" ", "-")}`],
      state: i === 6 ? "merged" : "open",
      shared: false,
      at: 0,
    }),
  ),
  { id: "t-31", title: "Release 2.4 notes", repos: ["acme-api", "acme-web", "acme-docs"], branches: ["release/2.4", "release/2.4-docs"], state: "abandoned", shared: false, at: 0 },
  { id: "t-32", title: "A long thread title that has to give way before the state and the branch beside it do", repos: ["acme-api"], branches: ["feature/a-very-long-branch-name-for-the-hint"], state: "open", shared: false, at: 0 },
];

const DRAFT = "Key the limiter on the account for signed-in requests.\nKeep the IP for visitors, and leave the dashboard on IP counts.";

const meta = {
  title: "Chat/Composer",
  component: Composer,
  args: {
    chatKey: "story-composer",
    placeholder: l10n.composerHint,
    onSend: fn(async () => true),
    onStop: fn(),
    onUnqueue: fn(),
    onAddRepo: fn(),
    working: false,
    attach: false,
  },
  argTypes: {
    chatKey: { control: "text" },
    placeholder: { control: "text" },
    attach: { control: "boolean" },
    quotes: { control: "boolean" },
    plus: { control: "object" },
    working: { control: "boolean" },
    lastSent: { control: "text" },
    queued: { control: "object" },
    repos: { control: "object" },
    threads: { control: "object" },
    commands: { table: { disable: true } },
    argumentOptions: { table: { disable: true } },
    foot: { table: { disable: true } },
  },
  parameters: {
    ...mocked({
      store: hubStore(),
      bridge: {
        ask: {
          mcpServers: () => ({ type: "mcpServers", servers: [], catalog: [] }),
        },
      },
    }),
  },
  // The composer sits at the foot of a chat; its lists and menus open upward.
  decorators: [
    (Story) => (
      <div style={{ paddingTop: 320 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Composer>;

export default meta;
type Story = StoryObj<typeof meta>;

const box = (canvasElement: HTMLElement) => within(canvasElement).getByRole("textbox");

/** Empty, as a chat opens: Send waits for words. */
export const Empty: Story = {};

/** A chat that takes files: the paperclip beside the box. */
export const WithAttach: Story = { args: { chatKey: "story-composer-attach", attach: true } };

/** Files picked, pasted or dropped wait over the box: a picture as its thumbnail, read through the engine, any other file as its mark. */
export const WithPictures: Story = {
  args: { chatKey: "story-composer-pictures", attach: true },
  parameters: mocked({
    store: pictureStore,
    bridge: {
      ask: { readChatImage: readSamplePicture },
      methods: { pickFiles: async () => [samplePicture("login-expired.png", 12).path, "/Users/sample/code/acme-web/app/login/page.tsx", samplePicture("banner.png", 200).path] },
    },
  }),
  play: async ({ canvasElement }) => {
    await userEvent.click(canvasElement.querySelector('[data-action="attach"]')!);
    await waitFor(() => expect(canvasElement.querySelectorAll('[data-thumb="ready"]')).toHaveLength(2));
  },
};

/** An installed plugin's button before the mic, and its slash commands listed after the chat's own under its name. */
export const WithPluginPoints: Story = {
  args: { chatKey: "story-composer-plugin", commands: COMMANDS, pluginTarget: "thread:story-thread" },
  decorators: [withPointsPlugin],
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("button", { name: l10n.plugins.points.button("Insert standup", "Standup") })).toBeInTheDocument();
    await userEvent.type(box(canvasElement), "/stand");
    const list = within(canvasElement).getByRole("listbox");
    await expect(within(list).getByText("/standup")).toBeInTheDocument();
    await expect(within(list).getByText("/standup-for")).toBeInTheDocument();
    await expect(within(list).getAllByText("Standup").length).toBeGreaterThan(0);
  },
};

/** The + menu in place of the paperclip, where the engine serves it. */
export const WithPlusMenu: Story = { args: { chatKey: "story-composer-plus", attach: true, plus: { agents: true } } };

/** The + menu open. */
export const PlusMenuOpen: Story = {
  args: WithPlusMenu.args,
  play: async ({ canvasElement }) => {
    await userEvent.click(canvasElement.querySelector('[data-action="plus"]')!);
    await within(document.body).findByText(l10n.plus.chooseFiles);
  },
};

/** Diagram mode switched on from the + menu: its chip sits over the box, and the message is sent with diagram set. */
export const DiagramMode: Story = {
  args: { ...WithPlusMenu.args, chatKey: "story-composer-diagram" },
  play: async ({ canvasElement, args }) => {
    await userEvent.click(canvasElement.querySelector('[data-action="plus"]')!);
    await userEvent.click(await within(document.body).findByText(l10n.plus.diagramMode));
    await expect(canvasElement.querySelector('[data-chip="diagram"]')).toBeInTheDocument();
    await userEvent.type(canvasElement.querySelector('[data-action="compose"]')!, "The checkout flow{Enter}");
    await waitFor(() => expect(args.onSend).toHaveBeenCalledWith("The checkout flow", [], { research: false, diagram: true }));
  },
};

/** What was typed and not sent, kept for the chat: two lines open the box. */
export const Draft: Story = {
  args: { chatKey: "story-composer-draft" },
  beforeEach: () => keepDraft("story-composer-draft", DRAFT),
};

/** Text longer than the row wraps and opens the box too. */
export const LongDraft: Story = {
  args: { chatKey: "story-composer-long" },
  beforeEach: () =>
    keepDraft(
      "story-composer-long",
      "Move every service's rate limiting onto the shared limiter package, key it on the account for signed-in requests and on the IP for visitors, keep the old headers for a release so clients can switch, and document the new limits in the API reference with an example of the 429 body. ".repeat(3),
    ),
};

/** The agent is on a turn and the box is empty: Stop in place of Send. */
export const Working: Story = { args: { chatKey: "story-composer-working", working: true } };

/** On a turn with words typed: Send queues them. */
export const WorkingWithText: Story = {
  args: { chatKey: "story-composer-queue", working: true },
  beforeEach: () => keepDraft("story-composer-queue", "Then run the tests in acme-web too"),
};

const QUEUE_ACTIONS = { onEdit: fn(), onMove: fn(), onSendNow: fn(), onSendAllNow: fn(), canSendNow: true };

/** On a chat that takes a message mid-reply, with Enter set to queue: Send's tooltip names the chord that sends it now. */
export const WorkingCanSteer: Story = {
  args: { chatKey: "story-composer-can-steer", working: true, queueActions: QUEUE_ACTIONS },
  beforeEach: () => keepDraft("story-composer-can-steer", "Then run the tests in acme-web too"),
};

/** The same with Enter set to steer: Send goes into the reply, and the tooltip and the queue's hint name the chord that queues. */
export const WorkingSteers: Story = {
  args: {
    chatKey: "story-composer-steers",
    working: true,
    queueActions: { ...QUEUE_ACTIONS, steers: true },
    queued: [{ text: "After that, update the changelog", files: [] }],
  },
  beforeEach: () => keepDraft("story-composer-steers", "Use the account id, not the IP"),
};

/** Enter steers a harness that interrupts its current step for it: Send's tooltip and Send now's say it interrupts. */
export const WorkingInterrupts: Story = {
  args: {
    chatKey: "story-composer-interrupts",
    working: true,
    queueActions: { ...QUEUE_ACTIONS, sendNowMode: "interrupt", steers: true },
    queued: [{ text: "After that, update the changelog", files: [] }],
  },
  beforeEach: () => keepDraft("story-composer-interrupts", "Stop, use the account id instead"),
};

/** A harness that cannot take a message mid-reply: Send queues, its tooltip and the queue's Send now say why. */
export const WorkingCannotSteer: Story = {
  args: {
    chatKey: "story-composer-cannot-steer",
    working: true,
    queueActions: {
      ...QUEUE_ACTIONS,
      canSendNow: false,
      sendNowMode: "none",
      sendNowBlocked: "Grok can not take a message mid-reply yet, so it waits for the reply to end.",
      steers: true,
    },
    queued: [{ text: "After that, update the changelog", files: [] }],
  },
  beforeEach: () => keepDraft("story-composer-cannot-steer", "Use the account id, not the IP"),
};

/** Messages queued for the turn to end, above the box. */
export const Queued: Story = {
  args: {
    chatKey: "story-composer-queued",
    working: true,
    queued: [
      { text: "Run the limiter tests in acme-web too", files: [] },
      { text: "Here is what the dashboard shows now", files: ["/Users/sample/Desktop/limits-dashboard.png"] },
    ],
  },
};

/** A leading `/` lists the chat's commands. */
export const SlashCommands: Story = {
  args: { chatKey: "story-composer-slash", commands: COMMANDS, argumentOptions },
  play: async ({ canvasElement }) => {
    await userEvent.type(box(canvasElement), "/");
    await expect(canvasElement.querySelector("[data-slash-commands]")).toBeInTheDocument();
  },
};

/** Past a command's name, the values its argument takes. */
export const SlashArgument: Story = {
  args: { chatKey: "story-composer-argument", commands: COMMANDS, argumentOptions },
  play: async ({ canvasElement }) => userEvent.type(box(canvasElement), "/model "),
};

/** An `@` lists the workspace's repos the thread is not on yet. */
export const RepoMention: Story = {
  args: { chatKey: "story-composer-mention", repos: SAMPLE_FOLDERS },
  play: async ({ canvasElement }) => userEvent.type(box(canvasElement), "Compare with @acme"),
};

/** A repo picked from the keys is asked about first: Enter on the question adds it, and the caret is back in the box. */
export const RepoPicked: Story = {
  args: { chatKey: "story-composer-repo-picked", repos: SAMPLE_FOLDERS },
  play: async ({ canvasElement, args }) => {
    await userEvent.type(box(canvasElement), "Compare with @acme-w");
    await userEvent.keyboard("{Enter}");
    const asked = await within(document.body).findByRole("dialog", { name: l10n.composerAddRepoTitle("acme-web") });
    await expect(box(canvasElement)).toHaveValue("Compare with ");
    await expect(args.onAddRepo).not.toHaveBeenCalled();
    await expect(within(asked).getByRole("button", { name: l10n.composerAddRepo })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(args.onAddRepo).toHaveBeenCalledWith(SAMPLE_FOLDERS[1]));
    await waitFor(() => expect(within(document.body).queryByRole("dialog")).toBeNull());
    await expect(box(canvasElement)).toHaveFocus();
    await expect(args.onSend).not.toHaveBeenCalled();
  },
};

/** The question answered no: the repo stays off the thread. */
export const RepoDeclined: Story = {
  args: { chatKey: "story-composer-repo-declined", repos: SAMPLE_FOLDERS },
  play: async ({ canvasElement, args }) => {
    await userEvent.type(box(canvasElement), "@acme-m");
    await userEvent.keyboard("{Enter}");
    const asked = await within(document.body).findByRole("dialog");
    await userEvent.click(within(asked).getByRole("button", { name: l10n.cancel }));
    await waitFor(() => expect(within(document.body).queryByRole("dialog")).toBeNull());
    await expect(args.onAddRepo).not.toHaveBeenCalled();
    await expect(box(canvasElement)).toHaveFocus();
  },
};

/** An `@` lists the space's other threads before the repos, those on this thread's repos first. */
export const ThreadMention: Story = {
  args: { chatKey: "story-composer-thread-mention", repos: SAMPLE_FOLDERS, threads: THREADS },
  play: async ({ canvasElement }) => {
    await userEvent.type(box(canvasElement), "Do it the way @");
    await expect(canvasElement.querySelectorAll("[data-mention-thread]")).toHaveLength(THREADS.length);
    await expect(canvasElement.querySelector("[data-mentions] [role=option]")).toHaveAttribute("data-mention-thread", "t-1");
  },
};

/** A thread picked from the keys: its chip sits over the box, the `@word` leaves the text, and the message carries the reference. */
export const ThreadPicked: Story = {
  args: { chatKey: "story-composer-thread-picked", repos: SAMPLE_FOLDERS, threads: THREADS },
  play: async ({ canvasElement, args }) => {
    await userEvent.type(box(canvasElement), "Key it the way @rate");
    await expect(canvasElement.querySelector('[data-mention-thread="t-1"]')).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Enter}");
    await expect(canvasElement.querySelector('[data-thread-ref="t-1"]')).toBeInTheDocument();
    await expect(box(canvasElement)).toHaveValue("Key it the way ");
    await expect(args.onSend).not.toHaveBeenCalled();
    await userEvent.type(box(canvasElement), "that thread did{Enter}");
    await waitFor(() => expect(args.onSend).toHaveBeenCalledWith("Key it the way that thread did", [], { threadRefs: [{ threadId: "t-1", title: "Rate limit the public API" }] }));
    await waitFor(() => expect(canvasElement.querySelector("[data-thread-ref]")).toBeNull());
  },
};

/** A picked thread taken off again before sending: the message goes without it. */
export const ThreadRemoved: Story = {
  args: { chatKey: "story-composer-thread-removed", threads: THREADS, onAddRepo: undefined },
  play: async ({ canvasElement, args }) => {
    await userEvent.type(box(canvasElement), "@share");
    await userEvent.keyboard("{Enter}");
    await userEvent.click(canvasElement.querySelector('[data-action="remove-thread-ref"]')!);
    await expect(canvasElement.querySelector("[data-thread-ref]")).toBeNull();
    await userEvent.type(box(canvasElement), "Never mind{Enter}");
    await waitFor(() => expect(args.onSend).toHaveBeenCalledWith("Never mind", [], undefined));
  },
};

/** A bare `@` lists the first eight; typing searches every thread, past them too, and by branch as well as title. Each row names its state, repos and branch. */
export const ThreadSearch: Story = {
  args: { chatKey: "story-composer-thread-search", threads: MANY, onAddRepo: undefined },
  play: async ({ canvasElement }) => {
    await userEvent.type(box(canvasElement), "@");
    await expect(canvasElement.querySelectorAll("[data-mention-thread]")).toHaveLength(8);
    await userEvent.type(box(canvasElement), "release");
    await expect(canvasElement.querySelector('[data-mention-thread="t-31"]')).toBeInTheDocument();
    await userEvent.clear(box(canvasElement));
    await userEvent.type(box(canvasElement), "@billing");
    await expect(canvasElement.querySelectorAll("[data-mention-thread]")).toHaveLength(3);
  },
};

/** A message refers to eight threads at most: with eight picked, the list says so and offers no more. */
export const ThreadLimit: Story = {
  args: { chatKey: "story-composer-thread-limit", threads: MANY, onAddRepo: undefined },
  play: async ({ canvasElement }) => {
    for (let i = 0; i < 8; i++) {
      await userEvent.type(box(canvasElement), "@");
      await userEvent.keyboard("{Enter}");
    }
    await expect(canvasElement.querySelectorAll("[data-thread-ref]")).toHaveLength(8);
    await userEvent.type(box(canvasElement), "@");
    await expect(canvasElement.querySelector("[data-mention-note]")).toHaveTextContent(l10n.threadRefs.full(8));
    await expect(canvasElement.querySelector("[data-mention-thread]")).toBeNull();
  },
};

/** Every kind of chip in one row: the modes, threads with short and long titles, and files, each the same height, padding and gap. */
export const ChipRow: Story = {
  args: { chatKey: "story-composer-chip-row", attach: true, plus: { agents: false }, threads: MANY, onAddRepo: undefined },
  play: async ({ canvasElement }) => {
    for (const query of ["rate", "long", "docs"]) {
      await userEvent.type(box(canvasElement), `@${query}`);
      await waitFor(() => expect(canvasElement.querySelector('[data-mention-thread][aria-selected="true"]')).toBeInTheDocument());
      await userEvent.keyboard("{Enter}");
    }
    await expect(canvasElement.querySelectorAll("[data-thread-ref]")).toHaveLength(3);
    await userEvent.click(canvasElement.querySelector('[data-action="plus"]')!);
    await userEvent.click(await within(document.body).findByText(l10n.plus.diagramMode));
    await expect(canvasElement.querySelector('[data-chip="diagram"]')).toBeInTheDocument();
  },
};

/** An `@` that matches no repo. */
export const RepoMentionNoMatch: Story = {
  args: { chatKey: "story-composer-mention-none", repos: SAMPLE_FOLDERS },
  play: async ({ canvasElement }) => userEvent.type(box(canvasElement), "@billing"),
};

/** Sent, and the chat has not taken it yet: Send holds. */
export const Sending: Story = {
  args: { chatKey: "story-composer-sending", onSend: fn(() => new Promise<boolean>(() => {})) },
  beforeEach: () => keepDraft("story-composer-sending", "Run the limiter tests"),
  play: async ({ canvasElement, args }) => {
    await userEvent.click(canvasElement.querySelector('[data-action="send"]')!);
    await expect(args.onSend).toHaveBeenCalled();
  },
};

const QUOTES = [
  { source: { kind: "reply" as const }, text: "We could key the limiter on the IP for everyone.", comment: "" },
  { source: { kind: "file" as const, path: "src/limiter/keys.ts", repo: "acme-api", from: 8, to: 9 }, text: "export const keyOf = (request: Request) => request.ip;\nexport const WINDOW_MS = 60_000;", comment: "" },
];

/**
 * Passages cited from a reply and a file wait over the box, each with a
 * comment of its own. They are sent in the message's text, after its words,
 * and go from the box once it is taken.
 */
export const WithQuotes: Story = {
  args: { chatKey: "story-composer-quotes", quotes: true },
  beforeEach: () => {
    keepDraft("story-composer-quotes", "");
    keepQuotes("story-composer-quotes", QUOTES);
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    // Quotes alone can be sent.
    await expect(canvasElement.querySelector('[data-action="send"]')).toBeEnabled();
    await userEvent.type(canvas.getByLabelText(l10n.cite.commentOn(l10n.cite.reply)), "Signed-in requests share an office IP.{Enter}");
    // Enter in a comment goes on to the message.
    await expect(canvasElement.querySelector('[data-action="compose"]')).toHaveFocus();
    await userEvent.keyboard("Key it on the account instead.{Enter}");
    await waitFor(() =>
      expect(args.onSend).toHaveBeenCalledWith(
        [
          "Key it on the account instead.",
          "",
          "> Quote from your reply:",
          "> We could key the limiter on the IP for everyone.",
          "",
          "Signed-in requests share an office IP.",
          "",
          "> Quote from `src/limiter/keys.ts:8-9` in acme-api:",
          "> export const keyOf = (request: Request) => request.ip;",
          "> export const WINDOW_MS = 60_000;",
        ].join("\n"),
        [],
        undefined,
      ),
    );
    await waitFor(() => expect(canvasElement.querySelector("[data-quote]")).toBeNull());
  },
};

/** The quotes as they wait, before anything is typed. */
export const QuotesWaiting: Story = {
  args: { chatKey: "story-composer-quotes-waiting", quotes: true, attach: true },
  beforeEach: () => keepQuotes("story-composer-quotes-waiting", QUOTES),
};

/** Refused: the words stay in the box to be changed and sent again. */
export const Refused: Story = {
  args: { chatKey: "story-composer-refused", onSend: fn(async () => false) },
  beforeEach: () => keepDraft("story-composer-refused", "Deploy to production"),
  play: async ({ canvasElement }) => {
    await userEvent.click(canvasElement.querySelector('[data-action="send"]')!);
    await expect(box(canvasElement)).toHaveValue("Deploy to production");
  },
};
