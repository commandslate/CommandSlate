import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, userEvent, waitFor, within } from "storybook/test";

import { mocked } from "../../../../.storybook/mocks/index.ts";
import { PluginSurface } from "../../../../.storybook/samples/plugins.tsx";
import * as specs from "./Showcase.specs.ts";

/**
 * Whole plugins composed from the deck catalog the way an agent would build
 * them: a release dashboard, a sprint board, incident triage, a deploy wizard
 * and more (`Showcase.specs.ts`). Each draws on a strict deck-catalog surface
 * at a plugin panel's width; its play drives the main interaction and checks
 * what was written to the data model (printed first under the surface) and
 * which actions were sent (printed under that). `Showcase.dom.test.ts` runs
 * every spec through the strict validation as a conformance test.
 */
const meta = {
  title: "Plugins/Showcase",
  component: PluginSurface,
  args: { components: [], dataModel: {}, showData: true, showActions: true, width: 380 },
  argTypes: {
    components: { control: "object", description: "The A2UI v1.0 component list; exactly one has the id root." },
    dataModel: { control: "object", description: "What the plugin draws, and what its inputs write." },
  },
  parameters: { layout: "centered" },
} satisfies Meta<typeof PluginSurface>;

export default meta;
type Story = StoryObj<typeof meta>;

type Sent = { name: string; context?: Record<string, unknown> };

/** A spec's layout and data as story args, at [width]. */
const of = (spec: specs.ShowcaseSpec, width = 380) => ({ components: spec.components, dataModel: spec.dataModel, width });
/** The data model as printed under the surface. */
const data = (el: HTMLElement): Record<string, unknown> => JSON.parse(el.querySelector('[data-state="plugin-data"]')?.textContent || "{}");
/** Every action sent so far, oldest first. */
const sent = (el: HTMLElement): Sent[] => JSON.parse(el.querySelector('[data-state="plugin-actions"]')?.textContent || "[]");
/** Waits for an action named [name] and gives the last one sent. */
const heard = (el: HTMLElement, name: string) =>
  waitFor(() => {
    const last = sent(el).filter((a) => a.name === name).at(-1);
    expect(last, `no "${name}" action yet`).toBeDefined();
    return last!;
  });
/** Menus and popovers draw in a layer on <body>, outside the story's own box. */
const page = (el: HTMLElement) => within(el.ownerDocument.body);

/** Presses a Hotkey's chord, read from what it shows (`aria-keyshortcuts`), on [target]. */
function pressChord(target: Element, hotkey: Element) {
  const parts = (hotkey.getAttribute("aria-keyshortcuts") ?? "").split("+");
  const key = parts.at(-1)!;
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: key.length === 1 ? key.toUpperCase() : key,
      code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
      ctrlKey: parts.includes("Control"),
      metaKey: parts.includes("Meta"),
      shiftKey: parts.includes("Shift"),
      altKey: parts.includes("Alt"),
      bubbles: true,
      cancelable: true,
    }),
  );
}

/** A release's facts, history and changelog, the time to the freeze, and a menu of what to do next: tagging sends the version. */
export const ReleaseDashboard: Story = {
  args: of(specs.RELEASE_DASHBOARD),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("timer", { name: /Code freeze/ })).toBeInTheDocument();
    await expect(canvas.getByText("release/4.3")).toBeInTheDocument();
    await userEvent.click(canvas.getByRole("tab", { name: "Changelog" }));
    await waitFor(() => expect(canvas.getByRole("figure", { name: /CHANGELOG\.md/ })).toHaveTextContent("Rate limit the public API (#412)"));
    await userEvent.click(canvas.getByRole("button", { name: "Release actions" }));
    await userEvent.click(await page(canvasElement).findByRole("menuitem", { name: "Tag 4.3.0" }));
    await expect(await heard(canvasElement, "tag_release")).toMatchObject({ context: { version: "4.3.0" } });
  },
};

/** The sprint's cards, filtered from a popover (owners and labels), and a card carried to Doing from the keyboard. */
export const SprintBoard: Story = {
  args: of(specs.SPRINT_BOARD, 640),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: "Filter" }));
    await userEvent.click(await page(canvasElement).findByRole("button", { name: "Owners: Anyone" }));
    await userEvent.click(await page(canvasElement).findByRole("option", { name: "Ana Lopez" }));
    await waitFor(() => expect(data(canvasElement)).toMatchObject({ filter: { owners: ["ana"] } }));
    await userEvent.type(page(canvasElement).getByRole("combobox", { name: "Labels" }), "api{Enter}");
    await waitFor(() => expect(data(canvasElement)).toMatchObject({ filter: { owners: ["ana"], labels: ["api"] } }));
    // Escape closes the innermost first: the label suggestions, then the popover.
    await userEvent.keyboard("{Escape}{Escape}");
    await waitFor(() => expect(page(canvasElement).queryByRole("combobox", { name: "Labels" })).toBeNull());
    const card = canvas.getByRole("listitem", { name: /^Retry on timeout/ });
    card.focus();
    await userEvent.keyboard(" {ArrowRight} ");
    await expect(await heard(canvasElement, "card_moved")).toMatchObject({ context: { title: "Retry on timeout", card: "409", from: "todo", to: "doing" } });
  },
};

/** The sprint board in a narrow panel: the columns stay readable at 380px. */
export const SprintBoardNarrow: Story = {
  args: of(specs.SPRINT_BOARD, 380),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("listitem", { name: /^Rate limit the API/ })).toBeVisible();
    // The count's tooltip shows on keyboard focus, and the count is described by it.
    const trigger = canvas.getByText("5 cards").closest<HTMLElement>('[tabindex="0"]')!;
    trigger.focus();
    const tip = await page(canvasElement).findByRole("tooltip");
    await waitFor(() => expect(tip).toBeVisible());
    await expect(tip).toHaveTextContent("2 in progress, 1 done. The sprint ends Friday.");
    await expect(trigger).toHaveAttribute("aria-describedby", tip.id);
  },
};

/** Incidents in a table over the picked one's facts and logs: picking a row, paging its owner, and acknowledging with the Hotkey. */
export const IncidentTriage: Story = {
  args: of(specs.INCIDENT_TRIAGE, 640),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("radio", { name: "Select INC-2290" }));
    await waitFor(() => expect(data(canvasElement)).toMatchObject({ picked: "INC-2290" }));
    await userEvent.click(canvas.getByRole("button", { name: "Page: INC-2290" }));
    await expect(await heard(canvasElement, "page_owner")).toMatchObject({ context: { incident: "INC-2290", service: "search" } });
    await expect(canvas.getByRole("region", { name: "Last 5 log lines" })).toHaveTextContent("circuit open for payment-gw");
    const hotkey = canvasElement.querySelector("[aria-keyshortcuts]")!;
    const focused = canvas.getByRole("radio", { name: "Select INC-2290" });
    focused.focus();
    pressChord(focused, hotkey);
    await expect(await heard(canvasElement, "acknowledge")).toMatchObject({ context: { incident: "INC-2290" } });
  },
};

/** Incident triage in a narrow panel: the table above, the logs below, the seam moved from the keyboard. */
export const IncidentTriageNarrow: Story = {
  args: of(specs.INCIDENT_TRIAGE, 360),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const seam = await canvas.findByRole("separator", { name: "Incidents and details" });
    seam.focus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await waitFor(() => expect(Number(data(canvasElement).split)).toBeGreaterThan(0.4));
  },
};

/** Who is on call: the range to show, the rota's people, and their shifts; pressing one asks about it. */
export const OnCall: Story = {
  args: of(specs.ON_CALL_CALENDAR, 640),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Ana Lopez")).toBeInTheDocument();
    fireEvent.change(canvas.getByLabelText("Show: From"), { target: { value: "2026-12-14" } });
    await waitFor(() => expect(data(canvasElement)).toMatchObject({ range: { start: "2026-12-14", end: "2026-12-31" } }));
    await userEvent.click(canvas.getAllByRole("button", { name: /^Ana on call/ })[0]);
    await expect(await heard(canvasElement, "open_shift")).toMatchObject({ context: { title: "Ana on call" } });
  },
};

/** The rota in a narrow panel: dots in the grid and the focused day's shifts listed in full under it. */
export const OnCallNarrow: Story = {
  args: of(specs.ON_CALL_CALENDAR, 360),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const list = await canvas.findByRole("region", { name: /9 December 2026|December 9, 2026/ });
    await expect(within(list).getByRole("button", { name: /Sam on call/ })).toBeVisible();
  },
};

/** A deploy in three steps: a service, then canary with four replicas, then the review; Deploy sends all four. */
export const DeployWizard: Story = {
  args: of(specs.DEPLOY_WIZARD),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: "Service: Pick a service" }));
    await userEvent.click(await page(canvasElement).findByRole("option", { name: "acme-api" }));
    await userEvent.click(canvas.getByRole("radio", { name: "Production" }));
    await userEvent.click(canvas.getByRole("button", { name: "Next" }));
    await userEvent.click(await canvas.findByRole("radio", { name: "Canary" }));
    await userEvent.click(canvas.getByRole("spinbutton", { name: "Replicas" }));
    await userEvent.keyboard("{ArrowUp}");
    await waitFor(() => expect(data(canvasElement)).toMatchObject({ step: 1, strategy: "canary", replicas: 4 }));
    await userEvent.click(canvas.getByRole("button", { name: "Next" }));
    await expect(await canvas.findByText(/with 4 replicas/)).toHaveTextContent("Deploy acme-api to production, canary, with 4 replicas.");
    await userEvent.click(canvas.getByRole("button", { name: "Deploy" }));
    await expect(await heard(canvasElement, "deploy")).toMatchObject({ context: { service: "acme-api", env: "production", strategy: "canary", replicas: 4 } });
  },
};

/** Alert settings in folded sections: a switch, a channel held to its check, a weekly digest, then Save. */
export const AlertSettings: Story = {
  args: of(specs.SETTINGS_FORM),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("switch", { name: "Tell me when it recovers" }));
    await waitFor(() => expect(data(canvasElement)).toMatchObject({ recovered: true }));
    const channel = canvas.getByRole("textbox", { name: "Channel" });
    await userEvent.clear(channel);
    await userEvent.type(channel, "Deploys");
    await userEvent.tab();
    await expect(await canvas.findByText("Start with # and use lowercase letters, digits and dashes")).toBeInTheDocument();
    await userEvent.clear(channel);
    await userEvent.type(channel, "#release-alerts");
    await waitFor(() => expect(canvas.queryByText("Start with # and use lowercase letters, digits and dashes")).toBeNull());
    await userEvent.click(canvas.getByRole("button", { name: "Schedule" }));
    await userEvent.click(await canvas.findByRole("radio", { name: "Weekly" }));
    await userEvent.click(canvas.getByRole("button", { name: "Save settings" }));
    await expect(await heard(canvasElement, "save_settings")).toMatchObject({ context: { failed: true, channel: "#release-alerts", digest: "weekly", retries: 2 } });
  },
};

/** A pull request's files beside the picked one's diff: a file chosen from the keyboard, then a comment posted. */
export const CodeReview: Story = {
  args: of(specs.CODE_REVIEW, 640),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    (await canvas.findByRole("treeitem", { name: /^server\.ts/ })).focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(data(canvasElement)).toMatchObject({ file: "src/server.ts" }));
    await expect(await heard(canvasElement, "open_file")).toMatchObject({ context: { id: "src/server.ts" } });
    await userEvent.type(canvas.getByRole("textbox", { name: "Comment" }), "Can the limit come from config?");
    await userEvent.click(canvas.getByRole("button", { name: "Post comment" }));
    await expect(await heard(canvasElement, "post_comment")).toMatchObject({ context: { file: "src/server.ts", body: "Can the limit come from config?" } });
  },
};

/** The review in a narrow panel. */
export const CodeReviewNarrow: Story = {
  args: of(specs.CODE_REVIEW, 380),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("treeitem", { name: /^limits\.ts/ })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Post comment" })).toBeVisible();
  },
};

/** YAML edited beside a live preview, its JSON on the second tab, then Apply sends the text. */
export const ConfigEditor: Story = {
  args: of(specs.CONFIG_EDITOR, 640),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const editor = await canvas.findByRole("textbox", { name: "deploy.yaml" });
    await userEvent.clear(editor);
    await userEvent.type(editor, "service: acme-web");
    await waitFor(() => expect(canvas.getByRole("region", { name: "Preview" })).toHaveTextContent("service: acme-web"));
    await userEvent.click(canvas.getByRole("tab", { name: "As JSON" }));
    await waitFor(() => expect(canvas.getByRole("region", { name: "deploy.json" })).toHaveTextContent('"timeoutMs": 2000'));
    await userEvent.click(canvas.getByRole("button", { name: "Apply" }));
    await expect(await heard(canvasElement, "apply_config")).toMatchObject({ context: { yaml: "service: acme-web" } });
  },
};

/** A runbook's steps put in order from the keyboard: the new order is written and the move sent; the next step runs from the top. */
export const Runbook: Story = {
  args: of(specs.RUNBOOK),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    (await canvas.findByRole("button", { name: "Move Check replication lag" })).focus();
    await userEvent.keyboard(" {ArrowUp}{ArrowUp} ");
    const order = () => ((data(canvasElement).steps ?? []) as { label: string }[]).map((s) => s.label);
    await waitFor(() => expect(order().slice(0, 2)).toEqual(["Freeze writes", "Check replication lag"]));
    await expect(await heard(canvasElement, "steps_reordered")).toMatchObject({ context: { from: 3, to: 1 } });
    await userEvent.click(canvas.getByRole("button", { name: "Run the next step" }));
    await expect(await heard(canvasElement, "run_step")).toMatchObject({ context: { step: "Freeze writes" } });
  },
};

/** The runbook done: an empty state with the one thing left to do. */
export const RunbookDone: Story = {
  args: { ...of(specs.RUNBOOK_DONE), showData: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: "Write the summary" }));
    await heard(canvasElement, "write_summary");
  },
};

/** Requests per hour drawn by the plugin's own canvas from the numbers it sends, in the app's theme; the range switch writes the data model. */
export const RequestMetrics: Story = {
  args: of(specs.METRICS_CANVAS, 420),
  parameters: mocked({ bridge: { methods: { stageCanvasDocument: async (html: string) => URL.createObjectURL(new Blob([html], { type: "text/html" })) } } }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const frame = await waitFor(() => {
      const f = canvasElement.querySelector<HTMLIFrameElement>("iframe[data-canvas]");
      expect(f).not.toBeNull();
      return f!;
    });
    await expect(frame).toHaveAccessibleName("Requests per hour");
    type View = { range: string; drawn: number; limitDrawn: boolean; themed: string; accent: string; barFill: string };
    const view = () => data(canvasElement).view as View;
    // The frame drew a bar per hour of the range and the limit line, after the theme arrived, and said so through its value.
    await waitFor(() => expect(view()).toMatchObject({ range: "12h", drawn: 12, limitDrawn: true, themed: expect.stringMatching(/^(dark|light)$/) }), { timeout: 5000 });
    // Its bars are the theme's accent.
    await expect(view().accent).toMatch(/^rgb/);
    await expect(view().barFill).toBe(view().accent);
    // The range switch writes inside what the frame is sent, so the chart redraws with six hours.
    await userEvent.click(canvas.getByRole("radio", { name: "6h" }));
    await waitFor(() => expect(data(canvasElement)).toMatchObject({ chart: { range: "6h" } }));
    await waitFor(() => expect(view()).toMatchObject({ range: "6h", drawn: 6, limitDrawn: true }));
    // A theme switch reaches the frame, and the bars follow the new accent.
    const root = canvasElement.ownerDocument.documentElement;
    const was = root.dataset.theme;
    const before = view();
    root.dataset.theme = before.themed === "dark" ? "light" : "carbon";
    try {
      await waitFor(() => expect(view().themed).not.toBe(before.themed), { timeout: 5000 });
      await waitFor(() => expect(view().barFill).toBe(view().accent));
    } finally {
      if (was === undefined) delete root.dataset.theme;
      else root.dataset.theme = was;
    }
  },
};

/** Builds still loading: busy skeletons where the figures and table will be. */
export const BuildsLoading: Story = {
  args: { ...of(specs.BUILDS_LOADING), showData: false, showActions: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("status", { name: "Loading builds" })).toHaveAttribute("aria-busy", "true");
    await expect(canvas.getByRole("status", { name: "Loading the figures" })).toBeInTheDocument();
  },
};

/** The builds once loaded: sorted by time, paged, and one rerun. */
export const Builds: Story = {
  args: { ...of(specs.BUILDS), showData: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const table = await canvas.findByRole("table", { name: "Recent runs" });
    const rows = () => within(table).getAllByRole("row").slice(1);
    const names = () => rows().map((r) => r.querySelector("td")?.textContent);
    // The failed build the figures count is named under them and leads the table, marked Failed.
    await expect(canvas.getByText("#5117 on fix/timeout")).toBeInTheDocument();
    await expect(rows()[0]).toHaveTextContent(/#5117.*Failed/);
    await expect(rows().filter((r) => /Failed/.test(r.textContent ?? ""))).toHaveLength(1);
    await userEvent.click(canvas.getByRole("button", { name: "Min" }));
    await waitFor(() => expect(names()[0]).toBe("#5119"));
    await userEvent.click(canvas.getByRole("button", { name: "Next page" }));
    await expect(names()).toEqual(["#5120", "#5117"]);
    await userEvent.click(canvas.getByRole("button", { name: "Rerun: #5117" }));
    await expect(await heard(canvasElement, "rerun")).toMatchObject({ context: { build: "#5117" } });
  },
};

/** No builds today: the empty state's one button starts one. */
export const BuildsEmpty: Story = {
  args: { ...of(specs.BUILDS_EMPTY), showData: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: "Build main now" }));
    await heard(canvasElement, "build_main");
  },
};

/** The team, each with a time zone explained on hover and a profile card in a popover; Message sends that person's name. */
export const TeamDirectory: Story = {
  args: { ...of(specs.TEAM_DIRECTORY), showData: false },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("img", { name: "Ana Lopez" })).toBeInTheDocument();
    const profiles = canvas.getAllByRole("button", { name: "Profile" });
    await expect(profiles).toHaveLength(3);
    await userEvent.click(profiles[1]);
    await expect(await page(canvasElement).findByText("ana@acme.example")).toBeVisible();
    await userEvent.click(page(canvasElement).getByRole("button", { name: "Message" }));
    await expect(await heard(canvasElement, "message_person")).toMatchObject({ context: { name: "Ana Lopez" } });
  },
};

/** The review queue: two PRs ticked, then approved together from the menu. */
export const PrQueue: Story = {
  args: of(specs.PR_QUEUE, 640),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("checkbox", { name: "Select Retry on timeout" }));
    await userEvent.click(canvas.getByRole("checkbox", { name: "Select Sign-in page redesign" }));
    await waitFor(() => expect(data(canvasElement)).toMatchObject({ picked: ["409", "188"] }));
    await userEvent.click(canvas.getByRole("button", { name: "With picked" }));
    await userEvent.click(await page(canvasElement).findByRole("menuitem", { name: "Approve" }));
    await expect(await heard(canvasElement, "approve_picked")).toMatchObject({ context: { prs: ["409", "188"] } });
  },
};

/** The review queue in a narrow panel; the label filter takes suggestions only. */
export const PrQueueNarrow: Story = {
  args: of(specs.PR_QUEUE, 360),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const labels = await canvas.findByRole("combobox", { name: "Only with labels" });
    // A label that isn't suggested is turned away.
    await userEvent.type(labels, "flaky{Enter}");
    await expect(data(canvasElement)).toMatchObject({ labels: [] });
    await userEvent.clear(labels);
    await userEvent.type(labels, "sec");
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await waitFor(() => expect(data(canvasElement)).toMatchObject({ labels: ["security"] }));
  },
};

/** Feature flags for an environment: one turned on from a list of switches, then published with the rollout share. */
export const FeatureFlags: Story = {
  args: of(specs.FEATURE_FLAGS),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("switch", { name: "retry_on_timeout" }));
    await waitFor(() => expect((data(canvasElement).flags as { on: boolean }[])[1].on).toBe(true));
    await userEvent.click(canvas.getByRole("radio", { name: "Production" }));
    await userEvent.click(canvas.getByRole("button", { name: "Publish flags" }));
    const publish = await heard(canvasElement, "publish_flags");
    await expect(publish).toMatchObject({ context: { env: "production", rollout: 25 } });
    await expect((publish.context!.flags as { on: boolean }[]).map((f) => f.on)).toEqual([true, true, true]);
  },
};
