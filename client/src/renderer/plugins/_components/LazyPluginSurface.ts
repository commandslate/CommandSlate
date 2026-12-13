// A plugin's A2UI surface as its own chunk, with A2UI, its catalog and zod:
// fetched the first time an installed plugin draws a widget or a card.
import { lazyNamed } from "../../lib/lazy.tsx";

export const PluginSurface = lazyNamed(() => import("./PluginSurface.tsx"), "PluginSurface");
