import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState, type ReactNode } from "react";
import { expect, fn, userEvent } from "storybook/test";

import { l10n } from "../l10n.ts";
import { leaf } from "../lib/paths.ts";
import { Field } from "./Field.tsx";
import { MentionList } from "./MentionList.tsx";

const FOLDERS = ["/Users/sample/Workspaces/acme/acme-api", "/Users/sample/Workspaces/acme/acme-web", "/Users/sample/Workspaces/acme/acme-docs", "/Users/sample/Workspaces/tools/release-scripts"];

/** A thread's row: its title, its state, and the repos and branch it works on beside it. */
const THREADS = [
  { id: "t-1", title: "Rate limit the public API", state: { label: l10n.threadRefs.state.open, tone: "quiet" as const }, hint: l10n.threadRefs.hint(["acme-api"], ["feature/rate-limit"]) },
  { id: "t-2", title: "Share types between web and api", state: { label: l10n.threadRefs.state.needsYou, tone: "attention" as const }, hint: l10n.threadRefs.hint(["acme-api", "acme-web"], ["feature/shared-types"]) },
  { id: "t-4", title: "Share types for the docs", state: { label: l10n.threadRefs.state.merged, tone: "done" as const }, hint: l10n.threadRefs.hint(["acme-docs"], ["feature/shared-types-docs"]) },
  { id: "t-3", title: "Untitled thread", state: { label: l10n.threadRefs.state.open, tone: "quiet" as const } },
];

const MANY = Array.from({ length: 24 }, (_, i) => `/Users/sample/Workspaces/acme/service-${String(i + 1).padStart(2, "0")}`);

/** The box the list hangs off: the list is placed against it. */
function Box(props: { children: ReactNode; atTheFoot?: boolean }) {
  return <div style={{ position: "relative", width: 460, marginTop: props.atTheFoot ? 300 : 0, marginBottom: props.atTheFoot ? 0 : 300 }}>{props.children}</div>;
}

const meta = {
  title: "UI/MentionList",
  component: MentionList,
  args: { folders: FOLDERS, highlight: 0, none: l10n.ideaNoFolders, above: false, onHighlight: fn(), onPick: fn() },
  argTypes: {
    highlight: { control: { type: "number", min: 0 } },
    none: { control: "text" },
    above: { control: "boolean" },
  },
  render: (args) => (
    <Box atTheFoot={args.above}>
      <Field defaultValue="@acme" readOnly aria-label={l10n.ideaHint} />
      <MentionList {...args} />
    </Box>
  ),
} satisfies Meta<typeof MentionList>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Under the box, the first folder lit. */
export const Default: Story = {};

export const SecondLit: Story = { args: { highlight: 1 } };

/** Over the box, as the chat composer at the window's foot hangs it. */
export const Above: Story = { args: { above: true, none: l10n.composerNoRepos } };

/** A thread's composer: the space's other threads come before the repos, the first of them lit. */
export const WithThreads: Story = {
  args: { above: true, folders: FOLDERS.slice(0, 2), threads: THREADS, highlight: 0, none: l10n.composerNoMentions, onPickThread: fn() },
  play: async ({ canvasElement, args }) => {
    const row = canvasElement.querySelector<HTMLElement>('[data-mention-thread="t-1"]')!;
    await expect(row).toHaveAttribute("aria-selected", "true");
    await userEvent.pointer({ target: canvasElement.querySelector('[data-mention-thread="t-2"]')!, keys: "[MouseLeft>]" });
    await expect(args.onPickThread).toHaveBeenCalledWith("t-2");
  },
};

/** No repo left to add: the threads alone. */
export const ThreadsOnly: Story = { args: { above: true, folders: [], threads: THREADS, none: l10n.composerNoMentions, onPickThread: fn() } };

/** A long title is cut short before the repos beside it. */
export const LongThreadTitle: Story = {
  args: {
    above: true,
    folders: [],
    threads: [{ id: "t-9", title: "Refresh the session token before it expires and send people back to the login page with a note", hint: "acme-api, acme-web, acme-mobile" }, ...THREADS],
    none: l10n.composerNoMentions,
    onPickThread: fn(),
  },
};

/** The message already refers to as many threads as it can: a note says so in place of the rows. */
export const ThreadLimit: Story = {
  args: { above: true, folders: FOLDERS.slice(0, 2), threads: [], note: l10n.threadRefs.full(8), none: l10n.composerNoMentions },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-mention-note]")).toHaveTextContent(l10n.threadRefs.full(8));
  },
};

/** Nothing matches: the `none` line alone. */
export const NoMatch: Story = { args: { folders: [] } };

/** More folders than fit: the list scrolls. */
export const Many: Story = { args: { folders: MANY, highlight: 5 } };

/** A long path is cut short; the name stays whole. */
export const LongPath: Story = {
  args: { folders: ["/Users/sample/Workspaces/a/very/deeply/nested/set/of/folders/that/goes/on/for/a/while/acme-api", ...FOLDERS.slice(1)] },
};

/** Type after the `@`: the list narrows, ↑ and ↓ move the light, Enter picks; the box keeps the keys. */
export const Interactive: Story = {
  parameters: { controls: { include: ["above", "none"] } },
  render: function Render(args) {
    const [typed, setTyped] = useState("@");
    const [highlight, setHighlight] = useState(0);
    const query = typed.startsWith("@") ? typed.slice(1).toLowerCase() : null;
    const offered = query === null ? [] : FOLDERS.filter((f) => leaf(f).toLowerCase().includes(query));
    const pick = (folder: string) => {
      args.onPick(folder);
      setTyped(`@${leaf(folder)} `);
    };
    return (
      <Box atTheFoot={args.above}>
        <Field
          autoFocus
          value={typed}
          placeholder={l10n.ideaHint}
          aria-label={l10n.ideaHint}
          onChange={(e) => (setTyped(e.target.value), setHighlight(0))}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") (e.preventDefault(), setHighlight((h) => Math.min(h + 1, offered.length - 1)));
            if (e.key === "ArrowUp") (e.preventDefault(), setHighlight((h) => Math.max(h - 1, 0)));
            if (e.key === "Enter" && offered[highlight]) pick(offered[highlight]);
          }}
        />
        {query !== null && !typed.endsWith(" ") && <MentionList {...args} folders={offered} highlight={highlight} onHighlight={setHighlight} onPick={pick} />}
      </Box>
    );
  },
};
