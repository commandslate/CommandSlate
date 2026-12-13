import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { FORM_COMPONENTS, FORM_DATA, PluginSurface } from "../../../../.storybook/samples/plugins.tsx";

const required = (path: string, message: string) => [{ condition: { "@call": "required", args: { value: { "@path": path } } }, message }];

/**
 * The deck catalog's controls (Button, CheckBox, TextField, ChoicePicker,
 * Slider) on a strict deck-catalog surface. What is typed or ticked writes
 * the data model, printed under the surface and logged as `plugin data`; a
 * Button's event is logged as `plugin action`.
 */
const meta = {
  title: "Plugins/Inputs",
  component: PluginSurface,
  args: { components: FORM_COMPONENTS, dataModel: FORM_DATA, showData: true },
  argTypes: {
    components: { control: "object", description: "The A2UI v1.0 component list; exactly one has the id root." },
    dataModel: { control: "object", description: "What the controls are bound to and write." },
  },
  parameters: { layout: "centered" },
} satisfies Meta<typeof PluginSurface>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every control in one form. File the bug waits on a title. */
export const Form: Story = {};

/** Typing a title passes the check: its hint goes and File the bug wakes; the data model holds the words. */
export const Filled: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(await canvas.findByRole("textbox", { name: "Title" }), "Sign-in loops on Safari");
    await userEvent.click(canvas.getByRole("radio", { name: "Critical" }));
    await userEvent.click(canvas.getByRole("button", { name: "security" }));
    await waitFor(() => expect(canvas.getByRole("button", { name: "File the bug" })).toBeEnabled());
  },
};

/** Each TextField variant: short, long, number (only a sign, digits and a point get in) and obscured. */
export const TextFields: Story = {
  args: {
    components: [
      { id: "root", component: "Column", children: ["short", "long", "number", "secret", "checked"] },
      { id: "short", component: "TextField", label: "Branch", value: { "@path": "/branch" }, placeholder: "feature/..." },
      { id: "long", component: "TextField", label: "Notes", value: { "@path": "/notes" }, variant: "longText" },
      { id: "number", component: "TextField", label: "Retries", value: { "@path": "/retries" }, variant: "number" },
      { id: "secret", component: "TextField", label: "Token", value: { "@path": "/token" }, variant: "obscured" },
      { id: "checked", component: "TextField", label: "Ticket", value: { "@path": "/ticket" }, "@checks": required("/ticket", "Name the ticket") },
    ],
    dataModel: { branch: "feature/rate-limits", notes: "Freeze on Thursday.\nTag on Friday.", retries: "3", token: "sample-token", ticket: "" },
  },
};

/** Letters typed into a number field are dropped. */
export const NumberFieldRefusesLetters: Story = {
  args: TextFields.args,
  play: async ({ canvasElement }) => {
    const field = await within(canvasElement).findByRole("textbox", { name: "Retries" });
    await userEvent.type(field, "x5");
    await waitFor(() => expect(field).toHaveValue("35"));
  },
};

/** The ChoicePicker's styles: radios, checkboxes, and chips (`filterable` is ignored). */
export const ChoicePickers: Story = {
  args: {
    components: [
      { id: "root", component: "Column", children: ["one", "many", "chips"] },
      {
        id: "one",
        component: "ChoicePicker",
        label: "Environment",
        variant: "mutuallyExclusive",
        options: ["staging", "production"].map((value) => ({ label: value, value })),
        value: { "@path": "/env" },
      },
      {
        id: "many",
        component: "ChoicePicker",
        label: "Notify",
        variant: "multipleSelection",
        options: ["Sam", "Robin", "Alex"].map((value) => ({ label: value, value })),
        value: { "@path": "/notify" },
      },
      {
        id: "chips",
        component: "ChoicePicker",
        label: "Labels",
        variant: "multipleSelection",
        displayStyle: "chips",
        filterable: true,
        options: ["regression", "performance", "accessibility", "security", "docs", "infra", "billing"].map((value) => ({ label: value, value })),
        value: { "@path": "/labels" },
      },
    ],
    dataModel: { env: ["staging"], notify: ["Sam", "Alex"], labels: ["docs"] },
  },
};

/** A chip pressed and one let go, with no filter box; the data model below follows. */
export const ChipsPicked: Story = {
  args: { ...ChoicePickers.args, showData: true },
  play: async ({ canvasElement }) => {
    const group = within(await within(canvasElement).findByRole("group", { name: "Labels" }));
    await expect(group.queryByRole("textbox")).toBeNull();
    await userEvent.click(group.getByRole("button", { name: "security" }));
    await userEvent.click(group.getByRole("button", { name: "docs" }));
    await waitFor(() => expect(group.getByRole("button", { name: "security" })).toHaveAttribute("aria-pressed", "true"));
    await expect(group.getByRole("button", { name: "docs" })).toHaveAttribute("aria-pressed", "false");
  },
};

/** CheckBoxes bound to a list, one ticked. */
export const CheckBoxes: Story = {
  args: {
    components: [
      { id: "root", component: "Column", children: { path: "/steps", componentId: "step" } },
      { id: "step", component: "CheckBox", label: { "@path": "label" }, value: { "@path": "done" } },
    ],
    dataModel: { steps: [{ label: "Run the migrations", done: true }, { label: "Warm the cache", done: false }, { label: "Flip the flag", done: false }] },
  },
};

/** Sliders: ten steps, a fine one, and a value past its max held to the max. */
export const Sliders: Story = {
  args: {
    components: [
      { id: "root", component: "Column", children: ["stepped", "fine", "held"] },
      { id: "stepped", component: "Slider", label: "Confidence", value: { "@path": "/confidence" }, min: 0, max: 10, steps: 10 },
      { id: "fine", component: "Slider", label: "Sample rate", value: { "@path": "/rate" }, min: 0, max: 1 },
      { id: "held", component: "Slider", label: "Workers", value: { "@path": "/workers" }, max: 8 },
    ],
    dataModel: { confidence: 6, rate: 0.25, workers: 12 },
  },
};

/** At 380px: a long label goes on its own line over the track and value, whole and named; a short one keeps its column beside the track. */
export const SlidersNarrow: Story = {
  decorators: [(Story) => <div style={{ width: 380 }}>{Story()}</div>],
  args: {
    components: [
      { id: "root", component: "Column", children: ["long", "short"] },
      { id: "long", component: "Slider", label: "Share of nightly runs sampled for flaky-test triage", value: { "@path": "/share" }, min: 0, max: 100 },
      { id: "short", component: "Slider", label: "Workers", value: { "@path": "/workers" }, max: 8 },
    ],
    dataModel: { share: 40, workers: 3 },
    showData: false,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const long = await canvas.findByRole("slider", { name: "Share of nightly runs sampled for flaky-test triage" });
    const words = canvas.getByText("Share of nightly runs sampled for flaky-test triage");
    const box = (el: Element) => el.getBoundingClientRect();
    // Its own line: wholly above the track, on one line, not squeezed into a column of broken words.
    await expect(box(words).bottom).toBeLessThanOrEqual(box(long).top);
    await expect(box(words).height).toBeLessThan(parseFloat(getComputedStyle(words).lineHeight) * 1.5);
    // The track and the value under it take the full width.
    await expect(box(long).width).toBeGreaterThan(300);
    // A short label stays beside its track.
    const short = canvas.getByRole("slider", { name: "Workers" });
    const shortWords = canvas.getByText("Workers");
    await expect(box(shortWords).right).toBeLessThanOrEqual(box(short).left);
    await expect(Math.abs(box(shortWords).top + box(shortWords).height / 2 - (box(short).top + box(short).height / 2))).toBeLessThan(4);
  },
};

/** Buttons in each variant; the last waits on a check and says why on hover. */
export const Buttons: Story = {
  args: {
    components: [
      { id: "root", component: "Row", children: ["plain", "primary", "borderless", "held"], align: "center" },
      { id: "plain", component: "Button", child: "plain_label", action: { event: { name: "refresh", userMessage: "Refresh the list" } } },
      { id: "plain_label", component: "Text", text: "Refresh" },
      { id: "primary", component: "Button", variant: "primary", child: "primary_label", action: { event: { name: "deploy", userMessage: "Deploy to staging" } } },
      { id: "primary_label", component: "Text", text: "Deploy" },
      { id: "borderless", component: "Button", variant: "borderless", child: "borderless_label", action: { functionCall: { "@call": "copyText", args: { text: "feature/rate-limits" } } } },
      { id: "borderless_label", component: "Text", text: "Copy branch" },
      {
        id: "held",
        component: "Button",
        child: "held_label",
        action: { event: { name: "ship", userMessage: "Ship it" } },
        "@checks": required("/approver", "Needs an approver first"),
      },
      { id: "held_label", component: "Text", text: "Ship" },
    ],
    dataModel: { approver: "" },
  },
};

/** Pressing a Button with an event logs the action the thread would get. */
export const ButtonPressed: Story = {
  args: Buttons.args,
  play: async ({ canvasElement }) => {
    await userEvent.click(await within(canvasElement).findByRole("button", { name: "Refresh" }));
  },
};
