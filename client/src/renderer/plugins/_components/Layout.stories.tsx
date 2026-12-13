import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";

import { LAYOUT_COMPONENTS, LAYOUT_DATA, PluginSurface } from "../../../../.storybook/samples/plugins.tsx";

const label = (id: string, text: string) => ({ id, component: "Text", text });

/**
 * The deck catalog's layout components (Row, Column, List, Card, Tabs,
 * Modal) on a strict deck-catalog surface. A Row shrinks its children to
 * the deck's narrowest group rather than overflowing it.
 */
const meta = {
  title: "Plugins/Layout",
  component: PluginSurface,
  args: { components: LAYOUT_COMPONENTS, dataModel: LAYOUT_DATA },
  argTypes: {
    components: { control: "object", description: "The A2UI v1.0 component list; exactly one has the id root." },
    dataModel: { control: "object", description: "The lists the templates repeat over." },
  },
  parameters: { layout: "centered" },
} satisfies Meta<typeof PluginSurface>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A sprint board: Tabs over Cards in a Row, each holding a List repeated from the data model. */
export const Board: Story = {};

/** The People tab: a horizontal List that scrolls across. */
export const HorizontalList: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("tab", { name: "People" }));
  },
};

/** The Notes tab: a Row split by a vertical Divider, and a Modal's trigger. */
export const NotesTab: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("tab", { name: "Notes" }));
  },
};

/** The Modal open: its content in a dialog over the window. */
export const ModalOpen: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("tab", { name: "Notes" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Show the plan" }));
    await expect(await within(document.body).findByText("Freeze on Thursday at noon, tag on Friday, and post the notes once the tag builds.")).toBeVisible();
  },
};

/** Each justify a Row takes. */
export const RowJustify: Story = {
  args: {
    width: 420,
    components: [
      { id: "root", component: "Column", children: ["start", "center", "end", "between", "around", "evenly"] },
      ...["start", "center", "end", "spaceBetween", "spaceAround", "spaceEvenly"].flatMap((justify, i) => {
        const id = ["start", "center", "end", "between", "around", "evenly"][i]!;
        return [
          { id, component: "Card", child: `${id}_row` },
          { id: `${id}_row`, component: "Row", justify, children: [`${id}_a`, `${id}_b`] },
          label(`${id}_a`, justify),
          label(`${id}_b`, "B"),
        ];
      }),
    ],
    dataModel: {},
  },
};

/** Weights share a Row: one, two and one. */
export const RowWeights: Story = {
  args: {
    components: [
      { id: "root", component: "Row", children: ["a", "b", "c"] },
      { id: "a", component: "Card", child: "a_text", weight: 1 },
      label("a_text", "1"),
      { id: "b", component: "Card", child: "b_text", weight: 2 },
      label("b_text", "2"),
      { id: "c", component: "Card", child: "c_text", weight: 1 },
      label("c_text", "1"),
    ],
    dataModel: {},
  },
};

/** A Row of many children in a narrow deck shrinks them rather than spilling over. */
export const NarrowRow: Story = {
  args: {
    width: 220,
    components: [
      { id: "root", component: "Row", children: ["a", "b", "c", "d"] },
      ...["Changelog", "Safari", "Rate limit", "Tag"].map((text, i) => ({ id: ["a", "b", "c", "d"][i]!, component: "Badge", text })),
    ],
    dataModel: {},
  },
};

/** Cards nested in a Column with align stretch. */
export const Cards: Story = {
  args: {
    components: [
      { id: "root", component: "Column", align: "stretch", children: { path: "/repos", componentId: "repo" } },
      { id: "repo", component: "Card", child: "repo_col" },
      { id: "repo_col", component: "Column", children: ["repo_name", "repo_state"] },
      { id: "repo_name", component: "Text", text: { "@path": "name" } },
      { id: "repo_state", component: "Text", variant: "caption", text: { "@path": "state" } },
    ],
    dataModel: { repos: [{ name: "acme-api", state: "48 of 48 checks pass" }, { name: "acme-web", state: "61 of 63 checks pass" }, { name: "acme-docs", state: "No checks" }] },
  },
};

/** Tabs with no tabs: the strict surface refuses the layout and says where. */
export const NoTabs: Story = {
  args: { components: [{ id: "root", component: "Column", children: ["tabs", "after"] }, { id: "tabs", component: "Tabs", tabs: [] }, label("after", "Nothing above this line.")], dataModel: {} },
};
