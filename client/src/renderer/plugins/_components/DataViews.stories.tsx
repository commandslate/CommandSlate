import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { PluginSurface } from "../../../../.storybook/samples/plugins.tsx";

/**
 * The deck catalog's interactive data components (Table, Tree, SortableList,
 * Board, Calendar) on a strict deck-catalog surface. What the reader picks,
 * orders or moves writes the data model, printed under the surface and logged
 * as `plugin data`; presses are logged as `plugin action`.
 */
const meta = {
  title: "Plugins/Data views",
  component: PluginSurface,
  args: { components: [], dataModel: {}, showData: true, width: 520 },
  argTypes: {
    components: { control: "object", description: "The A2UI v1.0 component list; exactly one has the id root." },
    dataModel: { control: "object", description: "The rows the components draw, and what they write." },
  },
  parameters: { layout: "centered" },
} satisfies Meta<typeof PluginSurface>;

export default meta;
type Story = StoryObj<typeof meta>;

const at = (path: string) => ({ "@path": path });
const event = (name: string, userMessage: string, context?: Record<string, unknown>) => ({ event: { name, userMessage, ...(context ? { context } : {}) } });
/** The printed data model under the surface. */
const printed = (canvasElement: HTMLElement) => canvasElement.querySelector('[data-state="plugin-data"]')?.textContent ?? "";
/** The printed data model, read back. */
const model = (canvasElement: HTMLElement) => JSON.parse(printed(canvasElement) || "{}");

type Key = string | { key: string; altKey?: boolean };
/**
 * [keys] pressed back to back in one go, each sent to whatever has focus,
 * with no wait between them: nothing redraws until all have landed, as when
 * keys come faster than a frame.
 */
const burst = (...keys: Key[]) => {
  for (const k of keys) {
    const init = typeof k === "string" ? { key: k } : k;
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }));
  }
};
/** [key] held on [el]: three repeats. Whether each went on to act (was not refused). */
const held = (el: Element, key: string) =>
  [1, 2, 3].map(() => el.dispatchEvent(new KeyboardEvent("keydown", { key, repeat: true, bubbles: true, cancelable: true })));

const JOBS = [
  { id: "j1", name: "build", stage: "compile", ms: 812 },
  { id: "j2", name: "unit tests", stage: "test", ms: 1404 },
  { id: "j3", name: "lint", stage: "check", ms: 95 },
  { id: "j4", name: "deploy", stage: "release", ms: 2210 },
  { id: "j5", name: "docs", stage: "release", ms: 301 },
  { id: "j6", name: "e2e", stage: "test", ms: 1800 },
  { id: "j7", name: "typecheck", stage: "check", ms: 640 },
];

const TABLE = (more: Record<string, unknown> = {}) => [
  {
    id: "root",
    component: "Table",
    title: "Slowest jobs",
    rows: at("/jobs"),
    columns: [
      { key: "name", label: "Job", sortable: true },
      { key: "stage", label: "Stage" },
      { key: "ms", label: "ms", sortable: true, align: "end" },
    ],
    ...more,
  },
];

/** Rows under sortable columns, ticked several at a time, five a page, with a row action. */
export const Table: Story = {
  args: {
    components: TABLE({
      selection: "multiple",
      value: at("/picked"),
      pageSize: 5,
      rowActions: [{ label: "Retry", action: event("retry", "Retry this job", { job: at("name") }) }],
    }),
    dataModel: { jobs: JOBS, picked: [] },
  },
};

/** A click on a header sorts up, then down; the pager walks the sorted rows. */
export const TableSortsAndPages: Story = {
  args: Table.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const rowNames = () => canvas.getAllByRole("row").slice(1).map((r) => r.querySelectorAll("td")[1]?.textContent);
    await userEvent.click(await canvas.findByRole("button", { name: "ms" }));
    await waitFor(() => expect(canvas.getByRole("columnheader", { name: "ms" })).toHaveAttribute("aria-sort", "ascending"));
    await expect(rowNames()).toEqual(["lint", "docs", "typecheck", "build", "unit tests"]);
    await userEvent.click(canvas.getByRole("button", { name: "Next page" }));
    await expect(rowNames()).toEqual(["e2e", "deploy"]);
    await userEvent.click(canvas.getByRole("button", { name: "ms" }));
    await expect(canvas.getByRole("columnheader", { name: "ms" })).toHaveAttribute("aria-sort", "descending");
    await expect(rowNames()[0]).toBe("deploy");
  },
};

/** Ticked rows write their keys; the header box ticks the whole page. */
export const TableSelects: Story = {
  args: Table.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("checkbox", { name: "Select lint" }));
    await waitFor(() => expect(printed(canvasElement)).toMatch(/"picked": \[\s*"j3"\s*\]/));
    await userEvent.click(canvas.getByRole("checkbox", { name: "Select every row on this page" }));
    await waitFor(() => expect(canvas.getByRole("checkbox", { name: "Select build" })).toHaveAttribute("aria-checked", "true"));
    await userEvent.click(canvas.getByRole("button", { name: "Retry: deploy" }));
  },
};

/** One row at a time: the picked row's key is written as text. */
export const TableSingle: Story = {
  args: { components: TABLE({ selection: "single", value: at("/picked") }), dataModel: { jobs: JOBS.slice(0, 4), picked: "j2" } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("radio", { name: "Select deploy" }));
    await waitFor(() => expect(printed(canvasElement)).toContain('"picked": "j4"'));
  },
};

/** Presses faster than a redraw each count: two ticks, two sorts, two pages; a held Enter presses once. */
export const TableFastPresses: Story = {
  args: Table.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const rowNames = () => canvas.getAllByRole("row").slice(1).map((r) => r.querySelectorAll("td")[1]?.textContent);
    // Two boxes ticked back to back: both are written, neither lost.
    const build = await canvas.findByRole("checkbox", { name: "Select build" });
    const lint = canvas.getByRole("checkbox", { name: "Select lint" });
    build.click();
    lint.click();
    await waitFor(() => expect(model(canvasElement).picked).toEqual(["j1", "j3"]));
    // A header pressed twice from the keyboard in one go sorts up, then down.
    const ms = canvas.getByRole("button", { name: "ms" });
    ms.focus();
    await userEvent.keyboard("{Enter}{Enter}");
    await waitFor(() => expect(canvas.getByRole("columnheader", { name: "ms" })).toHaveAttribute("aria-sort", "descending"));
    // Clicked twice before a redraw it still steps twice: to the plugin's order, then up.
    ms.click();
    ms.click();
    await waitFor(() => expect(canvas.getByRole("columnheader", { name: "ms" })).toHaveAttribute("aria-sort", "ascending"));
    // Next page twice before a redraw stops at the last page.
    const next = canvas.getByRole("button", { name: "Next page" });
    next.click();
    next.click();
    await waitFor(() => expect(rowNames()).toEqual(["e2e", "deploy"]));
    // A held Enter on a header presses it once, not on every repeat.
    await expect(held(ms, "Enter")).toEqual([false, false, false]);
    await expect(canvas.getByRole("columnheader", { name: "ms" })).toHaveAttribute("aria-sort", "ascending");
  },
};

/** No rows yet. */
export const TableEmpty: Story = {
  args: { components: TABLE(), dataModel: { jobs: [] } },
};

const FILES = [
  {
    id: "src",
    label: "src",
    icon: "folder",
    children: [
      { id: "src/app.ts", label: "app.ts", caption: "4 KB" },
      { id: "src/lib", label: "lib", icon: "folder", children: [{ id: "src/lib/limits.ts", label: "limits.ts" }] },
    ],
  },
  { id: "docs", label: "docs", icon: "folder", children: [{ id: "docs/README.md", label: "README.md" }] },
  { id: "package.json", label: "package.json" },
];
const TREE = [{ id: "root", component: "Tree", label: "Files", items: at("/files"), value: at("/file"), action: event("open_file", "Open this file", { label: at("label") }) }];

/** Nested items that open and close. */
export const Tree: Story = {
  args: { components: TREE, dataModel: { files: FILES, file: "" } },
};

/** The arrows walk and open the tree; Enter chooses a node and writes its id. */
export const TreeKeyboard: Story = {
  args: Tree.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const src = await canvas.findByRole("treeitem", { name: /^src/ });
    src.focus();
    await userEvent.keyboard("{ArrowRight}");
    await waitFor(() => expect(src).toHaveAttribute("aria-expanded", "true"));
    // app.ts has no icon but its sibling lib has one: their labels still line up.
    const labelLeft = (name: RegExp) => canvas.getByRole("treeitem", { name }).querySelector("span:not([aria-hidden])")!.getBoundingClientRect().left;
    await expect(labelLeft(/^app\.ts/)).toBeCloseTo(labelLeft(/^lib/), 0);
    await userEvent.keyboard("{ArrowRight}{ArrowDown}{ArrowRight}{ArrowDown}{Enter}");
    await waitFor(() => expect(printed(canvasElement)).toContain('"file": "src/lib/limits.ts"'));
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    await waitFor(() => expect(canvas.getByRole("treeitem", { name: /^lib/ })).toHaveAttribute("aria-expanded", "false"));
  },
};

/** Keys faster than a redraw walk on from where the last left; a held Enter chooses once. */
export const TreeFastKeys: Story = {
  args: Tree.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    (await canvas.findByRole("treeitem", { name: /^src/ })).focus();
    // Open src, step in, down to lib, open it, down to limits.ts, choose: all in one go.
    burst("ArrowRight", "ArrowRight", "ArrowDown", "ArrowRight", "ArrowDown", "Enter");
    await waitFor(() => expect(model(canvasElement).file).toBe("src/lib/limits.ts"));
    await waitFor(() => expect(document.activeElement).toHaveAccessibleName(/^limits\.ts/));
    // The same in one keyboard call: back out to lib, close it, up to app.ts, choose.
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowUp}{Enter}");
    await waitFor(() => expect(model(canvasElement).file).toBe("src/app.ts"));
    await expect(canvas.getByRole("treeitem", { name: /^lib/ })).toHaveAttribute("aria-expanded", "false");
    // A held Enter chooses once: its repeats are refused.
    await expect(held(document.activeElement!, "Enter")).toEqual([false, false, false]);
  },
};

/** Every branch open from the start. */
export const TreeExpanded: Story = {
  args: { components: [{ ...TREE[0], expandAll: true }], dataModel: { files: FILES, file: "src/app.ts" } },
};

const STEPS = [
  { label: "Bump the version", who: "Sam" },
  { label: "Write the notes", who: "Ana" },
  { label: "Tag the release", who: "Sam" },
  { label: "Post in the channel", who: "Lee" },
];
const SORTABLE = [{ id: "root", component: "SortableList", label: "Release order", items: at("/steps"), captionKey: "who", action: event("reordered", "I reordered the release steps") }];

/** A list put in order by its handles. */
export const SortableList: Story = {
  args: { components: SORTABLE, dataModel: { steps: STEPS } },
};

/** Space picks an item up, the arrows carry it, Space drops it; the new order is written. */
export const SortableListKeyboard: Story = {
  args: SortableList.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    (await canvas.findByRole("button", { name: "Move Bump the version" })).focus();
    await userEvent.keyboard(" ");
    await waitFor(() => expect(canvas.getByRole("button", { name: "Move Bump the version" })).toHaveAttribute("aria-pressed", "true"));
    await userEvent.keyboard("{ArrowDown}{ArrowDown} ");
    // Down by two drops it third: in the rows and in the data model, not just while carried.
    const order = ["Write the notes", "Tag the release", "Bump the version", "Post in the channel"];
    const modelOrder = () => (JSON.parse(printed(canvasElement) || "{}").steps ?? []).map((s: { label: string }) => s.label);
    await waitFor(() => expect(modelOrder()).toEqual(order));
    await expect(canvas.getByRole("button", { name: "Move Bump the version" })).toHaveAttribute("aria-pressed", "false");
    await expect(canvas.getAllByRole("listitem").map((li) => li.textContent)).toEqual(order.map((label) => label + STEPS.find((s) => s.label === label)?.who));
    // Escape puts an item back where it was, and writes nothing.
    await userEvent.keyboard(" {ArrowUp}{Escape}");
    await expect(canvas.getAllByRole("listitem")[2]).toHaveTextContent("Bump the version");
    await expect(modelOrder()).toEqual(order);
  },
};

/** Keys faster than a redraw carry, drop and move the right item; a held Space doesn't drop what it picked up. */
export const SortableListFastKeys: Story = {
  args: SortableList.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const order = () => (model(canvasElement).steps ?? []).map((s: { label: string }) => s.label);
    (await canvas.findByRole("button", { name: "Move Bump the version" })).focus();
    // Pick up, down two, drop: all in one go.
    burst(" ", "ArrowDown", "ArrowDown", " ");
    await waitFor(() => expect(order()).toEqual(["Write the notes", "Tag the release", "Bump the version", "Post in the channel"]));
    // Two moves at once with Alt move the same item two places, not two items one each.
    canvas.getByRole("button", { name: "Move Post in the channel" }).focus();
    burst({ key: "ArrowUp", altKey: true }, { key: "ArrowUp", altKey: true });
    await waitFor(() => expect(order()).toEqual(["Write the notes", "Post in the channel", "Tag the release", "Bump the version"]));
    // The same in one keyboard call: Tag the release up one.
    canvas.getByRole("button", { name: "Move Tag the release" }).focus();
    await userEvent.keyboard(" {ArrowUp} ");
    await waitFor(() => expect(order()).toEqual(["Write the notes", "Tag the release", "Post in the channel", "Bump the version"]));
    // A held Space picks up once; its repeats don't drop it.
    const notes = canvas.getByRole("button", { name: "Move Write the notes" });
    notes.focus();
    burst(" ");
    await expect(held(notes, " ")).toEqual([false, false, false]);
    await waitFor(() => expect(canvas.getByRole("button", { name: "Move Write the notes" })).toHaveAttribute("aria-pressed", "true"));
    await userEvent.keyboard("{Escape}");
    await expect(order()[0]).toBe("Write the notes");
  },
};

const CARDS = [
  { id: "412", title: "Rate limit the API", owner: "Sam", column: "doing" },
  { id: "409", title: "Retry on timeout", owner: "Ana", column: "todo" },
  { id: "415", title: "Sign-in page", owner: "Lee", column: "todo" },
  { id: "398", title: "Audit log", owner: "Sam", column: "done" },
];
const BOARD = [
  {
    id: "root",
    component: "Board",
    label: "Sprint",
    columns: [
      { id: "todo", title: "To do" },
      { id: "doing", title: "Doing" },
      { id: "done", title: "Done" },
    ],
    cards: at("/cards"),
    captionKey: "owner",
    moveAction: event("card_moved", "I moved a card on the sprint board", { title: at("title") }),
    cardAction: event("open_card", "Open this card", { title: at("title") }),
  },
];

/** Columns of cards dragged between them. */
export const Board: Story = {
  args: { components: BOARD, dataModel: { cards: CARDS }, width: 640 },
};

/** Space picks a card up and the arrows carry it to another column; dropping writes the move. */
export const BoardKeyboard: Story = {
  args: Board.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const card = await canvas.findByRole("listitem", { name: /^Retry on timeout/ });
    card.focus();
    await userEvent.keyboard(" {ArrowRight}{ArrowRight} ");
    await waitFor(() => expect(canvas.getByRole("listitem", { name: /^Retry on timeout, in Done/ })).toBeInTheDocument());
    await waitFor(() => expect(printed(canvasElement)).toMatch(/"id": "409",\s*"title": "Retry on timeout",\s*"owner": "Ana",\s*"column": "done"/));
    // Without a card carried the arrows walk the cards.
    await userEvent.keyboard("{ArrowLeft}");
    await expect(document.activeElement).toHaveTextContent("Rate limit the API");
  },
};

/** Keys faster than a redraw carry the card they picked up to where they say; a held Space doesn't drop it. */
export const BoardFastKeys: Story = {
  args: Board.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const columnOf = () => Object.fromEntries((model(canvasElement).cards ?? []).map((c: { title: string; column: string }) => [c.title, c.column]));
    // Pick up Sign-in page, right twice, drop: all in one go. Only it moves, to Done.
    (await canvas.findByRole("listitem", { name: /^Sign-in page/ })).focus();
    burst(" ", "ArrowRight", "ArrowRight", " ");
    await waitFor(() => expect(columnOf()).toEqual({ "Rate limit the API": "doing", "Retry on timeout": "todo", "Sign-in page": "done", "Audit log": "done" }));
    await waitFor(() => expect(document.activeElement).toHaveAccessibleName(/^Sign-in page, in Done/));
    // The same in one keyboard call: Retry on timeout to Doing.
    canvas.getByRole("listitem", { name: /^Retry on timeout/ }).focus();
    await userEvent.keyboard(" {ArrowRight} ");
    await waitFor(() => expect(columnOf()["Retry on timeout"]).toBe("doing"));
    await expect(columnOf()["Rate limit the API"]).toBe("doing");
    // A held Space picks up once; its repeats don't drop it, and the next keys carry it.
    const audit = canvas.getByRole("listitem", { name: /^Audit log/ });
    audit.focus();
    burst(" ");
    await expect(held(audit, " ")).toEqual([false, false, false]);
    burst("ArrowLeft", " ");
    await waitFor(() => expect(columnOf()["Audit log"]).toBe("doing"));
    await expect(columnOf()["Sign-in page"]).toBe("done");
  },
};

const EVENTS = [
  { id: "e1", title: "Standup", start: "2026-12-09T09:30" },
  { id: "e2", title: "Design review", start: "2026-12-09T14:00", tone: "info" },
  { id: "e3", title: "Deploy freeze", start: "2026-12-21", end: "2026-12-24", tone: "warning" },
  { id: "e4", title: "Release 4.2", start: "2026-12-17", tone: "success" },
  { id: "e5", title: "Retro", start: "2026-12-09T16:00" },
  { id: "e6", title: "Pager handover", start: "2026-12-09T18:00", tone: "danger" },
];
const CALENDAR = (more: Record<string, unknown> = {}) => [
  {
    id: "root",
    component: "Calendar",
    label: "Team calendar",
    date: "2026-12-09",
    events: at("/events"),
    dayAction: event("plan_day", "Plan this day"),
    eventAction: event("open_event", "Tell me about this", { title: at("title") }),
    ...more,
  },
];

/** A month with events; a busy day shows three and "+1 more". */
export const Calendar: Story = {
  args: { components: CALENDAR(), dataModel: { events: EVENTS }, width: 640 },
};

/** The arrows move the focused day, Page Down a month; the header steps months and switches to the week. */
export const CalendarKeyboard: Story = {
  args: Calendar.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const day = await canvas.findByRole("gridcell", { name: /9.*December.*2026|December 9.*2026/ });
    day.focus();
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toMatch(/16/));
    await userEvent.keyboard("{PageDown}");
    await waitFor(() => expect(canvas.getByText(/January 2027/)).toBeInTheDocument());
    await userEvent.click(canvas.getByRole("button", { name: "Previous month" }));
    await expect(canvas.getByText(/December 2026/)).toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "+1 more" }));
    await waitFor(() => expect(canvas.getAllByRole("gridcell")).toHaveLength(7));
    await userEvent.click(canvas.getByRole("button", { name: /Pager handover/ }));
  },
};

/** Keys faster than a redraw step on from where the last left; a held Enter presses the day once. */
export const CalendarFastKeys: Story = {
  args: Calendar.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    (await canvas.findByRole("gridcell", { name: /9 December 2026|December 9, 2026/ })).focus();
    // Down two weeks and right a day, in one go: the 24th.
    burst("ArrowDown", "ArrowDown", "ArrowRight");
    await waitFor(() => expect(document.activeElement).toHaveAccessibleName(/24 December 2026|December 24, 2026/));
    // The same in one keyboard call: back a week and to the week's start, the 14th.
    await userEvent.keyboard("{ArrowUp}{Home}");
    await waitFor(() => expect(document.activeElement).toHaveAccessibleName(/14 December 2026|December 14, 2026/));
    // A held Enter presses the day once: its repeats are refused.
    await expect(held(document.activeElement!, "Enter")).toEqual([false, false, false]);
  },
};

/** The week view, starting on Sunday. */
export const CalendarWeek: Story = {
  args: { components: CALENDAR({ view: "week", weekStart: "sunday" }), dataModel: { events: EVENTS }, width: 640 },
};

/** Multi-day events as bars across their days, on lanes, running on into the next week. */
export const CalendarBars: Story = {
  args: { components: CALENDAR(), dataModel: { events: [...EVENTS, { id: "e7", title: "Offsite", start: "2026-12-23", end: "2026-12-29", tone: "info" }] }, width: 640 },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const grid = await canvas.findByRole("grid");
    // One bar per event per week: the freeze once, the offsite in each of its two weeks.
    await expect(within(grid).getAllByRole("button", { name: /^Deploy freeze, / })).toHaveLength(1);
    await expect(within(grid).getAllByRole("button", { name: /^Offsite, / })).toHaveLength(2);
    // The freeze spans 21 to 24 December: as wide as four days.
    const freeze = within(grid).getByRole("button", { name: /^Deploy freeze, / });
    const day = canvas.getByRole("gridcell", { name: /21 December 2026|December 21, 2026/ });
    await expect(freeze.getBoundingClientRect().width).toBeGreaterThan(day.getBoundingClientRect().width * 3.5);
    await userEvent.click(freeze);
  },
};

/** In a narrow panel each day shows dots, and the focused day's events are listed in full under the grid. */
export const CalendarNarrow: Story = {
  args: { components: CALENDAR(), dataModel: { events: EVENTS }, width: 360 },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const grid = await canvas.findByRole("grid");
    // No truncated chips in the grid; the list under it names the 9th's four events in full.
    await expect(within(grid).queryByRole("button", { name: /Standup/ })).toBeNull();
    const list = canvas.getByRole("region", { name: /9 December 2026|December 9, 2026/ });
    await expect(within(list).getAllByRole("button")).toHaveLength(4);
    await expect(within(list).getByRole("button", { name: /Pager handover/ })).toBeVisible();
    // Moving the focused day moves the list.
    canvas.getByRole("gridcell", { name: /9 December 2026|December 9, 2026/ }).focus();
    await userEvent.keyboard("{ArrowRight}");
    await waitFor(() => expect(canvas.getByRole("region", { name: /10 December 2026|December 10, 2026/ })).toHaveTextContent("No events on this day."));
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await waitFor(() => expect(canvas.getByRole("region", { name: /24 December 2026|December 24, 2026/ })).toHaveTextContent("Deploy freeze"));
  },
};
