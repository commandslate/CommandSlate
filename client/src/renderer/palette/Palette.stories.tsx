import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";

import { mocked } from "../../../.storybook/mocks/index.ts";
import { BOARD, READY, SAMPLE_DIR } from "../../../.storybook/mocks/sampleBoard.ts";
import { sidebarStore } from "../../../.storybook/samples/sidebar.tsx";
import type { HostRepoSource } from "../../engine/wire.ts";
import { l10n } from "../l10n.ts";
import { Palette } from "./Palette.tsx";

/** The palette's box, found by what it shows before anything is typed. */
const box = (canvasElement: HTMLElement) => within(canvasElement).getByPlaceholderText(l10n.palettePlaceholder);

const typing = (query: string) => async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await userEvent.type(box(canvasElement), query);
};

const REPOS: HostRepoSource[] = [
  {
    host: "github",
    cli: "gh",
    preferSsh: false,
    repos: [
      { fullName: "acme/acme-mobile", description: "The iOS and Android app", private: true, httpsUrl: "https://github.com/acme/acme-mobile.git", sshUrl: "git@github.com:acme/acme-mobile.git" },
      { fullName: "acme/design-tokens", description: "Colours, type and spacing, as JSON", private: false, httpsUrl: "https://github.com/acme/design-tokens.git", sshUrl: "git@github.com:acme/design-tokens.git" },
    ],
  },
  {
    host: "gitlab",
    cli: "glab",
    preferSsh: true,
    repos: [
      {
        fullName: "acme/platform/terraform-modules",
        description: "Every Terraform module the platform team keeps",
        private: true,
        httpsUrl: "https://gitlab.com/acme/platform/terraform-modules.git",
        sshUrl: "git@gitlab.com:acme/platform/terraform-modules.git",
      },
    ],
  },
];

const meta = {
  title: "Palette/Palette",
  component: Palette,
  // The palette reads the board once, as it opens.
  parameters: { layout: "fullscreen", ...mocked({ store: BOARD }) },
  args: { onClose: fn() },
  decorators: [
    (Story) => (
      <div style={{ height: 600 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Palette>;

export default meta;
type Story = StoryObj<typeof meta>;

/** An empty box: the thread that needs the operator first, then the board kind by kind. */
export const Default: Story = {};

/** What was typed ranks the rows: a label that starts with it, then a word in it, then its letters in order. */
export const Typed: Story = { play: typing("rate") };

/** A command by name, with its shortcut. */
export const Command: Story = { play: typing("terminal") };

/** Nothing matches. */
export const NoMatches: Story = { play: typing("zebra crossing") };

/** Tab on the selected row lists its actions in place of the rows; Backspace or Tab goes back. */
export const RowActions: Story = {
  play: async (context) => {
    await typing("rate")(context);
    await userEvent.keyboard("{Tab}");
  },
};

/** New thread asks what on: the space's projects, a new one, or none yet. Backspace goes back to the search. */
export const NewThread: Story = {
  play: async (context) => {
    await typing(l10n.newThread)(context);
    await userEvent.keyboard("{Enter}");
  },
};

/** New project asks where it comes from: a repo on GitHub or GitLab, any git link, or a folder's name. */
export const NewProject: Story = {
  play: async (context) => {
    await typing(l10n.newProject)(context);
    await userEvent.keyboard("{Enter}");
  },
};

/** Opened on New project, as the hub's New project button does: the search is one Backspace up. */
export const OpenedOnNewProject: Story = { parameters: mocked({ store: { ...BOARD, palettePage: "newProject" } }) };

/** An engine that moves folders in (mvf1) adds a fourth source: a project folder from anywhere on this computer. */
const MOVES_IN = { ...BOARD, status: { ...READY, capabilities: [...(READY.capabilities ?? []), "mvf1"] } };

/** New project with A folder on this computer, which moves a project from anywhere into the space. */
export const FromAnyFolder: Story = { parameters: mocked({ store: { ...MOVES_IN, palettePage: "newProject" } }) };

/** The folder picked, the palette says what is under way while the engine moves it in. */
export const MovingIn: Story = {
  parameters: mocked({
    store: { ...MOVES_IN, palettePage: "newProject" },
    bridge: { methods: { pickFolders: async () => ["/Users/sample/Antigravity/invoice-tracker"] }, ask: { moveFolderIn: () => undefined } },
  }),
  play: async () => {
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{Enter}");
  },
};

/** A new space's sources, after its name: A folder on this computer moves a project into the new space's folder. */
export const NewSpaceFromAnyFolder: Story = {
  parameters: mocked({ store: MOVES_IN }),
  play: async (context) => {
    await typing(l10n.newWorkspace)(context);
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("Northwind");
    await userEvent.keyboard("{Enter}");
  },
};

/** The repos the signed-in gh and glab can see, filtered by what is typed; Enter clones one. */
export const YourRepos: Story = {
  parameters: mocked({ bridge: { ask: { hostRepos: () => ({ type: "hostRepos", sources: REPOS }) } } }),
  play: async (context) => {
    await NewProject.play!(context);
    await userEvent.keyboard("{Enter}");
  },
};

/** No signed-in CLI: how to sign one in. */
export const NoRepos: Story = {
  parameters: mocked({ bridge: { ask: { hostRepos: () => ({ type: "hostRepos", sources: [] }) } } }),
  play: YourRepos.play,
};

/** A link typed or pasted is the one row: Enter clones it into the space. */
export const GitLink: Story = {
  play: async (context) => {
    await NewProject.play!(context);
    await userEvent.keyboard("{ArrowDown}{Enter}https://gitlab.com/acme/acme-mobile.git");
  },
};

/** Cloning: the engine has not answered `cloneRepo`, and the palette waits. */
export const Cloning: Story = {
  parameters: mocked({ bridge: { ask: { cloneRepo: () => undefined } } }),
  play: async (context) => {
    await GitLink.play!(context);
    await userEvent.keyboard("{Enter}");
  },
};

/** A name typed is the one row: Enter makes the folder, `git init`s it and lists it. */
export const NameFolder: Story = {
  play: async (context) => {
    await NewProject.play!(context);
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}invoice-tracker");
  },
};

/** The engine refused the name, in its own words; the name is still in the box. */
export const Refused: Story = {
  parameters: mocked({ bridge: { ask: { createFolder: () => ({ ok: false, reason: "A folder called acme-api is already in the workspace root." }) } } }),
  play: async (context) => {
    await NewProject.play!(context);
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}acme-api{Enter}");
  },
};

/** The arrow keys move the selection. */
export const Arrows: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(box(canvasElement));
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
  },
};

/** No workspace, no threads: the views and commands are still there. */
export const EmptyBoard: Story = {
  parameters: mocked({ store: { workspaces: [], workspaceDir: null, threads: [], sessions: [], threadId: null, chat: null, checkouts: [] } }),
};

/** A thread at work: its live chat session marks it Working. */
export const WithWorkingThread: Story = {
  parameters: mocked({
    store: {
      sessions: [
        { sessionId: "s-chat", key: { boardDir: SAMPLE_DIR, paneId: "chat:t-css:1" }, pid: 41000, running: true, bufferedBytes: 0, startedAt: "2026-11-27T09:00:00Z", label: "claude", attached: true, kind: "pipe" },
      ],
    },
  }),
};

/** Three spaces in the sidebar: every space's threads and bots are found, each wearing its space; the space on screen's come first. */
export const AcrossSpaces: Story = { parameters: mocked({ store: { ...BOARD, ...sidebarStore() } }) };

/** A space's name finds its threads and bots, after the rows whose own name matches. */
export const AcrossSpacesBySpaceName: Story = { parameters: mocked({ store: { ...BOARD, ...sidebarStore() } }), play: typing("side projects") };

/** A space whose name starts with what was typed comes first, above its threads and everything else. */
export const SpaceFirst: Story = { parameters: mocked({ store: { ...BOARD, ...sidebarStore() } }), play: typing("side") };

/** Enter on a space puts its chip in the box; the search then lists only that space's rows, and Backspace takes the chip out. */
export const NarrowedToASpace: Story = {
  parameters: mocked({ store: { ...BOARD, ...sidebarStore() } }),
  play: async (context) => {
    await typing("side{Enter}")(context);
    await expect(context.canvasElement.querySelector("[data-palette-scope]")).not.toBeNull();
  },
};

/** Messages that hold what is typed, after every other row; the engine is still reading older threads. */
export const Messages: Story = {
  parameters: mocked({
    store: { status: { ...READY, capabilities: [...(READY.capabilities ?? []), "msrch1"] } },
    bridge: {
      ask: {
        searchMessages: ({ query }) => ({
          type: "messagesFound",
          query,
          left: 12,
          hits: BOARD.threads!.slice(0, 2).map((thread, i) => ({
            workspaceDir: SAMPLE_DIR,
            threadId: thread.id,
            messageId: `m-${i}`,
            mine: i === 0,
            at: 0,
            text: "…move the bucket to Redis so every replica counts the same requests",
            start: 10,
            end: 16,
            find: query,
          })),
        }),
      },
    },
  }),
  play: typing("bucket"),
};
