// Every lucide-react icon by its export name. Reading a namespace by a
// computed key keeps every icon in it, so this module reads the real
// package (bundles.mjs lets it past `iconPacks`) and is only ever imported
// dynamically (lucideByName.ts): the app's own icons stay in the first chunk
// and the rest load when a plugin first names one. An icon the design system
// packs comes back packed, so it follows Settings > Icons.
import * as Lucide from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { packedOf } from "./lucidePacked.tsx";

export function lucideNamed(name: string): LucideIcon | undefined {
  const found = (Lucide as unknown as Record<string, unknown>)[name];
  if (typeof found !== "function" && (typeof found !== "object" || found === null)) return undefined;
  return packedOf.get(found as LucideIcon) ?? (found as LucideIcon);
}
