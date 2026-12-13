import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";

import { PluginSurface } from "../../../../.storybook/samples/plugins.tsx";

const DIFF = `@@ -12,4 +12,5 @@ export const MAX_ARRAY = 1000;
 export const MAX_ACTION_BYTES = 32_768;
-export const ACTION_GAP_MS = 500;
+/** The shortest gap between two delivered actions of one plugin. */
+export const ACTION_GAP_MS = 750;
 export const DECK_CATALOG_ID = "deck";`;

/**
 * The deck catalog's Display group on a strict deck-catalog surface:
 * CodeBlock, DiffBlock, Avatar, KeyValue, Timeline, EmptyState, Skeleton and
 * Timer, as an agent's release-watch panel would use them. Actions are
 * logged as `plugin action`.
 */
const meta = {
  title: "Plugins/Display",
  component: PluginSurface,
  args: {
    components: [
      { id: "root", component: "Column", children: ["owner", "facts", "history", "rollback", "change"] },
      { id: "owner", component: "Row", children: ["lead", "a_bot", "a_small"], align: "center" },
      { id: "lead", component: "Avatar", name: { "@path": "/owner" }, showName: true, weight: 1 },
      { id: "a_bot", component: "Avatar", name: "deploy-bot" },
      { id: "a_small", component: "Avatar", name: "Kim Ito", size: "small" },
      { id: "facts", component: "KeyValue", items: { "@path": "/facts" } },
      { id: "history", component: "Timeline", items: { "@path": "/events" } },
      { id: "rollback", component: "CodeBlock", language: "sh", title: "Roll back", code: "git revert v0.3.38 && make deploy" },
      { id: "change", component: "DiffBlock", title: "limits.ts", diff: DIFF },
    ],
    dataModel: {
      owner: "Sam Rivera",
      facts: [
        { label: "Version", value: "0.3.38" },
        { label: "Services", value: 3 },
        { label: "Canary", value: true },
      ],
      events: [
        { title: "Tagged v0.3.38", time: "2026-12-09T09:12:00Z", tone: "info" },
        { title: "api deployed", time: "2026-12-09T09:40:00Z", tone: "success", body: "All health checks green." },
        { title: "web build retried", time: "2026-12-09T09:52:00Z", tone: "warning" },
      ],
    },
  },
  parameters: { layout: "centered" },
} satisfies Meta<typeof PluginSurface>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Each part is named for a screen reader, and a code box scrolls from the keyboard. */
export const ReleaseWatch: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("img", { name: "deploy-bot" })).toHaveTextContent("DB");
    await expect(canvas.getByText("Sam Rivera")).toBeInTheDocument();
    await expect(canvas.getByText("Canary").nextElementSibling).toHaveTextContent("Yes");
    await expect(canvas.getAllByRole("listitem")).toHaveLength(3);
    await expect(canvas.getByRole("figure", { name: "limits.ts" })).toHaveTextContent("ACTION_GAP_MS = 750");
    const code = canvas.getByRole("region", { name: "Roll back" });
    code.focus();
    await expect(code).toHaveFocus();
    await expect(canvas.getByRole("figure", { name: "Roll back" }).querySelector("[data-action=copy]")).toBeInTheDocument();
  },
};

/** Nothing to show: the one way out is a primary button the keyboard reaches. */
export const Empty: Story = {
  args: {
    components: [
      {
        id: "root",
        component: "EmptyState",
        icon: "check",
        title: "No open incidents",
        body: "Everything is quiet.",
        actionLabel: "Check again",
        action: { event: { name: "refresh", userMessage: "Check for incidents again" } },
      },
    ],
    dataModel: {},
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText("No open incidents");
    await userEvent.tab();
    await expect(canvas.getByRole("button", { name: "Check again" })).toHaveFocus();
  },
};

/** Lines and a block standing in for a panel still loading; they hold still under reduced motion. */
export const Loading: Story = {
  args: {
    components: [
      { id: "root", component: "Column", children: ["lines", "block"] },
      { id: "lines", component: "Skeleton", lines: 3, label: "Loading runs" },
      { id: "block", component: "Skeleton", variant: "block", height: 80 },
    ],
    dataModel: {},
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect((await canvas.findByRole("status", { name: "Loading runs" })).children).toHaveLength(3);
    await expect(canvas.getByRole("status", { name: "Loading" })).toHaveAttribute("aria-busy", "true");
  },
};

/** A Timer bound to a time a few seconds off, as the story opens: it counts down, reads Done and logs its action once. */
function CountdownSurface() {
  const [due] = useState(() => new Date(Date.now() + 2_500).toISOString());
  return (
    <PluginSurface
      components={[
        { id: "root", component: "Column", children: ["timer", "later"] },
        { id: "timer", component: "Timer", target: { "@path": "/due" }, label: "Standup", action: { event: { name: "standup", userMessage: "Standup time" } } },
        { id: "later", component: "Timer", target: "2099-01-01T00:00:00Z", label: "Far off" },
      ]}
      dataModel={{ due }}
    />
  );
}

export const Countdown: Story = {
  render: () => <CountdownSurface />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const timer = await canvas.findByRole("timer", { name: /Standup/ });
    await expect(timer).toHaveTextContent(/0:0[1-3]/);
    await waitFor(() => expect(timer).toHaveTextContent("Done"), { timeout: 5_000 });
    // Far off it shows its two largest units, and says the whole duration.
    const far = canvas.getByRole("timer", { name: /^Far off: \d+ years, \d+ days?, .+ left$/ });
    await expect(far).toHaveTextContent(/^Far off\d+y( \d+d)?$/);
  },
};
