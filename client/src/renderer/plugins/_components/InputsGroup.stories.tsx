import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, userEvent, waitFor, within } from "storybook/test";

import { PluginSurface } from "../../../../.storybook/samples/plugins.tsx";

const at = (path: string) => ({ "@path": path });
const required = (path: string, message: string) => [{ condition: { "@call": "required", args: { value: at(path) } }, message }];

/** The data model a deploy form's controls are bound to. */
const DEPLOY_DATA = {
  due: "2026-12-12T09:30:00",
  window: { start: "2026-12-14", end: "2026-12-18" },
  notify: true,
  region: "",
  regions: [
    { label: "Frankfurt", value: "eu-central-1" },
    { label: "Ireland", value: "eu-west-1" },
    { label: "Virginia", value: "us-east-1" },
    { label: "Oregon", value: "us-west-2" },
    { label: "Mumbai", value: "ap-south-1" },
    { label: "Tokyo", value: "ap-northeast-1" },
  ],
  reviewers: ["Sam"],
  strategy: "rolling",
  size: "m",
  replicas: 3,
  labels: ["release"],
  latency: [120, 480],
  config: 'replicas: 3\nstrategy: rolling\nhealthcheck:\n  path: "/healthz"\n',
  notes: "Freeze on **Thursday**.\n\n- Tag on Friday",
};

/**
 * The deck catalog's Inputs group on a strict deck-catalog surface:
 * DateTimeInput, DateRange, Switch, Select, SegmentedControl, RadioGroup,
 * NumberStepper, TagInput, RangeSlider, CodeEditor and MarkdownEditor. What
 * is picked or typed writes the data model, printed under the surface and
 * logged as `plugin data`.
 */
const meta = {
  title: "Plugins/Inputs group",
  component: PluginSurface,
  args: {
    components: [
      { id: "root", component: "Column", children: ["due", "window", "notify", "region", "reviewers", "strategy", "size", "replicas", "labels", "latency", "config", "notes"] },
      { id: "due", component: "DateTimeInput", label: "Deploy at", value: at("/due"), enableDate: true, enableTime: true, min: "2026-12-01T00:00:00", max: "2026-12-31T23:59:00" },
      { id: "window", component: "DateRange", label: "Freeze window", value: at("/window"), min: "2026-12-01", max: "2027-01-31", startLabel: "From", endLabel: "To" },
      { id: "notify", component: "Switch", label: "Notify the channel", value: at("/notify") },
      { id: "region", component: "Select", label: "Region", value: at("/region"), options: at("/regions"), searchable: true, placeholder: "Pick a region", "@checks": required("/region", "Pick a region") },
      { id: "reviewers", component: "Select", label: "Reviewers", value: at("/reviewers"), multiple: true, options: ["Sam", "Robin", "Alex", "Kim"].map((value) => ({ value })) },
      { id: "strategy", component: "SegmentedControl", label: "Strategy", value: at("/strategy"), options: [{ label: "Rolling", value: "rolling" }, { label: "Blue/green", value: "bluegreen" }, { label: "Canary", value: "canary" }] },
      { id: "size", component: "RadioGroup", label: "Instance size", value: at("/size"), direction: "horizontal", options: [{ label: "Small", value: "s" }, { label: "Medium", value: "m" }, { label: "Large", value: "l" }] },
      { id: "replicas", component: "NumberStepper", label: "Replicas", value: at("/replicas"), min: 1, max: 10 },
      { id: "labels", component: "TagInput", label: "Labels", value: at("/labels"), suggestions: ["release", "hotfix", "infra", "security"], placeholder: "Add a label" },
      { id: "latency", component: "RangeSlider", label: "Latency budget (ms)", value: at("/latency"), min: 0, max: 1000, step: 20 },
      { id: "config", component: "CodeEditor", label: "Config", value: at("/config"), language: "yaml", rows: 5 },
      { id: "notes", component: "MarkdownEditor", label: "Release notes", value: at("/notes"), rows: 4 },
    ],
    dataModel: DEPLOY_DATA,
    showData: true,
  },
  argTypes: {
    components: { control: "object", description: "The A2UI v1.0 component list; exactly one has the id root." },
    dataModel: { control: "object", description: "What the controls are bound to and write." },
  },
  parameters: { layout: "centered" },
} satisfies Meta<typeof PluginSurface>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every control of the group in one deploy form. Region waits on a pick, but says so only once it is reached. */
export const Form: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const region = await canvas.findByRole("button", { name: "Region: Pick a region" });
    // At rest: no red message, nothing marked invalid.
    await expect(canvas.queryByText("Pick a region", { selector: "span[class*=hint]" })).toBeNull();
    await expect(region).not.toHaveAttribute("aria-invalid");
  },
};

/** A date and time typed past max is held to max on leaving; each end of a range stops at the other, and one typed past it is kept and called out. */
export const Dates: Story = {
  args: {
    components: [
      { id: "root", component: "Column", children: ["day", "time", "when", "window"] },
      { id: "day", component: "DateTimeInput", label: "Day", value: at("/day") },
      { id: "time", component: "DateTimeInput", label: "Time", value: at("/time"), enableTime: true, min: "09:00", max: "17:00" },
      { id: "when", component: "DateTimeInput", label: "Deploy at", value: at("/when"), enableDate: true, enableTime: true, max: "2026-12-31T23:59:00" },
      { id: "window", component: "DateRange", label: "Freeze window", value: at("/window"), min: "2026-12-01", max: "2027-01-31" },
    ],
    dataModel: { day: "2026-12-09", time: "10:30", when: "2026-12-12T09:30:00", window: { start: "2026-12-14", end: "2026-12-18" } },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const when = await canvas.findByLabelText("Deploy at");
    fireEvent.change(when, { target: { value: "2027-02-01T08:00" } });
    // React hears leaving a field as focusout.
    fireEvent.focusOut(when);
    await waitFor(() => expect(when).toHaveValue("2026-12-31T23:59"));
    const start = canvas.getByLabelText("Freeze window: Start");
    const end = canvas.getByLabelText("Freeze window: End");
    // The system picker offers each end only days on its side of the other.
    await expect(start).toHaveAttribute("max", "2026-12-18");
    await expect(end).toHaveAttribute("min", "2026-12-14");
    // Typed past the end anyway: kept, the end left alone, and the reversal said.
    fireEvent.change(start, { target: { value: "2026-12-20" } });
    await waitFor(() => expect(canvas.getByText("End is before Start.")).toBeInTheDocument());
    await expect(end).toHaveValue("2026-12-18");
    await expect(start).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(end, { target: { value: "2026-12-24" } });
    await waitFor(() => expect(canvas.queryByText("End is before Start.")).toBeNull());
    await expect(start).toHaveValue("2026-12-20");
  },
};

/** Clicking the Switch's words turns it off; a segment and a radio picked, and the arrows move the radio on. */
export const Choices: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText("Notify the channel"));
    await waitFor(() => expect(canvas.getByRole("switch", { name: "Notify the channel" })).toHaveAttribute("aria-checked", "false"));
    await userEvent.click(canvas.getByRole("radio", { name: "Canary" }));
    await waitFor(() => expect(canvas.getByRole("radio", { name: "Canary" })).toHaveAttribute("aria-checked", "true"));
    canvas.getByRole("radio", { name: "Medium" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    await waitFor(() => expect(canvas.getByRole("radio", { name: "Large" })).toHaveAttribute("aria-checked", "true"));
    await expect(canvas.getByRole("radio", { name: "Large" })).toHaveFocus();
  },
};

/**
 * A searchable Select, as wide as its trigger, left empty says its check;
 * filtered to one region and picked with Enter, the hint goes. A multiple
 * Select adds a reviewer.
 */
export const Selects: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const region = await canvas.findByRole("button", { name: "Region: Pick a region" });
    // Reached and left without a pick: now it says so.
    region.focus();
    await userEvent.tab();
    await expect(await canvas.findByText("Pick a region", { selector: "span[class*=hint]" })).toBeInTheDocument();
    await expect(region).toHaveAttribute("aria-invalid", "true");
    await userEvent.click(region);
    const page = within(document.body);
    const panel = (await page.findByRole("searchbox", { name: "Search: Region" })).parentElement!;
    await expect(panel.getBoundingClientRect().width).toBeGreaterThanOrEqual(Math.floor(region.getBoundingClientRect().width));
    await userEvent.type(await page.findByRole("searchbox", { name: "Search: Region" }), "tok");
    await waitFor(() => expect(page.getAllByRole("option").map((o) => o.textContent)).toEqual(["Tokyo"]));
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(canvas.getByRole("button", { name: "Region: Tokyo" })).toBeInTheDocument());
    await waitFor(() => expect(canvas.queryByText("Pick a region", { selector: "span[class*=hint]" })).toBeNull());
    await userEvent.click(canvas.getByRole("button", { name: "Reviewers: Sam" }));
    await userEvent.click(await page.findByRole("option", { name: "Kim" }));
    await waitFor(() => expect(canvas.getByRole("button", { name: "Reviewers: Sam, Kim" })).toBeInTheDocument());
  },
};

/** The stepper steps with the arrow keys and stops at its max; its minus button steps down. */
export const Stepper: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const box = await canvas.findByRole("spinbutton", { name: "Replicas" });
    await userEvent.click(box);
    await userEvent.keyboard("{ArrowUp}{ArrowUp}");
    await waitFor(() => expect(box).toHaveValue("5"));
    await userEvent.keyboard("{End}{ArrowUp}");
    await waitFor(() => expect(box).toHaveValue("10"));
    await userEvent.click(canvas.getByRole("button", { name: "Decrease Replicas" }));
    await waitFor(() => expect(box).toHaveValue("9"));
  },
};

/** A suggestion picked with the arrows and Enter, a free tag typed with a comma, a repeat ignored, and Backspace taking the last off. */
export const Tags: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const box = await canvas.findByRole("combobox", { name: "Labels" });
    const below = canvas.getByRole("slider", { name: "Latency budget (ms), low" });
    const before = below.getBoundingClientRect().top;
    await userEvent.click(box);
    await userEvent.type(box, "sec");
    // The suggestions float over what follows: nothing below moves.
    await expect(await canvas.findByRole("listbox", { name: "Labels" })).toBeVisible();
    await expect(below.getBoundingClientRect().top).toBe(before);
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await waitFor(() => expect(canvas.getByRole("button", { name: "Remove security" })).toBeInTheDocument());
    await userEvent.type(box, "flaky,");
    await waitFor(() => expect(canvas.getByRole("button", { name: "Remove flaky" })).toBeInTheDocument());
    await userEvent.type(box, "RELEASE{Enter}");
    await expect(canvas.getAllByRole("button", { name: /^Remove release$/i })).toHaveLength(1);
    await userEvent.clear(box);
    await userEvent.keyboard("{Backspace}");
    await waitFor(() => expect(canvas.queryByRole("button", { name: "Remove flaky" })).toBeNull());
  },
};

/**
 * Each handle snaps to the step, and the low one stops at the high one. The
 * handles are native range inputs, so the browser's own arrows, Page Up/Down,
 * Home and End move them; here they are set as the browser sets them.
 */
export const Range: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const low = await canvas.findByRole("slider", { name: "Latency budget (ms), low" });
    const high = canvas.getByRole("slider", { name: "Latency budget (ms), high" });
    fireEvent.change(low, { target: { value: "146" } });
    await waitFor(() => expect(low).toHaveValue("140"));
    fireEvent.change(low, { target: { value: "900" } });
    await waitFor(() => expect(low).toHaveValue("480"));
    fireEvent.change(high, { target: { value: "1000" } });
    await waitFor(() => expect(high).toHaveValue("1000"));
    await expect(low).toHaveValue("480");
  },
};

/** Code typed in the editor reaches the data model; Tab indents rather than leaving. */
export const Editors: Story = {
  args: {
    components: [
      { id: "root", component: "Column", children: ["query", "notes", "fixed"] },
      { id: "query", component: "CodeEditor", label: "Query", value: at("/query"), language: "sql", rows: 4 },
      { id: "notes", component: "MarkdownEditor", label: "Notes", value: at("/notes"), rows: 3, placeholder: "What changed" },
      { id: "fixed", component: "CodeEditor", label: "Read-only", value: "const answer = 42;", language: "typescript", rows: 2 },
    ],
    dataModel: { query: "select id, title\nfrom issues\nwhere state = 'open';", notes: "" },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const query = await canvas.findByRole("textbox", { name: "Query" });
    await userEvent.clear(query);
    await userEvent.type(query, "select 1;{Enter}{Tab}-- done");
    await waitFor(() => expect(query).toHaveValue("select 1;\n  -- done"));
    await expect(query).toHaveFocus();
    await userEvent.type(canvas.getByRole("textbox", { name: "Notes" }), "Shipped");
    await waitFor(() => expect(canvas.getByRole("textbox", { name: "Notes" })).toHaveValue("Shipped"));
    await expect(canvas.getByRole("textbox", { name: "Read-only" })).toHaveAttribute("readonly");
  },
};

/** Controls whose value is a literal, not bound: drawn inert, so nothing can be written. */
export const Unbound: Story = {
  args: {
    components: [
      { id: "root", component: "Column", children: ["on", "count", "mode"] },
      { id: "on", component: "Switch", label: "Fixed switch", value: true },
      { id: "count", component: "NumberStepper", label: "Fixed number", value: 4 },
      { id: "mode", component: "SegmentedControl", label: "Fixed view", value: "list", options: [{ label: "List", value: "list" }, { label: "Board", value: "board" }] },
    ],
    dataModel: {},
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("switch", { name: "Fixed switch" })).toBeDisabled();
    await expect(canvas.getByRole("spinbutton", { name: "Fixed number" })).toBeDisabled();
    await expect(canvas.getByRole("radio", { name: "Board" })).toBeDisabled();
  },
};

/** The data model as the surface printed it last. */
const printed = (canvasElement: HTMLElement) => JSON.parse(canvasElement.querySelector("[data-state=plugin-data]")!.textContent ?? "{}") as Record<string, unknown>;

/**
 * Keys sent back to back, faster than the data model redraws the controls:
 * each still starts from what the one before wrote. Every burst is one
 * keyboard call with no delay between keys (or one run of change events),
 * and the data model is checked after it.
 */
export const FastKeys: Story = {
  args: {
    components: [
      { id: "root", component: "Column", children: ["count", "labels", "size", "view", "reviewers", "budget", "window"] },
      { id: "count", component: "NumberStepper", label: "Count", value: at("/count"), min: 0, max: 100 },
      { id: "labels", component: "TagInput", label: "Labels", value: at("/labels"), suggestions: ["infra", "release", "security"] },
      { id: "size", component: "RadioGroup", label: "Size", value: at("/size"), options: [{ label: "Small", value: "s" }, { label: "Medium", value: "m" }, { label: "Large", value: "l" }] },
      { id: "view", component: "SegmentedControl", label: "View", value: at("/view"), options: [{ label: "List", value: "list" }, { label: "Board", value: "board" }, { label: "Chart", value: "chart" }] },
      { id: "reviewers", component: "Select", label: "Reviewers", value: at("/reviewers"), multiple: true, options: ["Sam", "Robin", "Alex", "Kim"].map((value) => ({ value })) },
      { id: "budget", component: "RangeSlider", label: "Budget", value: at("/budget"), min: 0, max: 1000, step: 20 },
      { id: "window", component: "DateRange", label: "Window", value: at("/window"), min: "2026-12-01", max: "2027-01-31" },
    ],
    dataModel: { count: 5, labels: ["a", "b", "c"], size: "s", view: "list", reviewers: [], budget: [400, 500], window: { start: "2026-12-10", end: "2026-12-12" } },
    showData: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(document.body);
    // No pause between keys: each key lands before the one before has redrawn anything.
    const user = userEvent.setup({ delay: null });
    const data = () => printed(canvasElement);

    // NumberStepper: three up, a page up (ten), one down.
    await user.click(await canvas.findByRole("spinbutton", { name: "Count" }));
    await user.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}{PageUp}{ArrowDown}");
    await waitFor(() => expect(data().count).toBe(17));

    // TagInput: two Backspaces take two tags; two typed tags both land; arrows then Enter take the second suggestion offered.
    await user.click(canvas.getByRole("combobox", { name: "Labels" }));
    await user.keyboard("{Backspace}{Backspace}");
    await waitFor(() => expect(data().labels).toEqual(["a"]));
    await user.keyboard("x{Enter}y,z{Enter}");
    await waitFor(() => expect(data().labels).toEqual(["a", "x", "y", "z"]));
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await waitFor(() => expect(data().labels).toEqual(["a", "x", "y", "z", "release"]));

    // RadioGroup and SegmentedControl: two arrows move two places.
    canvas.getByRole("radio", { name: "Small" }).focus();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    await waitFor(() => expect(data().size).toBe("l"));
    canvas.getByRole("radio", { name: "List" }).focus();
    await user.keyboard("{ArrowRight}{ArrowRight}");
    await waitFor(() => expect(data().view).toBe("chart"));

    // A multiple Select: three options toggled with Enter and the arrows, none lost.
    await user.click(canvas.getByRole("button", { name: "Reviewers: Choose…" }));
    // Opened from the keyboard's point of view: the first option takes focus by itself.
    await waitFor(() => expect(page.getByRole("option", { name: "Sam" })).toHaveFocus());
    await user.keyboard("{Enter}{ArrowDown}{Enter}{ArrowDown}{ArrowDown}{Enter}");
    await waitFor(() => expect(data().reviewers).toEqual(["Sam", "Robin", "Kim"]));
    await user.keyboard("{Escape}");

    // RangeSlider: the low handle pushed past the high one in one run never crosses it, and the high one still moves.
    const low = canvas.getByRole("slider", { name: "Budget, low" });
    const high = canvas.getByRole("slider", { name: "Budget, high" });
    for (const v of ["460", "500", "540", "600"]) fireEvent.change(low, { target: { value: v } });
    for (const v of ["520", "540"]) fireEvent.change(high, { target: { value: v } });
    await waitFor(() => expect(data().budget).toEqual([500, 540]));
    await expect(low).toHaveValue("500");

    // DateRange: both ends set back to back; the second does not put the first back.
    fireEvent.change(canvas.getByLabelText("Window: Start"), { target: { value: "2026-12-05" } });
    fireEvent.change(canvas.getByLabelText("Window: End"), { target: { value: "2026-12-20" } });
    await waitFor(() => expect(data().window).toEqual({ start: "2026-12-05", end: "2026-12-20" }));
  },
};
