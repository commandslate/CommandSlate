import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn, userEvent } from "storybook/test";

import { mocked, type AskHandler } from "../../../../.storybook/mocks/index.ts";
import { ACME, API, DOCS, ROOT, sidebarStore, WEB } from "../../../../.storybook/samples/sidebar.tsx";
import type { RootFolder } from "../../../engine/wire.ts";
import { LinkFolderDialog } from "./LinkFolderDialog.tsx";

const FOLDERS: RootFolder[] = [
  { path: API, name: "acme-api", linked: true, git: true },
  { path: `${ROOT}/acme-mobile`, name: "acme-mobile", linked: false, git: true },
  { path: WEB, name: "acme-web", linked: true, git: true },
  { path: DOCS, name: "acme-docs", linked: true, git: false },
  { path: `${ROOT}/brand-assets`, name: "brand-assets", linked: false, git: false },
  { path: `${ROOT}/package.json-experiments`, name: "package.json-experiments", linked: false, git: false },
];

const listing =
  (folders: RootFolder[]): AskHandler<"rootFolders"> =>
  () => ({ type: "rootFolders", root: ROOT, folders });

const press = (selector: string) => async () => {
  await userEvent.click(document.querySelector<HTMLElement>(selector)!);
};

/**
 * The folders under a workspace's root, searchable; the ones the workspace
 * has are marked and cannot be picked. The engine answers `rootFolders`;
 * `createFolder` stays pending.
 */
const meta = {
  title: "Workspaces/LinkFolderDialog",
  component: LinkFolderDialog,
  parameters: { layout: "fullscreen", ...mocked({ store: sidebarStore(), bridge: { ask: { rootFolders: listing(FOLDERS), hostRepos: () => ({ type: "hostRepos", sources: [] }) } } }) },
  args: { place: { workspaceDir: ACME.workspaceDir }, root: ROOT, linked: [API, WEB, DOCS], onLink: fn(), onClose: fn() },
} satisfies Meta<typeof LinkFolderDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Linked folders marked; repos tagged git. */
export const Default: Story = {};

/** Add new folder, opened: the name field and the naming rule. */
export const NamingAFolder: Story = { play: press("[data-action=link-new-folder]") };

/** While a new workspace is chosen the place is a folder, and any name goes. */
export const NewWorkspacePlace: Story = { args: { place: { root: ROOT }, linked: [] }, play: press("[data-action=link-new-folder]") };

export const FilterNoMatch: Story = {
  play: async () => {
    await userEvent.type(document.querySelector<HTMLElement>("[data-field=filter-folders]")!, "kotlin");
  },
};

/** Nothing in the root yet. */
export const EmptyRoot: Story = { parameters: mocked({ bridge: { ask: { rootFolders: listing([]) } } }) };

/** The engine has not answered. */
export const Reading: Story = { parameters: mocked({ bridge: { ask: { rootFolders: () => undefined } } }) };

export const ReadError: Story = {
  parameters: mocked({ bridge: { ask: { rootFolders: () => ({ ok: false, reason: "Operation not permitted" }) } } }),
};

/** Clone switches the dialog to the clone dialog. */
export const Cloning: Story = { play: press("[data-action=link-clone]") };
