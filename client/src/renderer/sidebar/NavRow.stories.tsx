import type { Meta, StoryObj } from "@storybook/react-vite";
import { Search, SquarePen } from "lucide-react";
import { fn } from "storybook/test";

import { inThreadList } from "../../../.storybook/samples/sidebar.tsx";
import githubMark from "../../../bundled-plugins/issues/assets/github.svg?inline";
import jiraMark from "../../../bundled-plugins/issues/assets/jira.svg?inline";
import linearMark from "../../../bundled-plugins/issues/assets/linear.svg?inline";
import { l10n } from "../l10n.ts";
import { Mark } from "../plugins/_components/Mark.tsx";
import { NavRow } from "./NavRow.tsx";

const ICONS = { none: undefined, newThread: <SquarePen size={16} />, search: <Search size={16} /> };

const meta = {
  title: "Sidebar/NavRow",
  component: NavRow,
  decorators: [inThreadList],
  args: { children: l10n.projects, mark: "projects", onClick: fn() },
  argTypes: {
    mark: { control: "select", options: [undefined, "projects", "team"] },
    icon: { control: "select", options: Object.keys(ICONS), mapping: ICONS },
    count: { control: "number" },
    current: { control: "boolean" },
    quiet: { control: "boolean" },
    disabled: { control: "boolean" },
    children: { control: "text" },
  },
} satisfies Meta<typeof NavRow>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A page with its mark and how many it holds. */
export const Page: Story = { args: { count: 3 } };

/** A plugin page's row with the marks of what it covers in this space (Issues' trackers), before its count. */
export const WithMarks: Story = {
  args: {
    mark: undefined,
    children: "Issues",
    count: 3,
    trail: [
      { image: linearMark, name: "Linear", color: "#5e6ad2" },
      { image: jiraMark, name: "Jira", color: "#2684ff" },
      { image: githubMark, name: "GitHub" },
    ].map((m) => (
      <span key={m.name} title={m.name}>
        <Mark mark={m} />
      </span>
    )),
  },
};

/** The page on screen. */
export const Current: Story = { args: { count: 3, current: true } };

/** An action with an icon of its own and no count. */
export const Action: Story = { args: { mark: undefined, icon: ICONS.newThread, children: l10n.newThread } };

/** With no workspace open the actions are off. */
export const Disabled: Story = { args: { mark: undefined, icon: ICONS.search, children: l10n.search, disabled: true } };

export const Quiet: Story = { args: { mark: "team", children: l10n.team, quiet: true, count: 0 } };

/** A count past what fits beside a long name. */
export const LongName: Story = { args: { mark: "projects", children: `${l10n.projects} ${l10n.projects} ${l10n.projects} ${l10n.projects}`, count: 1280 } };

/** The thread list's pages, as the sidebar stacks them. */
export const Stack: Story = {
  parameters: { controls: { disable: true } },
  render: (args) => (
    <div style={{ display: "grid" }}>
      <NavRow icon={ICONS.newThread} onClick={args.onClick}>
        {l10n.newThread}
      </NavRow>
      <NavRow icon={ICONS.search} onClick={args.onClick}>
        {l10n.search}
      </NavRow>
      <NavRow mark="projects" current count={3} onClick={args.onClick}>
        {l10n.projects}
      </NavRow>
      <NavRow mark="team" onClick={args.onClick}>
        {l10n.team}
      </NavRow>
    </div>
  ),
};

export const BothThemes: Story = { ...Stack, parameters: { ...Stack.parameters, layout: "fullscreen" }, globals: { theme: "side-by-side" } };
