import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fn, userEvent } from "storybook/test";

import { SAMPLE_FOLDERS, SAMPLE_ROOT } from "../../../../.storybook/samples/hub.tsx";
import type { RemoteRepoState } from "../../lib/remoteRoute.ts";
import { RepoTags, type RemoteRepos } from "./RepoTags.tsx";

const row = { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" } as const;

const meta = {
  title: "Projects/RepoTags",
  component: RepoTags,
  args: { tagged: [], folders: SAMPLE_FOLDERS, onChange: fn() },
  argTypes: { tagged: { control: "object" }, folders: { control: "object" } },
  decorators: [(Story) => <div style={row}><Story /></div>],
} satisfies Meta<typeof RepoTags>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing tagged: one chip that offers to choose repos. */
export const NoneTagged: Story = {};

/** Two tagged, each with its remove button, and Add repo for the third. */
export const SomeTagged: Story = { args: { tagged: [SAMPLE_FOLDERS[0]!, SAMPLE_FOLDERS[1]!] } };

/** Every folder tagged: no add chip. */
export const AllTagged: Story = { args: { tagged: SAMPLE_FOLDERS } };

/** A workspace with no folders draws nothing. */
export const NoFolders: Story = { args: { folders: [] } };

const longOne = `${SAMPLE_ROOT}/a-service-whose-name-runs-on-far-longer-than-a-chip-should-hold`;

export const LongName: Story = { args: { tagged: [longOne], folders: [...SAMPLE_FOLDERS, longOne] } };

/** The add menu, open. */
export const MenuOpen: Story = {
  args: { tagged: [SAMPLE_FOLDERS[0]!] },
  play: async ({ canvasElement }) => userEvent.click(canvasElement.querySelector<HTMLElement>("[data-action='tag-repo']")!),
};

/** Tags that change as they would in the idea box: add from the menu, remove with the cross. */
export const Interactive: Story = {
  render: function Render(args) {
    const [tagged, setTagged] = useState<string[]>([SAMPLE_FOLDERS[0]!]);
    return <RepoTags folders={args.folders} tagged={tagged} onChange={(next) => (setTagged(next), args.onChange(next))} />;
  },
};

const [API_DIR, WEB_DIR, MOBILE_DIR] = SAMPLE_FOLDERS as [string, string, string];
/** Run on a paired computer: it has acme-api, will clone acme-web, and cannot get acme-mobile until it is pushed. */
const onLaptop = (pushing: string | null = null): RemoteRepos => ({
  host: "MacBook Air",
  checking: false,
  pushing,
  onPush: fn(),
  states: new Map<string, RemoteRepoState>([
    [API_DIR.toLowerCase(), { folder: API_DIR, name: "acme-api", state: "ready", hostPath: "/home/sample/CommandSlate/repos/Acme/acme-api" }],
    [WEB_DIR.toLowerCase(), { folder: WEB_DIR, name: "acme-web", state: "clone" }],
    [MOBILE_DIR.toLowerCase(), { folder: MOBILE_DIR, name: "acme-mobile", state: "blocked", why: "unpushed_commits", baseBranch: "main", aheadCount: 2, pushable: true }],
  ]),
});

/** On another computer: each tag says whether it is there, will be cloned, or cannot be had, with a push for the last. */
export const OnAnotherComputer: Story = { args: { tagged: SAMPLE_FOLDERS, remote: onLaptop() } };

/** The push under way. */
export const Pushing: Story = { args: { tagged: SAMPLE_FOLDERS, remote: onLaptop(MOBILE_DIR) } };

/** Still being read: a spinner where each state goes. */
export const Checking: Story = { args: { tagged: [API_DIR], remote: { ...onLaptop(), states: null, checking: true } } };

/** The add menu says the same of the repos not yet tagged. */
export const OnAnotherComputerMenu: Story = {
  args: { tagged: [API_DIR], remote: onLaptop() },
  play: async ({ canvasElement }) => userEvent.click(canvasElement.querySelector<HTMLElement>("[data-action='tag-repo']")!),
};
