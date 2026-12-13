import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import * as Icons from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useLayoutEffect, type ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { setIconPack, type IconPack } from "./iconPack.ts";
import source from "./lucidePacked.tsx?raw";

/** Every icon the pack module wraps, read from its own rows so a new row shows up here unasked. */
const PACKED = [...source.matchAll(/export const (\w+) = packed\(Lucide\.\w+, (0x[0-9a-f]+|null), (0x[0-9a-f]+|null)\)/g)].map((m) => ({
  name: m[1],
  material: m[2] === "null" ? null : Number(m[2]),
  phosphor: m[3] === "null" ? null : Number(m[3]),
}));

// `lucide-react` here is the packed module (the build points it there), so each name draws in the picked pack.
const icon = (name: string) => (Icons as unknown as Record<string, LucideIcon>)[name];

const PACKS: IconPack[] = ["lucide", "material", "phosphor"];

/** Puts the story's pack on every icon while it is shown, and Lucide back after, as Settings > Icons would. */
function WithPack(props: { pack: IconPack; children: ReactNode }) {
  useLayoutEffect(() => {
    setIconPack(props.pack);
    return () => setIconPack("lucide");
  }, [props.pack]);
  return props.children;
}

type GalleryArgs = { pack: IconPack; size: number; strokeWidth: number; color: string; filter: string };

const withPack: Decorator<GalleryArgs> = (Story, context) => (
  <WithPack pack={context.args.pack}>
    <Story />
  </WithPack>
);

const hex = (code: number | null) => (code === null ? "–" : code.toString(16));

/** The packed icons in a grid; `filter` (in Controls) narrows them by name. */
function Gallery(props: GalleryArgs) {
  const shown = PACKED.filter((p) => p.name.toLowerCase().includes(props.filter.toLowerCase()));
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <span style={{ color: "var(--cs-text-secondary)", fontSize: 12 }}>
        {l10n.prefs.iconPack}: {l10n.prefs.iconPacks[props.pack]} · {shown.length} / {PACKED.length}
      </span>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 6 }}>
        {shown.map((p) => {
          const Icon = icon(p.name);
          // Phosphor has no art for some glyphs; those draw their Material icon.
          const borrowed = props.pack === "phosphor" && p.phosphor === null;
          return (
            <div
              key={p.name}
              title={`Material ${hex(p.material)} · Phosphor ${hex(p.phosphor)}`}
              style={{ display: "grid", justifyItems: "center", gap: 6, padding: "10px 4px", border: "1px solid var(--cs-border)", borderRadius: 6 }}
            >
              <Icon size={props.size} strokeWidth={props.strokeWidth} color={props.color || undefined} />
              <span style={{ fontSize: 11, color: "var(--cs-text-secondary)", textAlign: "center", wordBreak: "break-all" }}>{p.name}</span>
              {borrowed && <span style={{ fontSize: 10, color: "var(--cs-text-tertiary)" }}>Material art</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

const meta = {
  title: "UI/Icons",
  component: Gallery,
  decorators: [withPack],
  args: { pack: "lucide", size: 20, strokeWidth: 2, color: "", filter: "" },
  argTypes: {
    pack: { control: "inline-radio", options: PACKS, description: "The icon pack, as Settings > Icons sets it" },
    size: { control: { type: "range", min: 12, max: 48, step: 1 } },
    strokeWidth: { control: { type: "range", min: 1, max: 3, step: 0.25 }, description: "Lucide's line only; a font glyph has none" },
    color: { control: "color" },
    filter: { control: "text" },
  },
} satisfies Meta<typeof Gallery>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Lucide's own art, the default pack. */
export const Lucide: Story = {};

/** Each glyph's Material icon, from the bundled font. */
export const Material: Story = { args: { pack: "material" } };

/** Phosphor's art, or Material's where Phosphor has none (marked). */
export const Phosphor: Story = { args: { pack: "phosphor" } };

/** The sizes the app draws at, in the picked pack. */
export const Sizes: Story = {
  args: { filter: "folder" },
  render: (args) => (
    <div style={{ display: "grid", gap: 10 }}>
      {[12, 13, 14, 16, 20, 24].map((size) => (
        <div key={size} style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <span style={{ width: 28, fontSize: 11, color: "var(--cs-text-tertiary)" }}>{size}</span>
          {PACKED.filter((p) => p.name.toLowerCase().includes(args.filter.toLowerCase()))
            .slice(0, 12)
            .map((p) => {
              const Icon = icon(p.name);
              return <Icon key={p.name} size={size} strokeWidth={args.strokeWidth} color={args.color || undefined} />;
            })}
        </div>
      ))}
    </div>
  ),
};

/** An icon filled by its call site (a favourite's star) keeps Lucide's art in every pack, beside one that follows the pack. */
export const FilledKeepsLucide: Story = {
  args: { pack: "material", size: 24 },
  parameters: { controls: { include: ["pack", "size"] } },
  render: (args) => (
    <div style={{ display: "flex", gap: 16, alignItems: "center", color: "var(--cs-text-secondary)", fontSize: 12 }}>
      <Icons.Star size={args.size} />
      <span>Star</span>
      <Icons.Star size={args.size} fill="currentColor" />
      <span>Star, filled</span>
    </div>
  ),
};

/** An icon that stands for no glyph of the design system stays Lucide in every pack. */
export const UnpackedStaysLucide: Story = {
  args: { pack: "phosphor", size: 24 },
  parameters: { controls: { include: ["pack", "size"] } },
  render: (args) => (
    <div style={{ display: "flex", gap: 16, alignItems: "center", color: "var(--cs-text-secondary)", fontSize: 12 }}>
      <Icons.Folder size={args.size} />
      <span>Folder (packed)</span>
      <Icons.Anchor size={args.size} />
      <span>Anchor (not packed)</span>
    </div>
  ),
};
