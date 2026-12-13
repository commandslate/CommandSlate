import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor } from "storybook/test";

import { DASHBOARD_COMPONENTS, DASHBOARD_DATA, PluginSurface } from "../../../../.storybook/samples/plugins.tsx";

/**
 * The deck catalog's display components (Text, Icon, Divider, Badge, Stat,
 * Progress) as an agent lays them out, each drawn on a strict deck-catalog
 * surface. Edit `components` and `dataModel` in Controls to try a layout.
 */
const meta = {
  title: "Plugins/Content",
  component: PluginSurface,
  args: { components: DASHBOARD_COMPONENTS, dataModel: DASHBOARD_DATA },
  argTypes: {
    components: { control: "object", description: "The A2UI v1.0 component list; exactly one has the id root." },
    dataModel: { control: "object", description: "What bindings such as {\"@path\": \"/open\"} read." },
  },
  parameters: { layout: "centered" },
} satisfies Meta<typeof PluginSurface>;

export default meta;
type Story = StoryObj<typeof meta>;

/** All of them together: a release dashboard, bound to its data model. */
export const Dashboard: Story = {};

/** Text is Markdown: headings, emphasis, lists, tables and code; a link and HTML stay text. */
export const Text: Story = {
  args: {
    components: [
      { id: "root", component: "Column", children: ["heading", "body", "caption"] },
      { id: "heading", component: "Text", text: "## Retry on timeout" },
      {
        id: "body",
        component: "Text",
        text: [
          "The client retries **three** times, waiting *longer* each time.",
          "",
          "- `429` waits for `Retry-After`",
          "- `503` backs off from 200 ms",
          "",
          "```ts",
          "await retry(() => fetch(url), { times: 3 });",
          "```",
          "",
          "| Status | Wait |",
          "| --- | --- |",
          "| 429 | Retry-After |",
          "| 503 | 200 ms, doubling |",
          "",
          "See [the runbook](https://example.com/runbook) and <i>this</i>.",
        ].join("\n"),
      },
      { id: "caption", component: "Text", variant: "caption", text: "Written by the agent from the diff." },
    ],
    dataModel: {},
  },
};

/** A long unbroken line wraps inside the deck's narrowest group. */
export const LongText: Story = {
  args: {
    width: 240,
    components: [{ id: "root", component: "Text", text: `**${"supercalifragilistic".repeat(6)}** and a long sentence that wraps across several lines of the narrow deck.` }],
    dataModel: {},
  },
};

/** Named icons, and one drawn from SVG path data. */
export const Icons: Story = {
  args: {
    components: [
      { id: "root", component: "Row", children: ["i1", "i2", "i3", "i4", "i5", "i6", "i7", "i8", "drawn"], align: "center" },
      ...["check", "warning", "error", "info", "mail", "folder", "refresh", "settings"].map((name, i) => ({ id: `i${i + 1}`, component: "Icon", name })),
      { id: "drawn", component: "Icon", name: { svgPath: "M4 12h16M12 4v16" } },
    ],
    dataModel: {},
  },
};

/** A name outside the basic Icon list: the strict surface refuses the layout rather than guessing. */
export const UnknownIcon: Story = {
  args: { components: [{ id: "root", component: "Icon", name: "rocketShip" }], dataModel: {} },
};

/** A horizontal rule between two lines, and a vertical one between two halves of a Row. */
export const Dividers: Story = {
  args: {
    components: [
      { id: "root", component: "Column", children: ["above", "rule", "below", "halves"] },
      { id: "above", component: "Text", text: "Above the rule" },
      { id: "rule", component: "Divider" },
      { id: "below", component: "Text", text: "Below the rule" },
      { id: "halves", component: "Row", children: ["left", "upright", "right"], align: "stretch" },
      { id: "left", component: "Text", text: "Left", weight: 1 },
      { id: "upright", component: "Divider", axis: "vertical" },
      { id: "right", component: "Text", text: "Right", weight: 1 },
    ],
    dataModel: {},
  },
};

/** A Badge in each tone; the first reads its text from the data model. */
export const Badges: Story = {
  args: {
    components: [
      { id: "root", component: "Row", children: ["neutral", "info", "success", "warning", "danger"], align: "center" },
      { id: "neutral", component: "Badge", text: { "@path": "/label" } },
      { id: "info", component: "Badge", text: "Info", tone: "info" },
      { id: "success", component: "Badge", text: "Passing", tone: "success" },
      { id: "warning", component: "Badge", text: "Flaky", tone: "warning" },
      { id: "danger", component: "Badge", text: "Failing", tone: "danger" },
    ],
    dataModel: { label: "Neutral" },
  },
};

/**
 * The [count] badges in [canvas] once drawn, each with whether its text is cut
 * short, its height, and whether it spills past the right of its Row.
 */
const badgesIn = async (canvas: HTMLElement, count: number) => {
  await waitFor(() => expect(canvas.querySelectorAll("[data-badge]")).toHaveLength(count));
  return [...canvas.querySelectorAll<HTMLElement>("[data-badge]")].map((b) => {
    const box = b.getBoundingClientRect();
    const row = b.parentElement!.parentElement!.getBoundingClientRect();
    // Against an unshrunk copy, to the subpixel: scrollWidth rounds away the sliver that is enough for an ellipsis.
    const copy = b.cloneNode(true) as HTMLElement;
    copy.style.cssText = "position: absolute; visibility: hidden; width: max-content; min-width: 0; max-width: none";
    b.parentElement!.appendChild(copy);
    const natural = copy.getBoundingClientRect().width;
    copy.remove();
    return { text: b.textContent, cut: box.width < natural - 0.05, height: box.height, spills: box.right > row.right + 0.5 };
  });
};

/**
 * One long badge and three short ones in a narrow Row: each is one line and
 * one height, the short ones keep their words whole, and only the long one
 * gives way, with an ellipsis and its full text as a tooltip on hover.
 */
export const BadgeRow: Story = {
  args: {
    width: 300,
    components: [
      { id: "root", component: "Row", children: ["state", "long", "tracker", "who"], align: "center" },
      { id: "state", component: "Badge", text: "Filed · COM-235", tone: "success" },
      { id: "long", component: "Badge", text: "In thread: Ticket card badges break mid-word and repeat the title", tone: "info" },
      { id: "tracker", component: "Badge", text: "Linear" },
      { id: "who", component: "Badge", text: "Bob" },
    ],
    dataModel: {},
  },
  play: async ({ canvasElement }) => {
    const badges = await badgesIn(canvasElement, 4);
    await expect(badges.map((b) => b.cut)).toEqual([false, true, false, false]);
    await expect(badges.some((b) => b.spills)).toBe(false);
    await expect(new Set(badges.map((b) => b.height)).size).toBe(1);
    const long = canvasElement.querySelectorAll<HTMLElement>("[data-badge]")[1]!;
    await userEvent.hover(long);
    await expect(long.title).toBe("In thread: Ticket card badges break mid-word and repeat the title");
    await userEvent.hover(canvasElement.querySelectorAll<HTMLElement>("[data-badge]")[2]!);
    await expect(canvasElement.querySelectorAll<HTMLElement>("[data-badge]")[2]!.hasAttribute("title")).toBe(false);
  },
};

/**
 * The Issues plugin's filed-ticket card in a teammate's chat at its narrowest:
 * one badge says who builds it, and the title is its own line, once. Its
 * Action buttons are left out: they are a card's, not the deck catalog's.
 */
export const FiledTicketCard: Story = {
  args: {
    width: 300,
    components: [
      { id: "root", component: "Column", children: ["head_row", "title"] },
      { id: "head_row", component: "Row", children: ["b_state", "b_tracker", "b_thread"], align: "center" },
      { id: "b_state", component: "Badge", text: "Filed · COM-235", tone: "success" },
      { id: "b_tracker", component: "Badge", text: "Linear" },
      { id: "b_thread", component: "Badge", text: "Bob is building", tone: "info" },
      { id: "title", component: "Text", text: "**Ticket card: badges break mid-word and the thread badge repeats the title**" },
    ],
    dataModel: {},
  },
  play: async ({ canvasElement }) => {
    const badges = await badgesIn(canvasElement, 3);
    await expect(badges.map((b) => b.text)).toEqual(["Filed · COM-235", "Linear", "Bob is building"]);
    await expect(badges.map((b) => b.cut)).toEqual([false, false, false]);
    await expect(badges.some((b) => b.spills)).toBe(false);
    await expect(new Set(badges.map((b) => b.height)).size).toBe(1);
  },
};

/** Stats with and without a caption, in each tone, sharing a Row. */
export const Stats: Story = {
  args: {
    width: 460,
    components: [
      { id: "root", component: "Row", children: ["a", "b", "c", "d"] },
      { id: "a", component: "Stat", label: "Open PRs", value: { "@path": "/open" }, caption: "3 waiting on review" },
      { id: "b", component: "Stat", label: "Failing", value: "2", tone: "danger" },
      { id: "c", component: "Stat", label: "p95", value: "182 ms", caption: "was 240 ms", tone: "success" },
      { id: "d", component: "Stat", label: "Flaky", value: "4", tone: "warning" },
    ],
    dataModel: { open: "7" },
  },
};

/** Progress at empty, part and full, a value past 1 held to full, and one with no label. */
export const Progress: Story = {
  args: {
    components: [
      { id: "root", component: "Column", children: ["empty", "part", "full", "over", "bare"] },
      { id: "empty", component: "Progress", value: 0, label: "Not started" },
      { id: "part", component: "Progress", value: { "@path": "/built" }, label: "Build" },
      { id: "full", component: "Progress", value: 1, label: "Tests" },
      { id: "over", component: "Progress", value: 1.4, label: "Past full" },
      { id: "bare", component: "Progress", value: 0.3 },
    ],
    dataModel: { built: 0.64 },
  },
};

/** A component the deck catalog does not declare: the strict surface refuses the layout and says where. */
export const RefusedComponent: Story = {
  args: { components: [{ id: "root", component: "Chart", series: [1, 2, 3] }], dataModel: {} },
};
