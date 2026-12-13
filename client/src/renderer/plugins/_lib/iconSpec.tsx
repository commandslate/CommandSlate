// A plugin names an icon in the packs Settings > Icons offers: a Lucide name
// alone, or `{ lucide, material, phosphor }`. It draws in the operator's
// pack when the plugin named one for it, else as Lucide, which every Lucide
// icon the app's own design system maps follows into the pack by itself
// (ui/icons/lucidePacked.tsx). Material and Phosphor draw from the app's
// bundled fonts by their ligature names. A Lucide name outside the A2UI
// basic set draws once the full set has loaded (ui/icons/lucideByName.ts).
import { Circle, type LucideIcon } from "lucide-react";
import type { CSSProperties } from "react";

import type { IconSpec } from "../../../shared/plugins.ts";
import { currentIconPack, useIconPack, type IconPack } from "../../ui/icons/iconPack.ts";
import { lucideNamed, useLucideByName } from "../../ui/icons/lucideByName.ts";
import { pluginIcon } from "../../plugins/_lib/icons.ts";

export const useIconPackValue = (): IconPack => currentIconPack();

const FONT = { material: "CsMaterialIcons", phosphor: "CsPhosphor" } as const;

/** `ticket-check`, `ticketCheck` or `TicketCheck` as lucide-react's export name. */
const pascal = (name: string) =>
  name
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((p) => p[0]!.toUpperCase() + p.slice(1))
    .join("");

/** The Lucide component for [name], else the A2UI basic name's, else null. Call `useLucideByName` in the component that draws it. */
export function lucideIcon(name: string | undefined): LucideIcon | null {
  if (!name) return null;
  const exported = pascal(name);
  const found = /^[A-Z]/.test(exported) ? lucideNamed(exported) : undefined;
  if (found) return found;
  const basic = pluginIcon(name);
  return basic === Circle ? null : basic;
}

const specOf = (icon: IconSpec | undefined): { lucide?: string; material?: string; phosphor?: string } =>
  typeof icon === "string" ? { lucide: icon } : (icon ?? {});

/** [icon] at [size] in the operator's pack; a dot for one it cannot draw. */
export function PluginIcon(props: { icon: IconSpec | undefined; size?: number; className?: string; style?: CSSProperties; title?: string }) {
  const pack = useIconPack();
  useLucideByName();
  const size = props.size ?? 16;
  const s = specOf(props.icon);
  const glyph = pack === "material" ? s.material : pack === "phosphor" ? s.phosphor : undefined;
  if (glyph) {
    return (
      <span
        className={props.className}
        title={props.title}
        aria-hidden={props.title ? undefined : true}
        style={{ fontFamily: FONT[pack as "material" | "phosphor"], fontSize: size, lineHeight: 1, width: size, height: size, display: "inline-flex", alignItems: "center", justifyContent: "center", fontFeatureSettings: "'liga'", ...props.style }}
      >
        {glyph}
      </span>
    );
  }
  const Icon = lucideIcon(s.lucide) ?? (s.material && !s.lucide ? null : Circle);
  if (!Icon) {
    // Only a Material name and the pack is not Material: the font still has it.
    return (
      <span className={props.className} aria-hidden style={{ fontFamily: FONT.material, fontSize: size, lineHeight: 1, display: "inline-flex", fontFeatureSettings: "'liga'", ...props.style }}>
        {s.material}
      </span>
    );
  }
  return <Icon size={size} className={props.className} style={props.style} aria-label={props.title} aria-hidden={props.title ? undefined : true} />;
}
