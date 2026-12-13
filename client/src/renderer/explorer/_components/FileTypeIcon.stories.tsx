import type { Meta, StoryObj } from "@storybook/react-vite";

import { FileTypeIcon } from "./FileTypeIcon.tsx";

/** Names across the kinds the icon tells apart: an exact name, a two-part extension, then the last part. */
const NAMES = [
  "server.ts",
  "types.d.ts",
  "App.tsx",
  "main.dart",
  "lib.rs",
  "main.go",
  "script.py",
  "Main.java",
  "app.rb",
  "styles.scss",
  "index.html",
  "package.json",
  "config.yaml",
  "settings.toml",
  ".env",
  "README.md",
  "notes.txt",
  "logo.png",
  "diagram.svg",
  "schema.sql",
  "data.csv",
  "slides.pptx",
  "Dockerfile",
  "Makefile",
  "CMakeLists.txt",
  ".gitignore",
  "LICENSE",
  "build.sh",
  "id_ed25519.pem",
  "bundle.wasm",
  "unknown.xyz",
];

const meta = {
  title: "Explorer/FileTypeIcon",
  component: FileTypeIcon,
  args: { name: "server.ts" },
  argTypes: {
    name: { control: "text", description: "The file's name; its icon and tint follow from it." },
    size: { control: { type: "range", min: 10, max: 48 } },
  },
  parameters: { layout: "centered" },
} satisfies Meta<typeof FileTypeIcon>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Large: Story = { args: { size: 32 } };

/** A file with no known kind falls back to a plain file in the neutral tint. */
export const Unknown: Story = { args: { name: "unknown.xyz" } };

/** Every kind at once, with its name. */
export const Gallery: Story = {
  parameters: { controls: { disable: true } },
  render: () => (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 180px)", gap: "var(--cs-space-sm) var(--cs-space-lg)" }}>
      {NAMES.map((name) => (
        <span key={name} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "var(--cs-text-small)", color: "var(--cs-text-primary)" }}>
          <FileTypeIcon name={name} />
          {name}
        </span>
      ))}
    </div>
  ),
};
