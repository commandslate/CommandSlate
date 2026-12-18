import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { useEffect } from "react";
import { expect, fireEvent, userEvent, waitFor } from "storybook/test";

import { mocked, SAMPLE_MACHINE, SAMPLE_STATUS } from "../../../.storybook/mocks/index.ts";
import { ATTEMPT_ROWS, ATTEMPT_ROWS_WORKING, attemptsStore } from "../../../.storybook/samples/attempts.tsx";
import {
  ACME,
  ARCHIVED_COORDINATOR,
  ARCHIVED_SUB_THREADS,
  BOT_COORDINATOR,
  BOT_SUB_THREADS,
  CLIENT,
  GROUPS_STATUS,
  groupsEngine,
  HOME_THREADS,
  homeStore,
  listed,
  SAMPLE_GROUPS,
  MANY_ARCHIVED,
  MATE_SCOPER,
  MANY_WORKSPACES,
  PERSONAL,
  SUB_THREADS,
  sidebarStore,
  THREAD_ARCHIVED,
  THREAD_CONFLICTS,
  THREAD_COORDINATOR,
  THREAD_IDLE,
  THREAD_ROWS,
  THREAD_WORKING,
  THREADS,
  THREADS_HOME,
  workspaceDir,
} from "../../../.storybook/samples/sidebar.tsx";
import { pluginAsks, PLUGINS_STATUS, SIDEBAR_STATUS, withPluginList } from "../../../.storybook/samples/plugins.tsx";
import { l10n } from "../l10n.ts";
import { putPlugins } from "../plugins/_lib/plugins.ts";
import { Sidebar } from "./Sidebar.tsx";

/** The window's left column: the thread list at its starting width and a window's height. */
const inColumn: Decorator = (Story) => (
  <div style={{ width: 296, height: 760, display: "flex" }}>
    <Story />
  </div>
);

/** Every story starts with Elsewhere folded and out of space focus, as a first run does, whatever another story kept. */
const elsewhereFolded: Decorator = (Story) => (
  localStorage.removeItem("cs.elsewhereOpen"), localStorage.removeItem("cs.spaceFocus"), localStorage.removeItem("cs.spaceFocusFoldOpen"), localStorage.removeItem("cs.spacesFolded"), Story()
);

/** Space focus on Acme, the space on screen, as "Only this space" leaves it. Inside elsewhereFolded, so it runs after the reset. */
const focusOnAcme: Decorator = (Story) => (localStorage.setItem("cs.spaceFocus", ACME.workspaceDir), Story());

/** Space focus's fold kept open, as its bar leaves it. */
const focusFoldKeptOpen: Decorator = (Story) => (localStorage.setItem("cs.spaceFocusFoldOpen", "1"), Story());

/** The heads the list draws, by space name. */
const listedHeads = (canvas: HTMLElement) => [...canvas.querySelectorAll("[data-list='all-spaces'] [data-space]")].map((h) => h.getAttribute("data-space"));

/** Elsewhere kept open, as its bar leaves it. Inside elsewhereFolded, so it runs after the reset. */
const elsewhereKeptOpen: Decorator = (Story) => (localStorage.setItem("cs.elsewhereOpen", "1"), Story());

/** The threads BotThreads has Scoper start: five open ones and a pinned one. */
/** Every bot's thread list starts collapsed to its first three. */
const matesCollapsed: Decorator = (Story) => (localStorage.removeItem("cs.mateThreadsExpanded"), Story());
const BY_SCOPER = ["t-retry", "t-rate-limit", "t-shared-types", "t-sign-in", "t-long", "t-docs"];

/** Every row Settings > Sidebar can turn on. */
const ALL_ROWS = { sidebarRows: ["team"] };

/**
 * The whole thread list, as the store has it. Clicks run the store's actions
 * (they show under Actions as bridge calls); drag a row of the space on screen
 * onto its head to pin it, onto the Archive, or back into the list.
 */
const meta = {
  title: "Sidebar/Sidebar",
  component: Sidebar,
  decorators: [inColumn, elsewhereFolded],
  parameters: {
    layout: "centered",
    ...mocked({
      store: () => sidebarStore({ settings: ALL_ROWS }),
      bridge: { ask: { threadTuning: () => ({ type: "tuning", provider: "claude", model: "opus", picked: true }) } },
    }),
  },
} satisfies Meta<typeof Sidebar>;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Acme, on screen: its head, its bots (folding under their bar), the
 * threads' filter (Needs you, Working, Pinned; All shows every thread), then
 * its threads (pinned, needs you, working, recent) as Settings > Appearance >
 * Thread rows lays them out. Elsewhere, folded at the foot, counts what waits
 * in the other spaces; open it for their heads and the sidebar's plugins. The
 * Archive is its own fold under it. A head opens its space; hover it for +
 * and …, or right-click it.
 */
export const Default: Story = {};

/** More spaces than the column holds, most with no threads read yet. */
export const ManySpaces: Story = {
  parameters: mocked({ store: () => sidebarStore({ settings: ALL_ROWS, workspaces: MANY_WORKSPACES }) }),
};

/** A space mirrored here from another computer carries its mark beside the name, apart from this computer's own. */
export const SharedFromAnotherComputer: Story = {
  parameters: mocked({
    store: () => sidebarStore({ settings: ALL_ROWS, workspaces: MANY_WORKSPACES.map((w, i) => (i === 1 ? { ...w, sharedId: "s-1", mirroredFrom: "Studio Mac" } : w)) }),
  }),
};

/**
 * Space focus ("Only this space" on Acme): Acme alone in the list, the six
 * other spaces in one fold just under the Archive, its bar counting what waits
 * on you in them (client-portal's sub-thread) so nothing urgent is hidden.
 */
export const SpaceFocus: Story = {
  decorators: [focusOnAcme],
  parameters: mocked({ store: () => sidebarStore({ settings: ALL_ROWS, workspaces: MANY_WORKSPACES }) }),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(listedHeads(canvasElement)).toEqual(["acme"]));
    const fold = canvasElement.querySelector("[data-space-focus-fold]")!;
    await expect(fold.querySelector('[data-action="space-focus-fold"]')?.textContent).toContain("6 other projects");
    await expect(Number(fold.querySelector("[data-space-focus-waiting]")?.getAttribute("data-space-focus-waiting"))).toBeGreaterThan(0);
    // It sits at the foot, just under the Archive.
    await expect(fold.previousElementSibling?.querySelector("[data-archive]")).not.toBeNull();
  },
};

/**
 * The fold open: the hidden spaces as compact rows, each with its waiting
 * count. A click on client-portal moves space focus to it (Acme goes into the
 * fold, which stays open), then Leave space focus brings every space back in
 * its order.
 */
export const SpaceFocusFoldOpen: Story = {
  decorators: [focusOnAcme, focusFoldKeptOpen],
  parameters: mocked({ store: () => sidebarStore({ settings: ALL_ROWS, workspaces: MANY_WORKSPACES }) }),
  play: async ({ canvasElement }) => {
    const hidden = () => [...canvasElement.querySelectorAll("[data-hidden-space]")].map((r) => r.getAttribute("data-hidden-space"));
    await waitFor(() => expect(hidden()).toEqual(["analytics", "billing", "client-portal", "design-system", "infrastructure", "personal"]));
    // Its top edge resizes the list: up grows it.
    const list = canvasElement.querySelector<HTMLElement>('[data-list="hidden-spaces"]')!;
    const before = parseFloat(list.style.maxBlockSize);
    fireEvent.keyDown(canvasElement.querySelector<HTMLElement>('[data-space-focus-fold] [role="separator"]')!, { key: "ArrowUp" });
    await waitFor(() => expect(parseFloat(list.style.maxBlockSize)).toBe(before + 16));
    await userEvent.click(canvasElement.querySelector<HTMLElement>('[data-hidden-space="client-portal"]')!);
    await waitFor(() => expect(listedHeads(canvasElement)).toEqual(["client-portal"]));
    await expect(hidden()).toContain("acme");
    await expect(localStorage.getItem("cs.spaceFocus")).toBe(CLIENT.workspaceDir);
    await userEvent.click(canvasElement.querySelector<HTMLElement>('[data-list="hidden-spaces"] ~ [data-action="leave-space-focus"]')!);
    await waitFor(() => expect(listedHeads(canvasElement)).toHaveLength(MANY_WORKSPACES.length));
    await expect(canvasElement.querySelector("[data-space-focus-fold]")).toBeNull();
    await expect(localStorage.getItem("cs.spaceFocus")).toBeNull();
  },
};

/**
 * Only this space on Acme, with the fold left open last time: the fold starts
 * closed, so the focused space has the full list.
 */
export const SpaceFocusEnterFoldsOthers: Story = {
  decorators: [focusFoldKeptOpen],
  parameters: mocked({ store: () => sidebarStore({ settings: ALL_ROWS, workspaces: MANY_WORKSPACES }) }),
  play: async ({ canvasElement }) => {
    const head = await waitFor(() => canvasElement.querySelector<HTMLElement>('[data-list="all-spaces"] [data-space="acme"]') ?? Promise.reject(new Error("no head")));
    const box = head.getBoundingClientRect();
    fireEvent.contextMenu(head, { clientX: box.left + 20, clientY: box.top + 10 });
    const only = await waitFor(() => document.querySelector<HTMLElement>('[data-action="only-this-space"]') ?? Promise.reject(new Error("no menu")));
    await userEvent.click(only);
    await waitFor(() => expect(listedHeads(canvasElement)).toEqual(["acme"]));
    await expect(canvasElement.querySelector("[data-space-focus-fold]")?.hasAttribute("data-open")).toBe(false);
    await expect(localStorage.getItem("cs.spaceFocusFoldOpen")).toBeNull();
  },
};

/** Elsewhere open: the other spaces' heads with what waits there; the Archive's bar under it. */
export const ElsewhereOpen: Story = { decorators: [elsewhereKeptOpen] };

/** A plugin its agent placed in the sidebar (`placement: "sidebar"`), last in Elsewhere; hover it for Open in deck. */
export const WithSidebarPlugin: Story = {
  decorators: [withPluginList, elsewhereKeptOpen],
  parameters: mocked({
    store: () => sidebarStore({ settings: ALL_ROWS, status: PLUGINS_STATUS }),
    bridge: { ask: pluginAsks([SIDEBAR_STATUS]) },
  }),
};

/** One thread in review, another whose agent asks two questions: it joins Needs you. */
export const InReviewAndQuestions: Story = {
  parameters: mocked({
    store: () =>
      sidebarStore({
        settings: ALL_ROWS,
        ...listed(
          THREAD_ROWS.map((row) =>
            row.id === THREAD_CONFLICTS.id
              ? { ...row, group: "inReview", inReview: true }
              : row.id === THREAD_WORKING.id
                ? { ...row, waitingOnYou: true, questions: 2, status: { kind: "questions", count: 2 } }
                : row,
          ),
        ),
      }),
  }),
};

/** Just made: the engine has not listed it yet, so it leads the recent threads. */
export const NotListedYet: Story = {
  parameters: mocked({ store: () => sidebarStore({ settings: ALL_ROWS, threads: [{ ...THREAD_IDLE, id: "t-new", title: "Fresh thread", createdAt: new Date().toISOString() }, ...THREADS] }) }),
};

/** As it starts: only the default rows, Bots on and no plugin's rows. */
export const DefaultRows: Story = { parameters: mocked({ store: () => sidebarStore() }) };

/**
 * A coordinator with its sub-threads always drawn a step in under it on a
 * guide line, and its roll-up saying "4 working". The open sub-thread takes
 * a second line: what it says of itself and its branch.
 */
export const Coordinator: Story = {
  parameters: mocked({
    store: () =>
      sidebarStore({
        settings: ALL_ROWS,
        threads: [THREAD_COORDINATOR, ...SUB_THREADS, ...THREADS],
        threadId: SUB_THREADS[1]!.id,
        view: "thread",
        // The coordinator and three of its sub-threads on a turn, as the engine lists them.
        ...listed([
          ...[THREAD_COORDINATOR, SUB_THREADS[0]!, SUB_THREADS[3]!, SUB_THREADS[4]!].map((t) => ({
            id: t.id,
            group: "working" as const,
            working: true,
            waitingOnYou: false,
            questions: 0,
            hasChanges: false,
            merged: false,
            inReview: false,
            status: { kind: "worked" as const, millis: t.workedMs ?? 0, since: Date.now() },
          })),
          ...THREAD_ROWS,
        ]),
      }),
  }),
};

/**
 * Threads Scoper started hang under its row, those on a turn first, then
 * the ones that need you; past three,
 * a line opens the list out in place. The list below keeps the
 * threads you started (and a pinned one, wherever it came from). Pick
 * Needs you or Working and its threads join the list with the rest.
 */
export const BotThreads: Story = {
  decorators: [matesCollapsed],
  parameters: mocked({
    store: () =>
      sidebarStore({
        settings: ALL_ROWS,
        threads: THREADS.map((t) => (BY_SCOPER.includes(t.id) ? { ...t, fromTeammate: { id: MATE_SCOPER.id, name: MATE_SCOPER.name } } : t)),
      }),
  }),
  play: async ({ canvasElement }) => {
    const under = canvasElement.querySelector(`[data-mate-threads="${MATE_SCOPER.id}"]`);
    const shown = [...(under?.querySelectorAll("[data-thread]") ?? [])].map((r) => r.getAttribute("data-thread"));
    await expect(shown).toEqual(["t-rate-limit", "t-retry", "t-shared-types"]);
    await expect(under?.querySelector('[data-action="mate-threads-more"]')?.textContent).toBe("2 more threads");
    // The pinned one stays in the list.
    await expect(canvasElement.querySelector('[data-space-section] [data-thread="t-docs"]')).not.toBeNull();
  },
};

/** Scoper's threads with Scoper started on all of them, as BotThreads draws them. */
const scoperStore = () =>
  sidebarStore({
    settings: ALL_ROWS,
    threads: THREADS.map((t) => (BY_SCOPER.includes(t.id) ? { ...t, fromTeammate: { id: MATE_SCOPER.id, name: MATE_SCOPER.name } } : t)),
  });

/** "2 more threads" opens Scoper's list out in place to all five; Show less folds it back to three. */
export const BotThreadsExpanded: Story = {
  decorators: [matesCollapsed],
  parameters: mocked({ store: scoperStore }),
  play: async ({ canvasElement }) => {
    const under = () => canvasElement.querySelector(`[data-mate-threads="${MATE_SCOPER.id}"]`)!;
    const shown = () => under().querySelectorAll("[data-mate-thread]").length;
    await userEvent.click(under().querySelector<HTMLElement>('[data-action="mate-threads-more"]')!);
    await waitFor(() => expect(shown()).toBe(5));
    await expect(under().querySelector('[data-action="mate-threads-more"]')).toBeNull();
    await userEvent.click(under().querySelector<HTMLElement>('[data-action="mate-threads-less"]')!);
    await waitFor(() => expect(shown()).toBe(3));
    await expect(localStorage.getItem("cs.mateThreadsExpanded")).toBe("[]");
  },
};

/**
 * Right-click Scoper: Close idle threads… counts the idle threads it
 * started and opens the close-threads question on them.
 */
export const BotCloseIdleThreads: Story = {
  decorators: [matesCollapsed],
  parameters: mocked({ store: scoperStore }),
  play: async ({ canvasElement }) => {
    const row = canvasElement.querySelector<HTMLElement>(`[data-teammate="${MATE_SCOPER.id}"]`)!;
    const box = row.getBoundingClientRect();
    fireEvent.contextMenu(row, { clientX: box.left + 40, clientY: box.top + 20 });
    const item = await waitFor(() => document.querySelector<HTMLButtonElement>('[data-panel="teammate-menu"] [data-action="close-idle-threads"]') ?? Promise.reject(new Error("no item")));
    await expect(item).toBeEnabled();
    await userEvent.click(item);
    await waitFor(() => expect(document.querySelector("[data-closing]")).not.toBeNull());
  },
};

/**
 * A coordinator Scoper started, under Scoper's row with its sub-threads
 * nested two levels deep and its roll-up saying one needs you; it ranks
 * after the thread on a turn. A sub-thread archived alone leaves it for the
 * Archive. Folding Scoper's threads still leaves the one that
 * waits; the Needs you chip lists it with its whole group.
 */
export const BotCoordinatorNested: Story = {
  parameters: mocked({
    store: () =>
      sidebarStore({
        settings: ALL_ROWS,
        threads: [BOT_COORDINATOR, ...BOT_SUB_THREADS, ...THREADS.map((t) => (BY_SCOPER.includes(t.id) ? { ...t, fromTeammate: { id: MATE_SCOPER.id, name: MATE_SCOPER.name } } : t))],
      }),
  }),
  play: async ({ canvasElement }) => {
    const under = canvasElement.querySelector(`[data-mate-threads="${MATE_SCOPER.id}"]`);
    const top = [...(under?.querySelectorAll("[data-mate-thread]") ?? [])].map((r) => r.getAttribute("data-mate-thread"));
    await expect(top).toEqual(["t-rate-limit", BOT_COORDINATOR.id, "t-retry"]);
    const group = under?.querySelector(`[data-group="${BOT_COORDINATOR.id}"]`);
    await expect(group?.querySelector('[data-group="t-bot-index"] [data-thread="t-bot-index-ranker"]')).not.toBeNull();
    await expect(under?.querySelector('[data-thread="t-bot-spike"]')).toBeNull();
    await expect(under?.querySelector(`[data-group-rollup="${BOT_COORDINATOR.id}"]`)?.textContent).toBe("1 needs you");
  },
};

/**
 * Elsewhere open: Client's coordinator shows because a sub-thread two
 * levels under it needs you, with the path to that sub-thread nested under
 * it; the waiting count counts the sub-thread, not the coordinator.
 */
export const ElsewhereNestedWaiting: Story = {
  decorators: [elsewhereKeptOpen],
  play: async ({ canvasElement }) => {
    const client = canvasElement.querySelector('[data-space-section="client-portal"]');
    await expect(client?.querySelector('[data-group="t-portal-reports"] [data-group="t-portal-reports-api"] [data-thread="t-portal-reports-csv"]')).not.toBeNull();
  },
};

/** The Archive open with an archived coordinator, its sub-threads nested under it two levels deep. */
export const ArchiveNested: Story = {
  parameters: mocked({ store: () => sidebarStore({ settings: ALL_ROWS, threads: [...THREADS, ARCHIVED_COORDINATOR, ...ARCHIVED_SUB_THREADS], showArchived: true }) }),
  play: async ({ canvasElement }) => {
    const archive = canvasElement.querySelector("[data-list='archive']");
    const rows = [...(archive?.querySelectorAll("[data-thread]") ?? [])].map((r) => r.getAttribute("data-thread"));
    await expect(rows.slice(0, 4)).toEqual([ARCHIVED_COORDINATOR.id, "t-old-invoices", "t-old-invoice-fonts", "t-old-dunning"]);
    // Each sub-thread sits in its parent's group, the fonts one two levels in.
    const coordinator = archive?.querySelector(`[data-group="${ARCHIVED_COORDINATOR.id}"]`);
    await expect(coordinator?.querySelector('[data-group="t-old-invoices"] [data-thread="t-old-invoice-fonts"]')).not.toBeNull();
    await expect(coordinator?.querySelector(':scope > [data-thread="t-old-dunning"]')).not.toBeNull();
  },
};

/** The Archive open at the foot, past one page, in a scroll of its own. */
export const ArchiveOpen: Story = {
  parameters: mocked({ store: () => sidebarStore({ settings: ALL_ROWS, threads: [...THREADS, ...MANY_ARCHIVED], showArchived: true }) }),
};

/** A workspace with no threads yet. */
export const NoThreads: Story = { parameters: mocked({ store: () => sidebarStore({ settings: ALL_ROWS, threads: [], ...listed([]), team: [] }) }) };

/** The threads could not be read; the engine's words stand at the list's top. */
export const ThreadsError: Story = {
  parameters: mocked({ store: () => sidebarStore({ threads: [], threadsError: "threads.json could not be read: unexpected end of input" }) }),
};

/** One repo, so no row names it, and only an archived thread besides. */
export const OneRepo: Story = {
  parameters: mocked({ store: () => sidebarStore({ workspaces: [{ ...ACME, folders: [ACME.folders[0]!] }], threads: [THREAD_IDLE, THREAD_ARCHIVED] }) }),
};

/** No workspace open: New thread, Search and Worktrees are off. */
export const NoWorkspace: Story = {
  parameters: mocked({ store: () => sidebarStore({ workspaces: [], workspaceDir: null, openWorkspaces: [], threads: [], team: [] }) }),
};

/** An engine without pins or team writes, on Linux: no traffic lights to leave room for. */
export const OlderEngineOnLinux: Story = {
  parameters: mocked({ store: () => sidebarStore({ settings: ALL_ROWS, status: SAMPLE_STATUS, machine: { ...SAMPLE_MACHINE, platform: "linux", home: "/home/sample" } }) }),
};

export const BothThemes: Story = { parameters: { layout: "fullscreen" }, globals: { theme: "side-by-side" } };

/* The operator's own thread groups (tgrp1). */

/** Every group story starts with no group folded, whatever another story kept. */
const groupsOpen: Decorator = (Story) => (localStorage.removeItem("cs.threadGroupsFolded"), localStorage.removeItem("cs.threadsFolded"), Story());

/** Acme with [groups] on an engine that keeps them, its writes answered in memory. */
const withGroups = (groups: typeof SAMPLE_GROUPS) =>
  mocked({
    store: () => sidebarStore({ settings: ALL_ROWS, status: GROUPS_STATUS, threadGroups: { [ACME.workspaceDir]: groups } }),
    bridge: { ask: groupsEngine(groups) },
  });

/** The thread ids Acme's list draws, in order, outside any group. */
const looseRows = (canvas: HTMLElement) =>
  [...canvas.querySelectorAll("[data-space-top] [data-thread]")].filter((r) => !r.closest("[data-thread-group]")).map((r) => r.getAttribute("data-thread"));
/** The thread ids group [id] draws, in order. */
const groupRows = (canvas: HTMLElement, id: string) => [...canvas.querySelectorAll(`[data-thread-group="${id}"] [data-thread]`)].map((r) => r.getAttribute("data-thread"));

/** Opens the Threads bar's right-click menu in the space on screen. */
async function threadsMenu(canvas: HTMLElement): Promise<HTMLElement> {
  const bar = canvas.querySelector<HTMLElement>('[data-space-top] [data-action="threads-fold"]')!;
  const box = bar.getBoundingClientRect();
  fireEvent.contextMenu(bar, { clientX: box.left + 20, clientY: box.top + 10 });
  return waitFor(() => document.querySelector<HTMLElement>('[data-panel="threads-fold-menu"]') ?? Promise.reject(new Error("no menu")));
}

/** Drags thread [id]'s row in the space on screen and lets it go on [target], as a pointer would. */
async function dragThread(canvas: HTMLElement, id: string, target: () => Element | null) {
  const row = canvas.querySelector<HTMLElement>(`[data-space-top] [data-thread="${id}"]`)!;
  // Chrome builds a DragEvent only around a real DataTransfer, so the events are made here around one.
  const dataTransfer = new DataTransfer();
  const fire = (el: Element, type: string) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
  fire(row, "dragstart");
  const zone = await waitFor(() => target() ?? Promise.reject(new Error("no drop target")));
  fire(zone, "dragenter");
  fire(zone, "dragover");
  await waitFor(() => expect(zone.closest("[data-zone]")?.hasAttribute("data-over")).toBe(true));
  fire(zone, "drop");
  fire(row, "dragend");
}

/**
 * An engine that keeps groups, with none made yet: the list is drawn exactly
 * as without them. The only new thing is New group, under New thread in the
 * Threads bar's right-click and the space's menu.
 */
export const GroupsNoneYet: Story = {
  decorators: [groupsOpen],
  parameters: withGroups([]),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-thread-groups], [data-thread-group], [data-group-naming]")).toBeNull();
    const menu = await threadsMenu(canvasElement);
    const actions = [...menu.querySelectorAll("[data-action]")].map((i) => i.getAttribute("data-action"));
    await expect(actions.slice(0, 2)).toEqual(["threads-new-thread", "threads-new-group"]);
  },
};

/**
 * New group from the Threads bar: a name field where the group's bar will
 * stand. Escape cancels; "Upcoming" and Enter makes the group, empty, open
 * and saying how a thread gets in.
 */
export const GroupsNewGroup: Story = {
  decorators: [groupsOpen],
  parameters: withGroups([]),
  play: async ({ canvasElement }) => {
    const field = () => canvasElement.querySelector<HTMLInputElement>('[data-field="thread-group-name"]');
    await userEvent.click((await threadsMenu(canvasElement)).querySelector<HTMLElement>('[data-action="threads-new-group"]')!);
    await waitFor(() => expect(field()).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(field()).toBeNull());
    await userEvent.click((await threadsMenu(canvasElement)).querySelector<HTMLElement>('[data-action="threads-new-group"]')!);
    await waitFor(() => expect(field()).toHaveFocus());
    await userEvent.keyboard("Upcoming{Enter}");
    const made = await waitFor(() => canvasElement.querySelector('[data-group-name="Upcoming"]') ?? Promise.reject(new Error("no group")));
    await expect(made.getAttribute("data-group-fold")).toBe("open");
    await expect(made.textContent).toContain(l10n.threadGroup.empty);
  },
};

/** A group's right-click starts with New thread, which makes an empty thread in that group. */
export const GroupsNewThreadInGroup: Story = {
  decorators: [groupsOpen],
  parameters: withGroups(SAMPLE_GROUPS),
  play: async ({ canvasElement }) => {
    const bar = canvasElement.querySelector<HTMLElement>('[data-thread-group="g-upcoming"] [data-action="thread-group-fold"]')!;
    const box = bar.getBoundingClientRect();
    fireEvent.contextMenu(bar, { clientX: box.left + 20, clientY: box.top + 10 });
    const menu = await waitFor(() => document.querySelector<HTMLElement>('[data-panel="thread-group-menu"]') ?? Promise.reject(new Error("no menu")));
    const first = menu.querySelector("[data-action]");
    await expect(first?.getAttribute("data-action")).toBe("thread-group-new-thread");
    await userEvent.click(first as HTMLElement);
    await waitFor(() => expect(document.querySelector('[data-panel="thread-group-menu"]')).toBeNull());
  },
};

/**
 * Acme with two groups: the pinned thread stays on top, then Current (the
 * thread on a turn and the one that needs you) and Upcoming in the
 * operator's order, then the ungrouped threads as before.
 */
export const GroupsInTheList: Story = {
  decorators: [groupsOpen],
  parameters: withGroups(SAMPLE_GROUPS),
  play: async ({ canvasElement }) => {
    const order = [...canvasElement.querySelectorAll("[data-space-top] [data-thread-group]")].map((g) => g.getAttribute("data-thread-group"));
    await expect(order).toEqual(["g-current", "g-upcoming"]);
    await expect(groupRows(canvasElement, "g-current")).toEqual(["t-rate-limit", "t-retry"]);
    await expect(groupRows(canvasElement, "g-upcoming")).toEqual(["t-long", "t-idle"]);
    const body = canvasElement.querySelector("[data-space-top] [data-space-section]")!;
    const first = body.querySelector("[data-thread]");
    await expect(first?.getAttribute("data-thread")).toBe("t-docs");
    // The pinned row comes before the groups, the ungrouped ones after them.
    const groups = body.querySelector("[data-thread-groups]")!;
    await expect(first!.compareDocumentPosition(groups) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const loose = body.querySelector('[data-thread="t-shared-types"]')!;
    await expect(groups.compareDocumentPosition(loose) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  },
};

/**
 * Current folded: its bar counts its two threads and, folded, the one on a
 * turn and the one that needs you. The fold is kept across reloads.
 */
export const GroupsFoldedWithCounts: Story = {
  decorators: [groupsOpen],
  parameters: withGroups(SAMPLE_GROUPS),
  play: async ({ canvasElement }) => {
    const current = () => canvasElement.querySelector('[data-thread-group="g-current"]')!;
    await userEvent.click(current().querySelector<HTMLElement>('[data-action="thread-group-fold"]')!);
    await waitFor(() => expect(current().getAttribute("data-group-fold")).toBe("folded"));
    await expect(groupRows(canvasElement, "g-current")).toEqual([]);
    await expect(current().querySelector("[data-group-count]")?.textContent).toBe("2");
    await expect(current().querySelector("[data-group-working]")?.textContent).toBe("1");
    await expect(current().querySelector("[data-group-waiting]")?.textContent).toBe("1");
    await expect(localStorage.getItem("cs.threadGroupsFolded")).toBe('["g-current"]');
  },
};

/** A thread dragged from the list onto Upcoming moves into it; the group lights while it is over it. */
export const GroupsDragIn: Story = {
  decorators: [groupsOpen],
  parameters: withGroups(SAMPLE_GROUPS),
  play: async ({ canvasElement }) => {
    await expect(groupRows(canvasElement, "g-upcoming")).not.toContain("t-shared-types");
    await dragThread(canvasElement, "t-shared-types", () => canvasElement.querySelector('[data-thread-group="g-upcoming"] [data-action="thread-group-fold"]'));
    await waitFor(() => expect(groupRows(canvasElement, "g-upcoming")).toContain("t-shared-types"));
    await expect(looseRows(canvasElement)).not.toContain("t-shared-types");
  },
};

/** A grouped thread dragged out onto the place above the ungrouped threads leaves its group. */
export const GroupsDragOut: Story = {
  decorators: [groupsOpen],
  parameters: withGroups(SAMPLE_GROUPS),
  play: async ({ canvasElement }) => {
    await dragThread(canvasElement, "t-idle", () => canvasElement.querySelector('[data-zone="ungroup"]'));
    await waitFor(() => expect(groupRows(canvasElement, "g-upcoming")).toEqual(["t-long"]));
    await expect(canvasElement.querySelector('[data-zone="ungroup"]')).toBeNull();
  },
};

/** A group's right-click: Move up puts Upcoming first; Delete group sends its threads back to the list. */
export const GroupsMenu: Story = {
  decorators: [groupsOpen],
  parameters: withGroups(SAMPLE_GROUPS),
  play: async ({ canvasElement }) => {
    const menuOf = async (id: string) => {
      const bar = canvasElement.querySelector<HTMLElement>(`[data-thread-group="${id}"] [data-action="thread-group-fold"]`)!;
      const box = bar.getBoundingClientRect();
      fireEvent.contextMenu(bar, { clientX: box.left + 20, clientY: box.top + 10 });
      return waitFor(() => document.querySelector<HTMLElement>('[data-panel="thread-group-menu"]') ?? Promise.reject(new Error("no menu")));
    };
    const order = () => [...canvasElement.querySelectorAll("[data-space-top] [data-thread-group]")].map((g) => g.getAttribute("data-thread-group"));
    await expect((await menuOf("g-current")).querySelector('[data-action="move-thread-group-up"]')).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    await userEvent.click((await menuOf("g-upcoming")).querySelector<HTMLElement>('[data-action="move-thread-group-up"]')!);
    await waitFor(() => expect(order()).toEqual(["g-upcoming", "g-current"]));
    await userEvent.click((await menuOf("g-upcoming")).querySelector<HTMLElement>('[data-action="delete-thread-group"]')!);
    await waitFor(() => expect(order()).toEqual(["g-current"]));
    await expect(looseRows(canvasElement)).toEqual(expect.arrayContaining(["t-long", "t-idle"]));
  },
};

/** Archive all threads asks first, in the close-threads question's words and look, naming each thread. */
export const GroupsArchiveAll: Story = {
  decorators: [groupsOpen],
  parameters: withGroups(SAMPLE_GROUPS),
  play: async ({ canvasElement }) => {
    const bar = canvasElement.querySelector<HTMLElement>('[data-thread-group="g-upcoming"] [data-action="thread-group-fold"]')!;
    const box = bar.getBoundingClientRect();
    fireEvent.contextMenu(bar, { clientX: box.left + 20, clientY: box.top + 10 });
    const item = await waitFor(() => document.querySelector<HTMLElement>('[data-panel="thread-group-menu"] [data-action="archive-thread-group"]') ?? Promise.reject(new Error("no item")));
    await userEvent.click(item);
    const asked = await waitFor(() => document.querySelector("[data-archiving]") ?? Promise.reject(new Error("no question")));
    await expect(asked.querySelectorAll("li")).toHaveLength(2);
  },
};

/** Starts dragging thread row [id] and holds it over [target], as a pointer would before letting go. */
async function dragOver(canvas: HTMLElement, id: string, target: () => Element | null): Promise<{ zone: Element; drop: () => void }> {
  const row = await waitFor(() => canvas.querySelector<HTMLElement>(`[data-thread="${id}"]`) ?? Promise.reject(new Error(`no row ${id}`)));
  const dataTransfer = new DataTransfer();
  const fire = (el: Element, type: string) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
  fire(row, "dragstart");
  const zone = await waitFor(() => target() ?? Promise.reject(new Error("no drop target")));
  fire(zone, "dragenter");
  fire(zone, "dragover");
  return { zone, drop: () => (fire(zone, "drop"), fire(row, "dragend")) };
}

/** The head of project [name], as the list draws it. */
const headOf = (canvas: HTMLElement, name: string) => canvas.querySelector(`[data-list='all-spaces'] [data-space="${name}"]`);

/**
 * Threads with no project (home1): the Threads section above every project,
 * its head with its own toolbar (New thread, the fold), and its chats busiest
 * first. No folder and no project name shows.
 */
export const ThreadsSection: Story = {
  parameters: mocked({ store: () => homeStore(HOME_THREADS, true, { settings: ALL_ROWS }) }),
  play: async ({ canvasElement }) => {
    const section = await waitFor(() => canvasElement.querySelector("[data-threads-section]") ?? Promise.reject(new Error("no section")));
    await expect(section.textContent).toContain(l10n.projectless.heading);
    const rows = [...section.querySelectorAll("[data-thread]")].map((r) => r.getAttribute("data-thread"));
    await expect(rows).toEqual(expect.arrayContaining(HOME_THREADS.map((t) => t.id)));
    await expect(section.querySelector('[data-action="threads-section-new"]')).not.toBeNull();
    // Above the projects, and never one of them.
    await expect(section.compareDocumentPosition(canvasElement.querySelector("[data-list='all-spaces']")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await expect(headOf(canvasElement, THREADS_HOME.name)).toBeNull();
  },
};

/** No thread without a project yet: the section says what lands there, and a click starts the first. */
export const ThreadsSectionEmpty: Story = {
  parameters: mocked({ store: () => homeStore([], false, { settings: ALL_ROWS }) }),
  play: async ({ canvasElement }) => {
    const empty = await waitFor(() => canvasElement.querySelector('[data-action="threads-section-empty"]') ?? Promise.reject(new Error("no empty line")));
    await expect(empty.textContent).toBe(l10n.projectless.empty);
  },
};

/** A chat with no project dragged over a project's head: the head lights and names where it goes. */
export const ThreadsSectionDragOverProject: Story = {
  parameters: mocked({ store: () => homeStore(HOME_THREADS, true, { settings: ALL_ROWS }) }),
  play: async ({ canvasElement }) => {
    await dragOver(canvasElement, "t-chat-sketch", () => headOf(canvasElement, PERSONAL.name)?.closest("[data-move-to]") ?? null);
    const lit = await waitFor(() => canvasElement.querySelector('[data-move-over="move"]') ?? Promise.reject(new Error("not lit")));
    await expect(lit.textContent).toContain(l10n.projectless.dropHere(PERSONAL.label));
  },
};

/** Over a project's rows, not only its head: the whole project is outlined and its head's line names the move. */
export const ThreadsSectionDragOverProjectRows: Story = {
  parameters: mocked({ store: () => homeStore(HOME_THREADS, true, { settings: ALL_ROWS }) }),
  play: async ({ canvasElement }) => {
    // The project's body, under its head: its pages, team and threads.
    await dragOver(canvasElement, "t-chat-sketch", () => canvasElement.querySelector(`[data-move-to="${PERSONAL.workspaceDir}"] > :last-child`));
    const lit = await waitFor(() => canvasElement.querySelector('[data-move-over="move"]') ?? Promise.reject(new Error("not lit")));
    await expect(lit.getAttribute("data-move-to")).toBe(PERSONAL.workspaceDir);
    await expect(lit.textContent).toContain(l10n.projectless.dropHere(PERSONAL.label));
  },
};

/** A chat that has made nothing yet, dragged over a project: it says why it stays in Threads. */
export const ThreadsSectionRefusesNothingMade: Story = {
  parameters: mocked({
    store: () => homeStore(HOME_THREADS.map((t) => (t.id === "t-chat-sketch" ? { ...t, ownFiles: false } : t)), true, { settings: ALL_ROWS }),
  }),
  play: async ({ canvasElement }) => {
    await dragOver(canvasElement, "t-chat-sketch", () => headOf(canvasElement, PERSONAL.name)?.closest("[data-move-to]") ?? null);
    const refused = await waitFor(() => canvasElement.querySelector('[data-move-over="refused"]') ?? Promise.reject(new Error("not refused")));
    await expect(refused.textContent).toContain(l10n.projectless.notMovableEmpty);
  },
};

/** Let go on the project's head, the thread is asked to move there. */
export const ThreadsSectionDropMoves: Story = {
  parameters: mocked({
    store: () => homeStore(HOME_THREADS, true, { settings: ALL_ROWS }),
    bridge: {
      ask: {
        moveThreadToSpace: (body) => {
          (window as { moved?: unknown }).moved = body;
          return { type: "threadMovedToSpace" as const, workspaceDir: body.workspaceDir, toWorkspaceDir: body.toWorkspaceDir, thread: HOME_THREADS[2]! };
        },
      },
    },
  }),
  play: async ({ canvasElement }) => {
    const { drop } = await dragOver(canvasElement, "t-chat-sketch", () => headOf(canvasElement, PERSONAL.name)?.closest("[data-move-to]") ?? null);
    drop();
    await waitFor(() =>
      expect((window as { moved?: unknown }).moved).toEqual({ type: "moveThreadToSpace", workspaceDir: THREADS_HOME.workspaceDir, threadId: "t-chat-sketch", toWorkspaceDir: PERSONAL.workspaceDir }),
    );
  },
};

/** A project's thread with repos dragged onto Threads: it says why it stays, and nothing is asked. */
export const ThreadsSectionRefusesRepos: Story = {
  parameters: mocked({ store: () => homeStore(HOME_THREADS, true, { settings: ALL_ROWS }) }),
  play: async ({ canvasElement }) => {
    await dragOver(canvasElement, THREAD_WORKING.id, () => canvasElement.querySelector("[data-threads-section] [data-move-to]"));
    const refused = await waitFor(() => canvasElement.querySelector('[data-move-over="refused"]') ?? Promise.reject(new Error("not refused")));
    await expect(refused.textContent).toContain(l10n.projectless.notMovableRepos);
  },
};

/** The project Create project from thread makes from "Sketch a CLI for invoices". */
const SKETCH = { name: "Sketch A CLI", label: "Sketch A CLI", workspaceDir: workspaceDir("sketch-a-cli"), root: "/Users/sample/Projects/sketch-a-cli", folders: [] };

/** Right-clicks thread row [id] and waits for its menu. */
async function threadMenu(canvas: HTMLElement, id: string): Promise<Element> {
  const row = await waitFor(() => canvas.querySelector<HTMLElement>(`[data-thread="${id}"]`) ?? Promise.reject(new Error(`no row ${id}`)));
  const box = row.getBoundingClientRect();
  fireEvent.contextMenu(row, { clientX: box.left + 40, clientY: box.top + 12 });
  return waitFor(() => document.querySelector('[data-panel="thread-menu"]') ?? Promise.reject(new Error("no menu")));
}

/**
 * Right-click a chat with no project: Create project from thread makes the
 * project at once, named from the thread's title, with no dialog, and moves
 * the thread into it.
 */
export const ThreadsSectionCreateProject: Story = {
  parameters: mocked({
    store: () => homeStore(HOME_THREADS, true, { settings: ALL_ROWS }),
    bridge: {
      ask: {
        workspacesRoot: () => ({ type: "workspacesRoot" as const, root: "/Users/sample/Projects", exists: true, custom: false, folders: [] }),
        createFolder: (body) => ({ type: "folder" as const, path: `/Users/sample/Projects/${body.name}` }),
        createWorkspace: (body) => {
          (window as { created?: unknown }).created = body;
          return { type: "workspace" as const, workspace: SKETCH };
        },
        workspaces: () => ({ type: "workspaces" as const, workspaces: [ACME, PERSONAL, CLIENT, THREADS_HOME, SKETCH] }),
        moveThreadToSpace: (body) => {
          (window as { moved?: unknown }).moved = body;
          return { type: "threadMovedToSpace" as const, workspaceDir: body.workspaceDir, toWorkspaceDir: body.toWorkspaceDir, thread: HOME_THREADS[2]! };
        },
      },
    },
  }),
  play: async ({ canvasElement }) => {
    const menu = await threadMenu(canvasElement, "t-chat-sketch");
    const create = menu.querySelector<HTMLButtonElement>('[data-action="create-project-from-thread"]')!;
    await expect(create).toBeEnabled();
    await expect(create.textContent).toContain(l10n.projectless.createProject);
  },
};

/** Clicked: the name is asked, filled in from the thread; Create project makes it and moves the thread in. */
export const ThreadsSectionCreateProjectClicked: Story = {
  parameters: ThreadsSectionCreateProject.parameters,
  play: async ({ canvasElement }) => {
    const menu = await threadMenu(canvasElement, "t-chat-sketch");
    await userEvent.click(menu.querySelector<HTMLButtonElement>('[data-action="create-project-from-thread"]')!);
    const dialog = await waitFor(() => document.querySelector<HTMLElement>('[role="dialog"]') ?? Promise.reject(new Error("no dialog")));
    await expect(dialog.querySelector<HTMLInputElement>('[data-field="project-name"]')?.value).toBe("Sketch A CLI");
    await expect((window as { created?: unknown }).created).toBeUndefined();
    await userEvent.click(dialog.querySelector<HTMLButtonElement>('[data-action="create-project"]')!);
    await waitFor(() => expect((window as { moved?: { toWorkspaceDir: string } }).moved?.toWorkspaceDir).toBe(workspaceDir("sketch-a-cli")));
    await expect((window as { created?: { name?: string } }).created?.name).toBe("Sketch A CLI");
  },
};

/** Issues installed, with one page that asks for a sidebar row. Put back as no list when the story leaves. */
const withIssuesPage: Decorator = (Story) => {
  useEffect(() => {
    putPlugins({
      installed: [
        {
          manifest: { format: "commandslate.plugin/1", id: "issues", name: "Issues", version: "1.5.1", contributes: { pages: [{ id: "issues", title: "Issues", icon: { lucide: "ticket" } }] } },
          dir: "/Users/sample/.commandslate/plugins/issues",
          enabled: true,
          runs: false,
          installedAt: "2026-12-01T09:00:00.000Z",
        },
      ],
    });
    return () => putPlugins({ installed: null });
  }, []);
  return <Story />;
};

/** No project yet, only threads with no project (the first run's path): a plugin's page still has its row, above the threads. */
export const ThreadsSectionOnlyPluginPages: Story = {
  decorators: [withIssuesPage],
  parameters: mocked({
    store: () => homeStore(HOME_THREADS, true, { settings: ALL_ROWS, workspaces: [THREADS_HOME], workspaceDir: THREADS_HOME.workspaceDir, threads: HOME_THREADS }),
  }),
  play: async ({ canvasElement }) => {
    const pages = await waitFor(() => canvasElement.querySelector('[data-pages="no-space"]') ?? Promise.reject(new Error("no pages")));
    await waitFor(() => expect(pages.querySelector('[data-action="page-issues-issues"]')).not.toBeNull());
    await expect(canvasElement.querySelector("[data-space-pages]")).toBeNull();
  },
};

/** One task tried on three models: a single row whose line says it is ready to compare. */
export const AttemptsReady: Story = {
  parameters: mocked({ store: () => attemptsStore(ATTEMPT_ROWS, { settings: ALL_ROWS }) }),
  play: async ({ canvasElement }) => {
    const task = await waitFor(() => canvasElement.querySelector<HTMLElement>("[data-attempt-task]") ?? Promise.reject(new Error("no task row")));
    await expect(canvasElement.querySelectorAll("[data-attempt-task]")).toHaveLength(1);
    await expect(task.textContent).toContain("Ready to compare");
    await expect(task.querySelector('[data-action="compare-attempts"]')).not.toBeNull();
  },
};

/** Opened, the task shows each attempt under it, named by its model. */
export const AttemptsOpen: Story = {
  parameters: mocked({ store: () => attemptsStore(ATTEMPT_ROWS_WORKING, { settings: ALL_ROWS }) }),
  play: async ({ canvasElement }) => {
    const toggle = await waitFor(() => canvasElement.querySelector<HTMLElement>('[data-action="attempts-fold"]') ?? Promise.reject(new Error("no fold")));
    await expect(canvasElement.querySelector("[data-attempt-task]")!.textContent).toContain("2 of 3 working");
    await userEvent.click(toggle);
    await waitFor(() => expect(canvasElement.querySelector('[data-attempt-fold="open"]')).not.toBeNull());
    await expect(canvasElement.querySelector('[data-attempt-fold="open"]')!.textContent).toContain("GPT-5.5");
  },
};

/** A project's thread with repos: neither item is offered. */
export const ThreadMenuCreateProjectRefused: Story = {
  parameters: mocked({ store: () => homeStore(HOME_THREADS, true, { settings: ALL_ROWS }) }),
  play: async ({ canvasElement }) => {
    const menu = await threadMenu(canvasElement, THREAD_WORKING.id);
    await expect(menu.querySelector('[data-action="create-project-from-thread"]')).toBeNull();
    await expect(menu.querySelector('[data-action="move-to-project"]')).toBeNull();
  },
};
