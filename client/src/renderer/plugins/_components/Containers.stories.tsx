import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { PluginSurface } from "../../../../.storybook/samples/plugins.tsx";

type Component = Record<string, unknown>;

const text = (id: string, value: unknown, more: Component = {}): Component => ({ id, component: "Text", text: value, ...more });
const at = (path: string) => ({ "@path": path });
const event = (name: string, userMessage: string) => ({ event: { name, userMessage } });

/**
 * Keys sent back to back with nothing awaited between them, faster than a
 * redraw: a handler that reads state from the last render loses all but one.
 */
const burst = (keys: string) => userEvent.setup({ delay: null }).keyboard(keys);

/**
 * The deck catalog's interactive containers on a strict deck-catalog
 * surface, each over the app's own controls: Accordion, Menu, Popover,
 * Tooltip, Stepper, Splitter and Hotkey. The data model is printed under the
 * surface, so what a Stepper or Splitter writes shows there.
 */
const meta = {
  title: "Plugins/Containers",
  component: PluginSurface,
  args: { components: [], dataModel: {}, showData: true },
  parameters: { layout: "centered" },
} satisfies Meta<typeof PluginSurface>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Settings folded under their titles; the keyboard opens them and walks between them. */
export const Accordion: Story = {
  args: {
    components: [
      {
        id: "root",
        component: "Accordion",
        items: [
          { title: "Notifications", child: "s_notify", open: true },
          { title: "Retries", child: "s_retry" },
          { title: "Advanced", child: "s_adv" },
        ],
      },
      { id: "s_notify", component: "CheckBox", label: "Tell me when a deploy fails", value: at("/notify") },
      { id: "s_retry", component: "Slider", label: "Retries", value: at("/retries"), min: 0, max: 5 },
      text("s_adv", "Nothing to change here yet."),
    ],
    dataModel: { notify: true, retries: 2 },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // The surface is built after the first paint, as a panel's is.
    const notifications = await canvas.findByRole("button", { name: "Notifications" });
    await expect(notifications).toHaveAttribute("aria-expanded", "true");
    notifications.focus();
    await userEvent.keyboard("{ArrowDown}");
    const retries = canvas.getByRole("button", { name: "Retries" });
    await expect(retries).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect(retries).toHaveAttribute("aria-expanded", "true");
    // One at a time: opening Retries folded Notifications.
    await expect(notifications).toHaveAttribute("aria-expanded", "false");
    await expect(canvas.getByRole("slider", { name: "Retries" })).toBeInTheDocument();
    // Faster than a redraw: down twice and up once lands on Retries; three presses there fold, unfold, fold.
    notifications.focus();
    await burst("{ArrowDown}{ArrowDown}{ArrowUp}{Enter}{Enter}{Enter}");
    await expect(retries).toHaveFocus();
    await waitFor(() => expect(retries).toHaveAttribute("aria-expanded", "false"));
    await expect(notifications).toHaveAttribute("aria-expanded", "false");
  },
};

/** A row's "More" menu: the keyboard opens it, lands on its first row and walks the rows. */
export const Menu: Story = {
  args: {
    components: [
      { id: "root", component: "Row", children: ["title", "more"], justify: "spaceBetween", align: "center" },
      text("title", "Rate limit the public API"),
      {
        id: "more",
        component: "Menu",
        label: "More",
        variant: "borderless",
        items: [
          { label: "Copy the link", action: { functionCall: { "@call": "copyText", args: { text: "https://git.example.com/acme/acme-api/pull/412" } } } },
          { label: "Ask for a review", action: event("review", "Ask for a review of #412") },
          { label: "Close the PR", danger: true, action: event("close", "Close #412") },
        ],
      },
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    const more = await canvas.findByRole("button", { name: "More" });
    more.focus();
    await userEvent.keyboard("{Enter}");
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(page.getByRole("menuitem", { name: "Copy the link" })).toHaveFocus());
    await userEvent.keyboard("{ArrowDown}");
    await expect(page.getByRole("menuitem", { name: "Ask for a review" })).toHaveFocus();
    await userEvent.keyboard("{End}");
    await expect(page.getByRole("menuitem", { name: "Close the PR" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(page.queryByRole("menu")).not.toBeInTheDocument());
    await waitFor(() => expect(more).toHaveFocus());
    // Opened and walked in one go, before the menu is even drawn: the two downs wait for it and land on the third row.
    await burst("{Enter}{ArrowDown}{ArrowDown}");
    await waitFor(() => expect(page.getByRole("menuitem", { name: "Close the PR" })).toHaveFocus());
    // Past the end wraps to the first; typing jumps to the row it starts.
    await burst("{ArrowDown}{End}{ArrowDown}a");
    await expect(page.getByRole("menuitem", { name: "Ask for a review" })).toHaveFocus();
    await burst("{Home}cl");
    await expect(page.getByRole("menuitem", { name: "Close the PR" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(page.queryByRole("menu")).not.toBeInTheDocument());
  },
};

/** Filters in a panel beside their button; what is typed there goes into the data model. */
export const Popover: Story = {
  args: {
    components: [
      { id: "root", component: "Popover", label: "Filters", content: "filters" },
      { id: "filters", component: "Column", children: ["author", "drafts"] },
      { id: "author", component: "TextField", label: "Author", value: at("/author") },
      { id: "drafts", component: "CheckBox", label: "Include drafts", value: at("/drafts") },
    ],
    dataModel: { author: "", drafts: false },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    await userEvent.click(await canvas.findByRole("button", { name: "Filters" }));
    const author = await page.findByRole("textbox", { name: "Author" });
    await waitFor(() => expect(author).toHaveFocus());
    await userEvent.type(author, "sam");
    await waitFor(() => expect(canvasElement.querySelector("[data-state=plugin-data]")?.textContent).toContain('"author": "sam"'));
    // Tab stays inside the panel, however fast: on twice and back twice is where it started.
    await burst("{Tab}{Tab}{Shift>}{Tab}{Tab}{/Shift}");
    await expect(author).toHaveFocus();
    await burst("{Tab}{Tab}{Tab}{Tab}{Tab}");
    const doc = canvasElement.ownerDocument;
    await expect(doc.querySelector("[data-plugin-popover]")?.contains(doc.activeElement)).toBe(true);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(page.queryByRole("textbox", { name: "Author" })).not.toBeInTheDocument());
  },
};

/** An icon explained by the app's own tooltip, on pointing at it or focusing what it holds. */
export const Tooltip: Story = {
  args: {
    components: [
      { id: "root", component: "Row", children: ["figure", "why"], align: "center" },
      { id: "figure", component: "Stat", label: "p95 latency", value: "412 ms", tone: "warning" },
      { id: "why", component: "Tooltip", text: "Up from 280 ms since Tuesday's deploy", child: "why_icon" },
      { id: "why_icon", component: "Icon", name: "info" },
    ],
    showData: false,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    await canvas.findByText("412 ms");
    // Tab reaches the icon, which has no control of its own; the tooltip comes after the app's rest.
    await userEvent.tab();
    const trigger = canvasElement.ownerDocument.activeElement as HTMLElement;
    await expect(trigger).toHaveAttribute("tabindex", "0");
    const tip = await page.findByRole("tooltip");
    // Hidden for the frame ui/Tooltip takes to measure and place it.
    await waitFor(() => expect(tip).toBeVisible());
    await expect(tip).toHaveTextContent("Up from 280 ms since Tuesday's deploy");
    await expect(trigger).toHaveAttribute("aria-describedby", tip.id);
    // It clears the row the icon sits in, so it never covers the value it explains, with the app tooltip's gap.
    const value = canvas.getByText("412 ms").getBoundingClientRect();
    const bubble = tip.getBoundingClientRect();
    await expect(bubble.top >= value.bottom + 4 || bubble.bottom <= value.top - 4).toBe(true);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(page.queryByRole("tooltip")).toBeNull());
  },
};

/** A release in three steps: Next writes the step into the data model, and Finish sends the action. */
export const Stepper: Story = {
  args: {
    components: [
      {
        id: "root",
        component: "Stepper",
        value: at("/step"),
        finishLabel: "Tag it",
        action: event("tag", "Tag the release"),
        steps: [
          { title: "Version", child: "s_version" },
          { title: "Notes", child: "s_notes" },
          { title: "Check", child: "s_check" },
        ],
      },
      { id: "s_version", component: "TextField", label: "Version", value: at("/version") },
      { id: "s_notes", component: "TextField", label: "Notes", variant: "longText", value: at("/notes") },
      { id: "s_check", component: "Text", text: { "@call": "formatString", args: { value: "Tag **${/version}** with the notes above." } } },
    ],
    dataModel: { step: 0, version: "1.4.0", notes: "" },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const back = await canvas.findByRole("button", { name: "Back" });
    await expect(back).toBeDisabled();
    const top = back.getBoundingClientRect().top;
    await userEvent.click(canvas.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(canvas.getByText("Step 2 of 3: Notes")).toBeInTheDocument());
    await expect(canvasElement.querySelector("[data-state=plugin-data]")?.textContent).toContain('"step": 1');
    // The longer Notes step does not push Back and Next down, and Version is marked done.
    await expect(back.getBoundingClientRect().top).toBe(top);
    await expect(canvas.getByRole("button", { name: "Version, done" })).toBeEnabled();
    await userEvent.click(canvas.getByRole("button", { name: "Next" }));
    await expect(canvas.getByRole("button", { name: "Tag it" })).toBeEnabled();
    // A step already passed goes back with a click on its title.
    await userEvent.click(canvas.getByRole("button", { name: /Version/ }));
    await waitFor(() => expect(canvas.getByRole("textbox", { name: "Version" })).toBeInTheDocument());
    // Next twice faster than a redraw goes two steps, not one; a third on the last step stays there.
    canvas.getByRole("button", { name: "Next" }).focus();
    await burst("{Enter}{Enter}{Enter}");
    await waitFor(() => expect(canvasElement.querySelector("[data-state=plugin-data]")?.textContent).toContain('"step": 2'));
    await expect(canvas.getByRole("button", { name: "Tag it" })).toBeInTheDocument();
    // And Back twice, two steps back.
    back.focus();
    await burst("{Enter}{Enter}");
    await waitFor(() => expect(canvasElement.querySelector("[data-state=plugin-data]")?.textContent).toContain('"step": 0'));
  },
};

/** Notes and their preview side by side; the arrow keys move the seam, and the share is written back. */
export const Splitter: Story = {
  args: {
    components: [
      { id: "root", component: "Splitter", first: "notes", second: "preview", value: at("/split"), label: "Notes and preview" },
      { id: "notes", component: "TextField", label: "Notes", variant: "longText", value: at("/notes") },
      text("preview", at("/notes")),
    ],
    dataModel: { split: 0.5, notes: "**Fixed** the deck width." },
    width: 480,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const seam = await canvas.findByRole("separator", { name: "Notes and preview" });
    await expect(seam).toHaveAttribute("aria-valuenow", "50");
    seam.focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    await waitFor(() => expect(Number(seam.getAttribute("aria-valuenow"))).toBeGreaterThan(50));
    await expect(canvasElement.querySelector("[data-state=plugin-data]")?.textContent).not.toContain('"split": 0.5,');
    // Pushed all the way left, the notes pane keeps MIN_PANE_PX (120px), not a sliver.
    await userEvent.keyboard("{ArrowLeft>30/}");
    const first = seam.previousElementSibling as HTMLElement;
    await waitFor(() => expect(Math.round(first.getBoundingClientRect().width)).toBe(120));
    await expect(Number(seam.getAttribute("aria-valuenow"))).toBe(Number(seam.getAttribute("aria-valuemin")));
    // Faster than a redraw: End, Home, then three steps of 16px, each from where the last one left it.
    const size = (seam.parentElement as HTMLElement).clientWidth;
    const round = (n: number) => Math.round(n * 1000) / 1000;
    let expected = round(120 / size);
    for (let i = 0; i < 3; i++) expected = round(expected + 16 / size);
    await burst("{End}{Home}{ArrowRight}{ArrowRight}{ArrowRight}");
    await waitFor(() => expect(canvasElement.querySelector("[data-state=plugin-data]")?.textContent).toContain(`"split": ${expected},`));
    await expect(seam).toHaveAttribute("aria-valuenow", String(Math.round(expected * 100)));
    // End alone: the far limit, 120px from the right.
    await burst("{End}");
    await waitFor(() => expect(canvasElement.querySelector("[data-state=plugin-data]")?.textContent).toContain(`"split": ${round(1 - 120 / size)},`));
  },
};

/** A vertical split, a log over its details, at a set height. */
export const SplitterVertical: Story = {
  args: {
    components: [
      { id: "root", component: "Splitter", direction: "vertical", height: 240, first: "log", second: "detail", value: 0.6 },
      text("log", "12:01 build started\n\n12:03 tests passed\n\n12:04 deployed"),
      text("detail", "Deploy **#212** to production took 3m 10s."),
    ],
    showData: false,
  },
};

/**
 * A free chord shows its keys. One on the app's own shortcuts (mod+k) or one
 * that would type (shift+r) shows nothing: plugin_save and the console warn
 * the author, and the operator never sees it.
 */
export const Hotkey: Story = {
  args: {
    components: [
      { id: "root", component: "Column", children: ["free", "taken", "types", "refresh"] },
      { id: "free", component: "Hotkey", keys: "mod+shift+u", label: "Check again", action: event("recheck", "Check the release again") },
      { id: "taken", component: "Hotkey", keys: "mod+k", label: "Search", action: event("search", "Search") },
      { id: "types", component: "Hotkey", keys: "shift+r", label: "Refresh", action: event("refresh", "Refresh") },
      { id: "refresh", component: "Button", child: "refresh_label", action: event("refresh", "Refresh") },
      text("refresh_label", "Refresh"),
    ],
    showData: false,
    showActions: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvasElement.querySelectorAll("[aria-keyshortcuts]")).toHaveLength(1));
    // Drawn as nothing: no label, no keys on the page.
    await expect(canvas.queryByText("Check again")).toBeNull();
    await expect(canvas.queryByText("Search")).toBeNull();
    await expect(canvas.queryByText(/shortcuts|type into/)).toBeNull();
    // mod is Cmd on the sample machine's platform, Ctrl elsewhere.
    const mod = canvasElement.querySelector("[aria-keyshortcuts]")!.getAttribute("aria-keyshortcuts")!.includes("Meta") ? "Meta" : "Control";
    const sent = () => (JSON.parse(canvasElement.querySelector("[data-state=plugin-actions]")?.textContent || "[]") as { name: string }[]).map((a) => a.name);
    // In use once the panel is pressed.
    await userEvent.click(canvasElement.querySelector("[aria-keyshortcuts]")!.parentElement!);
    // Held down: the key repeats, the action goes once. user-event never marks a held key as repeating,
    // so the press and its three repeats go as the browser sends them, back to back.
    const target = canvasElement.ownerDocument.activeElement ?? canvasElement.ownerDocument.body;
    for (const repeat of [false, true, true, true]) {
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "U", code: "KeyU", shiftKey: true, metaKey: mod === "Meta", ctrlKey: mod === "Control", repeat, bubbles: true, cancelable: true }));
    }
    await waitFor(() => expect(sent()).toEqual(["recheck"]));
    // Pressed three times faster than a redraw: three.
    await burst(`{${mod}>}{Shift>}uuu{/Shift}{/${mod}}`);
    await waitFor(() => expect(sent()).toEqual(["recheck", "recheck", "recheck", "recheck"]));
  },
};
