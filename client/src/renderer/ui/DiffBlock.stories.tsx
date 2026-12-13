import type { Meta, StoryObj } from "@storybook/react-vite";

import { DiffBlock, DiffCount } from "./DiffBlock.tsx";
import { DEFAULT_DIFF_LOOK, DIFF_PRESETS } from "./diffLook.ts";

const EDIT = `--- a/src/settings.ts
+++ b/src/settings.ts
@@ -1,6 +1,8 @@
 import { readFile } from "node:fs/promises";
-const DEFAULTS = { retries: 3 };
+const DEFAULTS = { retries: 5, verbose: false };
+
+/** Read once at start. */
 export async function loadSettings(path: string) {
   const text = await readFile(path, "utf8");
-  return JSON.parse(text);
+  return { ...DEFAULTS, ...JSON.parse(text) };
 }
`;

const NEW_FILE = `@@ -0,0 +1,4 @@
+export function greet(name: string): string {
+  return \`Hello, \${name}\`;
+}
+
`;

const REMOVED = `@@ -1,3 +0,0 @@
-// Unused since the sample moved to greet().
-export const LEGACY_GREETING = "Hi";
-export const LEGACY_FAREWELL = "Bye";
`;

const WIDE = `@@ -1 +1 @@
-const wide = "${"before ".repeat(30).trim()}";
+const wide = "${"after ".repeat(34).trim()}";
`;

const meta = {
  title: "UI/DiffBlock",
  component: DiffBlock,
  args: { diff: EDIT },
  argTypes: { diff: { control: "text" } },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 640, overflow: "auto" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DiffBlock>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Headers, a hunk line, context, removed and added lines. */
export const Edit: Story = {};

export const NewFile: Story = { args: { diff: NEW_FILE } };

export const RemovedLines: Story = { args: { diff: REMOVED } };

/** A line wider than the block. */
export const WideLine: Story = { args: { diff: WIDE } };

/** A look's numbers and bars: each line's number in the file, and its edge coloured in place of its sign. */
export const Numbered: Story = { args: { path: "src/settings.ts", look: { ...DEFAULT_DIFF_LOOK, ...DIFF_PRESETS.numbered } } };

/** Numbers, bars, the code coloured by its file's language and wrapped, the headers left out. */
export const Rich: Story = { args: { diff: EDIT + WIDE, path: "src/settings.ts", look: { ...DEFAULT_DIFF_LOOK, ...DIFF_PRESETS.rich } } };

/** Packed tight and roomy, one over the other. */
export const Densities: Story = {
  render: (args) => (
    <div style={{ display: "grid", gap: 12 }}>
      <DiffBlock {...args} look={{ ...DEFAULT_DIFF_LOOK, density: "compact" }} />
      <DiffBlock {...args} look={{ ...DEFAULT_DIFF_LOOK, density: "roomy" }} />
    </div>
  ),
};

/** An empty line keeps its row. */
export const Empty: Story = { args: { diff: "" } };

/** DiffCount: the diff's own "+N −N", counted from its lines; headers do not count. */
export const Count: Story = {
  render: (args) => (
    <div style={{ display: "grid", gap: 8 }}>
      {[args.diff, NEW_FILE, REMOVED, ""].map((diff, i) => (
        <div key={i} style={{ display: "flex", gap: 12, alignItems: "center", color: "var(--cs-text-secondary)" }}>
          <span style={{ width: 120 }}>{["This diff", "New file", "Removed lines", "No lines"][i]}</span>
          <DiffCount diff={diff} />
        </div>
      ))}
    </div>
  ),
};

/** The count over its block, as a turn's edit card shows them. */
export const WithCount: Story = {
  render: (args) => (
    <div style={{ display: "grid", gap: 6 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12 }}>
        <span>src/settings.ts</span>
        <DiffCount diff={args.diff} />
      </div>
      <DiffBlock diff={args.diff} />
    </div>
  ),
};
