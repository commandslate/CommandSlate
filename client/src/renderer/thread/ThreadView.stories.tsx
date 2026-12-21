import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor } from "storybook/test";

import { CLAUDE, CODEX, engine, view, WORK } from "../../../.storybook/fixtures/accounts.ts";
import { mocked } from "../../../.storybook/mocks/index.ts";
import { ASKED_ATTEMPTS, ATTEMPT_CLAUDE, ATTEMPT_CODEX, ATTEMPT_GROUP, ATTEMPT_ROOT, ATTEMPT_ROWS, ATTEMPT_ROWS_WORKING, ATTEMPTS, compareAsks } from "../../../.storybook/samples/attempts.tsx";
import { listed, PROVIDERS } from "../../../.storybook/samples/sidebar.tsx";
import { API, BOARD, CHAT, CHECKOUTS, MESSAGES, READY, sampleThreadWork } from "../../../.storybook/mocks/sampleBoard.ts";
import type { EnvironmentStatus } from "../../shared/bridge.ts";
import { l10n } from "../l10n.ts";
import { ThreadView } from "./ThreadView.tsx";

/**
 * The centre panel on a thread: its title bar, the chat and the composer,
 * and the repo strip and model picker under it. The engine's slower reads
 * (the turns that changed files, the model list) stay unanswered, so those
 * parts show as they do before the engine has said.
 */
const meta = {
  title: "Thread/ThreadView",
  component: ThreadView,
  parameters: { layout: "fullscreen", ...mocked({ store: BOARD, bridge: { ask: { threadWork: sampleThreadWork } } }) },
  decorators: [
    (Story) => (
      <div style={{ display: "flex", height: 640 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ThreadView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A finished exchange: the request, the agent's steps and its answer. */
export const Conversation: Story = {};

/** The agent mid-turn: the composer offers to stop it. */
export const Working: Story = {
  parameters: mocked({
    store: {
      chat: {
        ...CHAT,
        working: true,
        turnOutputTokens: 1840,
        messages: [...MESSAGES.slice(0, 3), { id: "m5", seq: 5, kind: "tool", text: "cargo test --test rate_limit", tool: "Bash", at: Date.UTC(2026, 10, 20, 11, 57) }],
      },
    },
  }),
};

/** Watching after its turn, a run whose end never came: the Stop over the composer ends it, and the header says nothing of it. */
export const WatchingStopped: Story = {
  parameters: mocked({
    store: {
      chat: {
        ...CHAT,
        watching: { count: 1, label: "Play-check the game in headless Chrome", since: Date.now() - 12 * 60_000 },
        backgroundWork: [{ id: "t1", kind: "command", label: "Play-check the game in headless Chrome", status: "running", startedAt: Date.now() - 12 * 60_000, canStop: true }],
      },
    },
    bridge: {
      ask: {
        threadWork: sampleThreadWork,
        stopBackgroundWork: (body) => {
          (window as { stoppedWork?: unknown }).stoppedWork = body.workId;
          return { type: "ok" as const };
        },
      },
    },
  }),
  play: async ({ canvasElement }) => {
    const stop = await waitFor(() => canvasElement.querySelector<HTMLButtonElement>('[data-part="background-work-strip"] [data-action="background-work-stop"]') ?? Promise.reject(new Error("no stop")));
    await expect(canvasElement.querySelector('[data-part="thread-watching"]')).toBeNull();
    await userEvent.click(stop);
    await waitFor(() => expect((window as { stoppedWork?: unknown }).stoppedWork).toBe("t1"));
    await expect(canvasElement.textContent).not.toContain(l10n.watching.stopFailed);
  },
};

/** One task on three models: Overview is the task itself, then a tab per attempt; a click moves to that one's chat and back. */
export const Attempts: Story = {
  parameters: mocked({
    store: {
      threads: ATTEMPTS,
      ...listed(ATTEMPT_ROWS_WORKING),
      providers: PROVIDERS,
      threadId: ATTEMPT_CLAUDE.id,
      comparing: ATTEMPT_GROUP,
      chat: { ...CHAT, threadId: ATTEMPT_CLAUDE.id },
    },
    bridge: { ask: { ...compareAsks, threadWork: sampleThreadWork } },
  }),
  play: async ({ canvasElement }) => {
    const find = (selector: string) => canvasElement.querySelector<HTMLElement>(selector);
    const overview = '[data-action="attempts-overview"]';
    await waitFor(() => expect(find("[data-compare-task]")).not.toBeNull());
    await expect(canvasElement.querySelectorAll("[data-attempt-tab]")).toHaveLength(3);
    await expect(find('[data-attempt-tab][aria-current="true"]')).toBeNull();
    await userEvent.click(find(`[data-attempt-tab="${ATTEMPT_CODEX.id}"]`)!);
    await waitFor(() => expect(find("[data-compare-task]")).toBeNull());
    await expect(find('[data-attempt-tab][aria-current="true"]')!.dataset.attemptTab).toBe(ATTEMPT_CODEX.id);
    await userEvent.click(find(overview)!);
    await waitFor(() => expect(find("[data-compare-task]")).not.toBeNull());
    await expect(find(overview)!.getAttribute("aria-current")).toBe("true");
  },
};

/** Attempts asked for in this chat: it stays the first tab, its chat still open to say which to keep. */
export const AttemptsAsked: Story = {
  parameters: mocked({
    store: {
      threads: ASKED_ATTEMPTS,
      ...listed(ATTEMPT_ROWS),
      providers: PROVIDERS,
      threadId: ATTEMPT_ROOT.id,
      chat: { ...CHAT, threadId: ATTEMPT_ROOT.id },
    },
    bridge: { ask: { ...compareAsks, threadWork: sampleThreadWork } },
  }),
  play: async ({ canvasElement }) => {
    const find = (selector: string) => canvasElement.querySelector<HTMLElement>(selector);
    const root = '[data-action="attempts-root"]';
    await waitFor(() => expect(find(root)?.getAttribute("aria-current")).toBe("true"));
    await userEvent.click(find('[data-action="attempts-overview"]')!);
    await waitFor(() => expect(find("[data-compare-task]")).not.toBeNull());
    await expect(find(root)!.getAttribute("aria-current")).toBe("false");
    await userEvent.click(find(root)!);
    await waitFor(() => expect(find("[data-compare-task]")).toBeNull());
    await expect(canvasElement.querySelectorAll("[data-attempt-tab]")).toHaveLength(3);
  },
};

/** A new thread with nothing said yet. */
export const EmptyChat: Story = { parameters: mocked({ store: { chat: { ...CHAT, messages: [] } } }) };

/** New thread from the thread list: made empty, it greets for the time of day and asks what to make in its project until its first message names it. */
export const NewEmptyThread: Story = {
  parameters: mocked({
    store: { threads: [{ id: "t-rate", title: l10n.emptyThread.title, provider: "claude", provisionalTitle: true }], checkouts: [], chat: { ...CHAT, messages: [] } },
  }),
};

/** The repo's base has moved on: the strip under the composer says how far behind. */
export const BehindBase: Story = { parameters: mocked({ store: { checkouts: [{ ...CHECKOUTS[0]!, behindBase: 6 }] } }) };

/** A send the engine refused, under the composer until the next one. */
export const SendRefused: Story = { parameters: mocked({ store: { sendError: l10n.openInFailed("Visual Studio Code") } }) };

/** An engine that cannot run chats (no run1): the chat is read-only and asleep. */
export const Asleep: Story = { parameters: mocked({ store: { status: { ...READY, capabilities: ["thr2"] }, chat: { ...CHAT, live: false } } }) };

/** The engine has no chat to show, and says why. */
export const Unavailable: Story = { parameters: mocked({ store: { chat: { ...CHAT, messages: [], unavailable: "This thread's history could not be read." } } }) };

/** The thread is in a window of its own: the centre offers to bring it forward or put it back. */
export const PoppedOut: Story = { parameters: mocked({ store: { popped: ["t-rate"] } }) };

/** A long title truncates in the bar. */
export const LongTitle: Story = {
  parameters: mocked({
    store: {
      threads: [{ id: "t-rate", title: "Move every public endpoint behind the new gateway, keep the old routes answering for a release, and write the notes", provider: "claude", folders: [API] }],
    },
  }),
};

/** No thread picked. */
export const NoThread: Story = { parameters: mocked({ store: { threadId: null, chat: null, checkouts: [] } }) };

/** A ready engine with no workspace at all. */
export const NoWorkspaces: Story = { parameters: mocked({ store: { workspaces: [], workspaceDir: null, threads: [], threadId: null, chat: null, checkouts: [] } }) };

/** A thread running on a paired computer. */
const MACBOOK_AIR: EnvironmentStatus = {
  id: "env-air",
  name: "MacBook Air",
  deviceId: "dev-air",
  pinnedCert: "ab".repeat(32),
  routes: [{ kind: "lan", host: "192.168.1.24", port: 47221 }],
  state: "ready",
  engineVersion: "0.4.12",
  lastConnectedAt: Date.now() - 2 * 60 * 60 * 1000,
};
const onAir = (env: EnvironmentStatus) =>
  mocked({ store: { environments: [env], remoteThreadHosts: { "t-rate": { environmentId: env.id, workspaceDir: "/Users/sample/Library/Application Support/commandslate/workspaces/acme-1", hostName: env.name } } } });

/** Runs on another computer: its name and connection sit on their own line under the composer's bar. */
export const OnAnotherComputer: Story = { parameters: onAir(MACBOOK_AIR) };

/**
 * The whole bar on a thread on another computer: repos, shipping, the
 * account and the model in the bar, and the computer on its line under it.
 */
export const OnAnotherComputerFullBar: Story = {
  parameters: (() => {
    const air = onAir({ ...MACBOOK_AIR, capabilities: [...(READY.capabilities ?? []), "ship1", "hacct1"] });
    // The account chip reads this computer's accounts view, so this one serves it too.
    const accounts = engine(view([{ ...CLAUDE, threadSlotId: WORK.id }, CODEX]));
    return mocked({
      store: {
        ...air.store,
        status: { ...READY, capabilities: [...(READY.capabilities ?? []), "hacct1"] },
        providers: PROVIDERS,
        tuning: { type: "tuning", provider: "claude", model: "sonnet", effort: "high", picked: true },
      },
      bridge: { ask: { threadWork: sampleThreadWork, ...accounts.bridge?.ask } },
    });
  })(),
};

/** That computer is out of reach: the chip says so, and a note over the composer offers Reconnect. */
export const OnAnotherComputerOffline: Story = { parameters: onAir({ ...MACBOOK_AIR, state: "offline" }) };

/** The computer's chip opened, over the composer. */
export const OnAnotherComputerChipOpen: Story = {
  parameters: onAir(MACBOOK_AIR),
  play: async () => {
    const chip = await new Promise<HTMLElement | null>((resolve) => {
      const started = Date.now();
      const look = () => {
        const found = document.querySelector<HTMLElement>('[data-action="host-chip"]');
        if (found || Date.now() - started > 5000) resolve(found);
        else setTimeout(look, 100);
      };
      look();
    });
    chip?.click();
  },
};
