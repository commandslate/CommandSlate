// A user plugin's panel as its own chunk, with A2UI and its catalog: fetched
// the first time a plugin is drawn, in the deck, the sidebar or a chat card.
import { lazyNamed } from "../lib/lazy.tsx";

export const PluginPanel = lazyNamed(() => import("./PluginPanel.tsx"), "PluginPanel");
