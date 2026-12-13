import type { Meta, StoryObj } from "@storybook/react-vite";

import { FileTypeMark, fileTypeMark } from "./FileTypeMark.tsx";

/** A name for each kind of match: exact basenames, prefixes, compound and plain extensions, and one nothing knows. */
const NAMES = [
  "package.json",
  "Cargo.toml",
  "pubspec.yaml",
  ".gitignore",
  "Dockerfile",
  ".env.local",
  "README.md",
  "LICENSE",
  "vite.config.ts",
  "types.d.ts",
  "index.ts",
  "App.tsx",
  "main.dart",
  "lib.rs",
  "main.go",
  "script.py",
  "styles.scss",
  "index.html",
  "build.sh",
  "query.sql",
  "logo.svg",
  "photo.png",
  "archive.tar.gz",
  "notes.txt",
  "data.unknown",
];

const meta = {
  title: "UI/FileTypeMark",
  component: FileTypeMark,
  args: { name: "src/App.tsx" },
  argTypes: {
    name: { control: "text" },
    size: { control: { type: "number", min: 8, max: 64 } },
    folder: { control: "boolean" },
  },
} satisfies Meta<typeof FileTypeMark>;

export default meta;
type Story = StoryObj<typeof meta>;

/** 14px unless sized. */
export const Default: Story = {};

export const Folder: Story = { args: { name: "src", folder: true } };

/** A name no rule knows draws the plain document mark. */
export const Unknown: Story = { args: { name: "data.unknown" } };

/** A Windows path works as well as a basename. */
export const WindowsPath: Story = { args: { name: "C:\\Users\\sample\\acme-api\\Cargo.toml", size: 24 } };

export const Sizes: Story = {
  parameters: { controls: { include: ["name"] } },
  render: (args) => (
    <div style={{ display: "flex", gap: 16, alignItems: "end" }}>
      {[12, 14, 16, 20, 24, 32, 48].map((size) => (
        <FileTypeMark key={size} name={args.name} size={size} />
      ))}
    </div>
  ),
};

/** Each sample name, the mark it gets, and the mark's name. */
export const Gallery: Story = {
  parameters: { controls: { include: ["size"] } },
  args: { size: 16 },
  render: (args) => (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: "8px 16px", color: "var(--cs-text-secondary)", fontSize: 12 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <FileTypeMark name="src" folder size={args.size} />
        <span style={{ color: "var(--cs-text-primary)" }}>src/</span>
        <span>folder</span>
      </div>
      {NAMES.map((name) => (
        <div key={name} style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <FileTypeMark name={name} size={args.size} />
          <span style={{ color: "var(--cs-text-primary)" }}>{name}</span>
          <span>{fileTypeMark(name)}</span>
        </div>
      ))}
    </div>
  ),
};
