// The surfaces the deck can hold. Adding a built-in one is a line here, an
// id in _lib/layout.ts and its title in l10n; the deck itself does not
// change. Agents, Background tasks and Workflows are offered only once the chat has a sub-agent, a background task or a run, Checks only on
// a thread or a hub project whose engine reads its CI, Pull requests on a thread or a hub project
// whose engine reads them, Side Chats only on a thread that keeps
// them (`offered`). A user plugin's panel is a surface too, `plugin:<id>`, named and drawn
// from the plugin: its name, its icon, and plugins/PluginPanel.tsx.
import { CircleCheckBig, FolderTree, GitFork, GitPullRequest, Globe, History, LayoutList, MessagesSquare, Network, Puzzle, SquareTerminal, type LucideIcon } from "lucide-react";
import type { ComponentType } from "react";

import type { UserPluginSummary } from "../../engine/wire.ts";
import type { PluginDeckWidgetSpec } from "../../shared/plugins.ts";
import { lucideIcon } from "../plugins/_lib/iconSpec.tsx";
import { pluginsState, usePlugins, type PluginsState } from "../plugins/_lib/plugins.ts";
import { l10n } from "../l10n.ts";
import { lazyNamed } from "../lib/lazy.tsx";
import { pluginIcon } from "../plugins/_lib/icons.ts";
import { useUserPlugins } from "../plugins/_lib/userPlugins.ts";
import { AgentsIcon } from "../sub-agents/AgentsIcon.tsx";
import { deckAllows, hasCi, hasProjectCi, hasPullRequests, hasSideChats, type State } from "../store.ts";
import { useLucideByName } from "../ui/icons/lucideByName.ts";
import { browserTabOf, pluginIdOf, widgetOf, widgetSurface, type BuiltInSurface, type Surface } from "./_lib/layout.ts";

// Each surface is its own chunk, fetched when its tab first shows.
const BackgroundTasks = lazyNamed(() => import("../background/BackgroundTasks.tsx"), "BackgroundTasks");
const Browser = lazyNamed(() => import("../browser/Browser.tsx"), "Browser");
const Checks = lazyNamed(() => import("../checks/Checks.tsx"), "Checks");
const Explorer = lazyNamed(() => import("../explorer/Explorer.tsx"), "Explorer");
const PullRequests = lazyNamed(() => import("../pull-requests/PullRequests.tsx"), "PullRequests");
const SideChats = lazyNamed(() => import("../side/SideChats.tsx"), "SideChats");
const SourceControl = lazyNamed(() => import("../source-control/SourceControl.tsx"), "SourceControl");
const SubAgents = lazyNamed(() => import("../sub-agents/SubAgents.tsx"), "SubAgents");
const TurnDiffs = lazyNamed(() => import("../turn-diffs/TurnDiffs.tsx"), "TurnDiffs");
const DeckWorkflows = lazyNamed(() => import("../workflows/Workflows.tsx"), "DeckWorkflows");
const DeckTerminal = lazyNamed(() => import("./_components/DeckTerminal.tsx"), "DeckTerminal");

export const surfaces: Record<BuiltInSurface, { title: string; icon: LucideIcon; body: ComponentType }> = {
  files: { title: l10n.explorer, icon: FolderTree, body: Explorer },
  git: { title: l10n.sourceControl, icon: GitFork, body: SourceControl },
  checks: { title: l10n.ciChecks, icon: CircleCheckBig, body: Checks },
  prs: { title: l10n.pullRequests.title, icon: GitPullRequest, body: PullRequests },
  turns: { title: l10n.turnDiffs, icon: History, body: TurnDiffs },
  side: { title: l10n.side.title, icon: MessagesSquare, body: SideChats },
  agents: { title: l10n.subAgentsTitle, icon: AgentsIcon, body: SubAgents },
  background: { title: l10n.backgroundTasks.title, icon: LayoutList, body: BackgroundTasks },
  workflows: { title: l10n.workflowsTitle, icon: Network, body: DeckWorkflows },
  browser: { title: l10n.browser, icon: Globe, body: Browser },
  terminal: { title: l10n.terminal, icon: SquareTerminal, body: DeckTerminal },
};

/**
 * Whether the add menu and the palette offer a built-in surface: on the
 * Projects hub its project's Explorer, Source Control, Checks and Pull
 * requests only; beside a teammate its Explorer and Browser; Checks on a
 * thread or a hub project whose engine reads its CI; Pull requests where the engine reads them; Side Chats on a thread that keeps them; Agents once the thread's chat
 * has started a sub-agent; Background tasks once it has run a command or monitor in the background; and Workflows once the chat beside the deck has launched a run.
 */
export const offered = (surface: BuiltInSurface, s: State): boolean => {
  if (!deckAllows(s, surface)) return false;
  if (surface === "checks") return (s.view === "thread" && hasCi(s)) || (s.view === "projects" && hasProjectCi(s));
  if (surface === "prs") return (s.view === "thread" || s.view === "projects") && hasPullRequests(s);
  if (surface === "side") return s.view === "thread" && hasSideChats(s);
  if (surface === "agents") return s.view === "thread" && s.chat?.threadId === s.threadId && (s.chat?.subAgents ?? []).length > 0;
  if (surface === "background") return s.view === "thread" && s.chat?.threadId === s.threadId && (s.chat?.backgroundTasks ?? []).length > 0;
  if (surface !== "workflows") return true;
  const runs = s.view === "team" ? s.teammateChat?.teammateId === s.teammateId && s.teammateChat?.workflowRuns : s.chat?.threadId === s.threadId && s.chat?.workflowRuns;
  return (runs || []).length > 0;
};

/** A surface's tab title and icon; a plugin not in the list yet shows its id. */
export function surfaceInfo(surface: Surface, plugins: readonly UserPluginSummary[] | null): { title: string; icon: LucideIcon } {
  const widget = widgetOf(surface);
  if (widget) {
    const spec = widgetSpec(pluginsState(), widget.plugin, widget.widget);
    const lucide = typeof spec?.icon === "string" ? spec.icon : spec?.icon?.lucide;
    return { title: spec?.title ?? widget.widget, icon: lucideIcon(lucide) ?? Puzzle };
  }
  // A Browser page reads as the Browser here; its tab shows the page's own title and icon (`DeckTab`).
  if (browserTabOf(surface) !== null) return surfaces.browser;
  const id = pluginIdOf(surface);
  if (id === null) return surfaces[surface as BuiltInSurface];
  const plugin = plugins?.find((m) => m.id === id);
  return { title: plugin?.name || id, icon: pluginIcon(plugin?.icon) };
}

/** An installed, enabled plugin's deck widget, or undefined. */
export const widgetSpec = (s: PluginsState, plugin: string, widget: string): PluginDeckWidgetSpec | undefined =>
  s.installed?.find((p) => p.enabled && p.manifest.id === plugin)?.manifest.contributes?.deckWidgets?.find((w) => w.id === widget);

/** Every deck widget the running plugins offer, as surfaces. */
export const widgetSurfaces = (s: PluginsState): Surface[] =>
  (s.installed ?? []).filter((p) => p.enabled).flatMap((p) => (p.manifest.contributes?.deckWidgets ?? []).map((w) => widgetSurface(p.manifest.id, w.id)));

export function useSurfaceInfo(surface: Surface): { title: string; icon: LucideIcon } {
  const plugins = useUserPlugins((s) => s.plugins);
  // Read so the tab redraws when the installed plugins change, or a plugin's icon by name loads.
  usePlugins((s) => s.installed);
  useLucideByName();
  return surfaceInfo(surface, plugins);
}
