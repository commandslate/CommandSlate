import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";

import { ADDED, BINARY, DELETED, entry, MODIFIED, RENAMED, WEB } from "../../../../.storybook/fixtures/turns.ts";
import { entryKey, type Entry } from "../_lib/turns.ts";
import { FileList } from "./FileList.tsx";

const API = [entry(MODIFIED), entry(ADDED), entry(RENAMED), entry(DELETED), entry(BINARY)];
const BOTH = [...API, entry(WEB, "acme-web")];

/** A predicate that holds for the files named. */
const among = (...entries: Entry[]) => {
  const keys = new Set(entries.map(entryKey));
  return (e: Entry) => keys.has(entryKey(e));
};

const none: (entry: Entry) => boolean = () => false;

const meta = {
  title: "TurnDiffs/FileList",
  component: FileList,
  decorators: [(Story) => <div style={{ maxWidth: 820 }}>{Story()}</div>],
  args: { files: API, named: false, viewed: none, reverted: none, onJump: fn() },
  argTypes: { named: { control: "boolean" }, files: { control: false }, viewed: { control: false }, reverted: { control: false } },
} satisfies Meta<typeof FileList>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every changed file: how it changed, its path and its counts. A click jumps to its diff. */
export const Default: Story = {};

/** Several repos: each path is led by its repo. */
export const SeveralRepos: Story = { args: { files: BOTH, named: true } };

/** Viewed files carry a tick; a reverted one is struck. */
export const ViewedAndReverted: Story = { args: { viewed: among(API[0]!, API[1]!), reverted: among(API[3]!) } };

/** One file. */
export const Single: Story = { args: { files: [API[0]!] } };
