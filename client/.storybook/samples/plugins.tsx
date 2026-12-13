// Neutral sample user plugins (deck panels an agent made) and a stand-in for
// the engine's plugins/: the list, each plugin whole, and what the operator does
// to them. Layouts are A2UI v1.0 as prompts/tools/plugin_spec_guide.md
// teaches an agent to write them, so a story draws what an agent would save.
// Media points at the story server's own origin or at URLs that never load
// (nothing preloads), so no story reaches the network.
import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import { MessageProcessor, STRICT_VALIDATION, type ActionPayload, type ProcessableMessage, type SurfaceModel } from "@a2ui/web_core/v1_0";
import type { Decorator } from "@storybook/react-vite";
import { useEffect, useState, type ReactNode } from "react";
import { action } from "storybook/actions";

import type { ThreadRecord, UserPlugin, UserPluginSummary } from "../../src/engine/wire.ts";
import { putPlugins } from "../../src/renderer/plugins/_lib/plugins.ts";
import type { InstalledPlugin } from "../../src/shared/plugins.ts";
import { deckCatalog } from "../../src/renderer/plugins/_lib/catalog.ts";
import { createSurfaceOf } from "../../src/renderer/plugins/_lib/envelope.ts";
import { pluginSurfaceId } from "../../src/renderer/plugins/_lib/limits.ts";
import { loadUserPlugins } from "../../src/renderer/plugins/_lib/userPlugins.ts";
import panelStyles from "../../src/renderer/plugins/PluginPanel.module.scss";
import type { State } from "../../src/renderer/store.ts";
import appIcon from "../../assets/icon.png";
import { SAMPLE_STATUS, type BridgeMock } from "../mocks/index.ts";
import { THREAD_ID, threadStore, WORKSPACE_DIR } from "./deck.tsx";

type Component = Record<string, unknown>;
type Asks = NonNullable<BridgeMock["ask"]>;

/** An engine that serves user plugins (`plugin1`). */
export const PLUGINS_STATUS = { ...SAMPLE_STATUS, capabilities: ["plugin1"] };

/** The thread that made the sample plugins. */
export const OWNER: ThreadRecord = { id: THREAD_ID, title: "Rate limit the public API", folders: ["/Users/sample/Developer/Workspaces/acme/acme-api"], createdAt: "2026-11-26T09:00:00.000Z", lastActiveAt: "2026-11-27T08:40:00.000Z" };

/** The deck's thread with the sample owner listed and an engine that serves plugins. */
export const pluginStore = (extra: Partial<State> = {}): Partial<State> => threadStore({ status: PLUGINS_STATUS, threads: [OWNER], ...extra });

/** A picture served by the story's own server. A plugin's media loads only from https, so under the plain http dev server it draws the missing mark. */
export const SAMPLE_IMAGE = new URL(appIcon, window.location.href).href;

const text = (id: string, value: unknown, more: Component = {}): Component => ({ id, component: "Text", text: value, ...more });
const at = (path: string) => ({ "@path": path });
const button = (id: string, label: string, act: Component, more: Component = {}): Component[] => [
  { id, component: "Button", child: `${id}_label`, action: act, ...more },
  text(`${id}_label`, label),
];
const event = (name: string, userMessage: string, context?: Component) => ({ event: { name, userMessage, ...(context ? { context } : {}) } });

/** The guide's own first example: the thread's open pull requests. */
const OPEN_PRS_COMPONENTS: Component[] = [
  { id: "root", component: "Column", children: ["pr_list", "refresh"], align: "stretch" },
  { id: "pr_list", component: "List", children: { path: "/prs", componentId: "pr_row" } },
  { id: "pr_row", component: "Card", child: "pr_body" },
  { id: "pr_body", component: "Column", children: ["pr_title", "pr_meta", "pr_open"] },
  text("pr_title", at("title")),
  text("pr_meta", at("meta"), { variant: "caption" }),
  ...button("pr_open", "Copy link", { functionCall: { "@call": "copyText", args: { text: at("url") } } }, { variant: "borderless" }),
  ...button("refresh", "Refresh", event("refresh", "Refresh my open PRs"), { variant: "primary" }),
];
const OPEN_PRS_DATA = {
  prs: [
    { title: "Rate limit the public API", meta: "acme-api #412 · 2 approvals", url: "https://git.example.com/acme/acme-api/pull/412" },
    { title: "Retry on timeout", meta: "acme-api #409 · changes requested", url: "https://git.example.com/acme/acme-api/pull/409" },
    { title: "Sign-in page redesign", meta: "acme-web #188 · draft", url: "https://git.example.com/acme/acme-web/pull/188" },
  ],
};

/** The guide's second example: a checklist that keeps what was ticked. */
export const CHECKLIST_COMPONENTS: Component[] = [
  { id: "root", component: "Column", children: ["progress", "items"] },
  { id: "progress", component: "Progress", value: at("/done_share"), label: "Done" },
  { id: "items", component: "Column", children: { path: "/items", componentId: "item" } },
  { id: "item", component: "CheckBox", label: at("label"), value: at("done") },
];
export const CHECKLIST_DATA = {
  done_share: 0.5,
  items: [
    { label: "Bump the version", done: true },
    { label: "Write the notes", done: true },
    { label: "Tag the release", done: false },
    { label: "Post in the release channel", done: false },
  ],
};

/** Every display component: Text as Markdown, Icon (named and drawn), Divider, Badge, Stat and Progress. */
export const DASHBOARD_COMPONENTS: Component[] = [
  { id: "root", component: "Column", children: ["heading", "stats", "rule", "badges", "built", "coverage", "notes", "updated"] },
  { id: "heading", component: "Row", children: ["heading_icon", "heading_text", "heading_state"], align: "center" },
  { id: "heading_icon", component: "Icon", name: "notifications" },
  text("heading_text", "### Release 4.2", { weight: 1 }),
  { id: "heading_state", component: "Badge", text: at("/state"), tone: "warning" },
  { id: "stats", component: "Row", children: ["stat_open", "stat_failing", "stat_p95"] },
  { id: "stat_open", component: "Stat", label: "Open PRs", value: at("/open"), caption: "3 waiting on review" },
  { id: "stat_failing", component: "Stat", label: "Failing checks", value: at("/failing"), tone: "danger" },
  { id: "stat_p95", component: "Stat", label: "p95 latency", value: "182 ms", caption: "was 240 ms", tone: "success" },
  { id: "rule", component: "Divider" },
  { id: "badges", component: "Row", children: ["b_api", "b_web", "b_docs", "b_mobile", "b_drawn"], align: "center" },
  { id: "b_api", component: "Badge", text: "acme-api: green", tone: "success" },
  { id: "b_web", component: "Badge", text: "acme-web: flaky", tone: "warning" },
  { id: "b_docs", component: "Badge", text: "acme-docs" },
  { id: "b_mobile", component: "Badge", text: "acme-mobile: building", tone: "info" },
  { id: "b_drawn", component: "Icon", name: { svgPath: "M12 2 2 22h20L12 2z" } },
  { id: "built", component: "Progress", value: at("/built"), label: "Build" },
  { id: "coverage", component: "Progress", value: 0.82, label: "Coverage" },
  text(
    "notes",
    [
      "**Blocking** the tag:",
      "",
      "1. `acme-web` sign-in test is *flaky* on Safari",
      "2. The changelog misses #409",
      "",
      "| Repo | Checks |",
      "| --- | --- |",
      "| acme-api | 48 / 48 |",
      "| acme-web | 61 / 63 |",
      "",
      "A [link](https://example.com) stays text, and <b>HTML</b> stays text too.",
    ].join("\n"),
  ),
  text("updated", "Updated by the agent 2 minutes ago", { variant: "caption" }),
];
export const DASHBOARD_DATA = { state: "Blocked", open: "7", failing: "2", built: 0.64 };

/** Every control: each TextField variant, the ChoicePicker's styles, CheckBox, Slider, and Buttons held by a check. */
export const FORM_COMPONENTS: Component[] = [
  { id: "root", component: "Column", children: ["title", "details", "build", "token", "severity", "areas", "labels", "blocking", "confidence", "actions"] },
  {
    id: "title",
    component: "TextField",
    label: "Title",
    value: at("/title"),
    placeholder: "What went wrong?",
    "@checks": [{ condition: { "@call": "required", args: { value: at("/title") } }, message: "Give it a title" }],
  },
  { id: "details", component: "TextField", label: "What happened", value: at("/details"), variant: "longText" },
  { id: "build", component: "TextField", label: "Build number", value: at("/build"), variant: "number" },
  { id: "token", component: "TextField", label: "Access token", value: at("/token"), variant: "obscured" },
  {
    id: "severity",
    component: "ChoicePicker",
    label: "Severity",
    variant: "mutuallyExclusive",
    options: [
      { label: "Minor", value: "minor" },
      { label: "Major", value: "major" },
      { label: "Critical", value: "critical" },
    ],
    value: at("/severity"),
  },
  {
    id: "areas",
    component: "ChoicePicker",
    label: "Areas",
    variant: "multipleSelection",
    options: [
      { label: "API", value: "api" },
      { label: "Web", value: "web" },
      { label: "Mobile", value: "mobile" },
    ],
    value: at("/areas"),
  },
  {
    id: "labels",
    component: "ChoicePicker",
    label: "Labels",
    variant: "multipleSelection",
    displayStyle: "chips",
    filterable: true,
    options: ["regression", "performance", "accessibility", "security", "docs"].map((value) => ({ label: value, value })),
    value: at("/labels"),
  },
  { id: "blocking", component: "CheckBox", label: "Blocks the release", value: at("/blocking") },
  { id: "confidence", component: "Slider", label: "Confidence", value: at("/confidence"), min: 0, max: 10, steps: 10 },
  { id: "actions", component: "Row", children: ["file", "copy"], align: "center" },
  ...button("file", "File the bug", event("file_bug", "File this bug", { title: at("/title") }), {
    variant: "primary",
    "@checks": [{ condition: { "@call": "required", args: { value: at("/title") } }, message: "Give it a title" }],
  }),
  ...button("copy", "Copy the title", { functionCall: { "@call": "copyText", args: { text: at("/title") } } }, { variant: "borderless" }),
];
export const FORM_DATA = { title: "", details: "", build: "", token: "", severity: ["major"], areas: ["web"], labels: ["regression"], blocking: false, confidence: 6 };

/** Every layout component: Tabs, Row with weights and justify, Column, List both ways, Card, Modal, and a vertical Divider. */
export const LAYOUT_COMPONENTS: Component[] = [
  { id: "root", component: "Column", children: ["tabs"] },
  {
    id: "tabs",
    component: "Tabs",
    tabs: [
      { title: "Board", child: "board" },
      { title: "People", child: "people" },
      { title: "Notes", child: "notes_card" },
    ],
  },
  { id: "board", component: "Row", children: ["todo_card", "doing_card"], justify: "spaceBetween", align: "start" },
  { id: "todo_card", component: "Card", child: "todo_col", weight: 1 },
  { id: "todo_col", component: "Column", children: ["todo_title", "todo_list"] },
  text("todo_title", "**To do**"),
  { id: "todo_list", component: "List", children: { path: "/todo", componentId: "task" } },
  text("task", at("title")),
  { id: "doing_card", component: "Card", child: "doing_col", weight: 1 },
  { id: "doing_col", component: "Column", children: ["doing_title", "doing_list"] },
  text("doing_title", "**Doing**"),
  { id: "doing_list", component: "List", children: { path: "/doing", componentId: "task" } },
  { id: "people", component: "List", direction: "horizontal", children: { path: "/people", componentId: "person" } },
  { id: "person", component: "Card", child: "person_name" },
  text("person_name", at("name")),
  { id: "notes_card", component: "Card", child: "notes_col" },
  { id: "notes_col", component: "Column", children: ["split", "details"] },
  { id: "split", component: "Row", children: ["left", "upright", "right"], align: "stretch" },
  text("left", "Freeze on Thursday", { weight: 1 }),
  { id: "upright", component: "Divider", axis: "vertical" },
  text("right", "Tag on Friday", { weight: 1 }),
  { id: "details", component: "Modal", trigger: "details_open", content: "details_sheet" },
  ...button("details_open", "Show the plan", event("plan_opened", "I opened the plan")),
  { id: "details_sheet", component: "Column", children: ["sheet_title", "sheet_body"] },
  text("sheet_title", "### The release plan"),
  text("sheet_body", "Freeze on Thursday at noon, tag on Friday, and post the notes once the tag builds."),
];
export const LAYOUT_DATA = {
  todo: [{ title: "Changelog for #409" }, { title: "Safari sign-in test" }],
  doing: [{ title: "Rate limit the public API" }],
  people: ["Sam", "Robin", "Alex", "Jordan", "Casey", "Morgan"].map((name) => ({ name })),
};

/** Every media component: Image in each variant, one that will not load, a Video and an AudioPlayer that wait for play, and the ones refused for their URL. */
export const MEDIA_COMPONENTS: Component[] = [
  { id: "root", component: "Column", children: ["header", "sizes", "large", "clip", "clip_refused", "audio", "audio_refused"] },
  { id: "header", component: "Image", url: SAMPLE_IMAGE, variant: "header", description: "The CommandSlate mark" },
  { id: "sizes", component: "Row", children: ["icon", "avatar", "small", "medium", "unloadable", "refused"], align: "center" },
  { id: "icon", component: "Image", url: SAMPLE_IMAGE, variant: "icon", description: "Icon size" },
  { id: "avatar", component: "Image", url: SAMPLE_IMAGE, variant: "avatar", description: "Avatar size" },
  { id: "small", component: "Image", url: SAMPLE_IMAGE, variant: "smallFeature", fit: "cover", description: "Small feature" },
  { id: "medium", component: "Image", url: SAMPLE_IMAGE, variant: "mediumFeature", description: "Medium feature" },
  { id: "unloadable", component: "Image", url: new URL("/sample-missing.png", window.location.href).href, variant: "smallFeature", description: "A picture that is not there" },
  { id: "refused", component: "Image", url: "ftp://files.example.com/shot.png", variant: "smallFeature", description: "Not an http link" },
  { id: "large", component: "Image", url: SAMPLE_IMAGE, variant: "largeFeature", fit: "contain", description: "Large feature" },
  { id: "clip", component: "Video", url: "https://media.example.com/release-walkthrough.mp4", posterUrl: SAMPLE_IMAGE },
  { id: "clip_refused", component: "Video", url: "file:///Users/sample/Movies/walkthrough.mp4" },
  { id: "audio", component: "AudioPlayer", url: "https://media.example.com/standup.mp3", description: "Monday stand-up" },
  { id: "audio_refused", component: "AudioPlayer", url: "data:audio/mp3;base64,AAAA", description: "Not an http link" },
];

/** A whole stored plugin, as the engine's `plugin` answers it. */
export function userPlugin(id: string, name: string, components: Component[], dataModel: Record<string, unknown>, more: Partial<UserPlugin> = {}): UserPlugin {
  return {
    format: 1,
    id,
    name,
    description: "",
    icon: "star",
    placement: { kind: "deck" },
    createdBy: { threadId: OWNER.id, harness: "claude" },
    createdAt: "2026-11-27T08:00:00.000Z",
    updatedAt: "2026-11-27T08:30:00.000Z",
    revision: 3,
    componentsRevision: 1,
    protocolVersion: "1.0",
    catalogId: "https://commandslate.ai/a2ui/catalogs/deck/v1/catalog.json",
    components,
    dataModel,
    enabled: true,
    ...more,
  };
}

export const OPEN_PRS = userPlugin("open-prs", "Open PRs", OPEN_PRS_COMPONENTS, OPEN_PRS_DATA, { icon: "share", description: "My open pull requests in this thread's repos." });
export const CHECKLIST = userPlugin("release-checklist", "Release checklist", CHECKLIST_COMPONENTS, CHECKLIST_DATA, { icon: "check", description: "Steps before tagging a release." });
export const DASHBOARD = userPlugin("release-health", "Release health", DASHBOARD_COMPONENTS, DASHBOARD_DATA, { icon: "notifications", description: "Checks, PRs and latency for the next release." });
export const BUG_FORM = userPlugin("bug-report", "Bug report", FORM_COMPONENTS, FORM_DATA, { icon: "edit", description: "A form that files a bug through this thread." });
export const SPRINT = userPlugin("sprint-board", "Sprint board", LAYOUT_COMPONENTS, LAYOUT_DATA, { icon: "calendarToday", description: "This week's work and who is on it." });
export const MEDIA = userPlugin("demo-reel", "Demo reel", MEDIA_COMPONENTS, {}, { icon: "camera", description: "Screenshots and recordings of the release." });

/** A plugin as lists show it. */
export const summaryOf = (plugin: UserPlugin, more: Partial<UserPluginSummary> = {}): UserPluginSummary => ({
  id: plugin.id,
  name: plugin.name,
  description: plugin.description ?? "",
  icon: plugin.icon ?? "star",
  placement: plugin.placement.kind === "chat" || plugin.placement.kind === "sidebar" ? plugin.placement.kind : "deck",
  enabled: plugin.enabled,
  createdBy: plugin.createdBy,
  revision: plugin.revision,
  componentsRevision: plugin.componentsRevision,
  updatedAt: plugin.updatedAt ?? "",
  broken: null,
  ...more,
});

/** A file the engine could not read: its id as its name, star as its icon, as a broken summary is. */
export const BROKEN_SUMMARY: UserPluginSummary = {
  id: "old-dashboard",
  name: "old-dashboard",
  description: "",
  icon: "star",
  placement: "deck",
  enabled: true,
  createdBy: { threadId: OWNER.id, harness: "claude" },
  revision: 0,
  componentsRevision: 0,
  updatedAt: "",
  broken: "components[3]: unknown component \"Chart\"",
};

/** A small plugin placed in the thread sidebar: two figures side by side. */
export const SIDEBAR_STATUS = userPlugin(
  "ci-glance",
  "CI at a glance",
  [
    { id: "root", component: "Row", children: ["open", "failing"] },
    { id: "open", component: "Stat", label: "Open PRs", value: { "@path": "/open" }, weight: 1 },
    { id: "failing", component: "Stat", label: "Failing", value: { "@path": "/failing" }, tone: "danger", weight: 1 },
  ],
  { open: "4", failing: "1" },
  { icon: "check", description: "Open and failing PRs across the workspace.", placement: { kind: "sidebar" } },
);

export const SAMPLE_PLUGINS: UserPlugin[] = [OPEN_PRS, CHECKLIST, DASHBOARD, BUG_FORM, SPRINT, MEDIA];

/**
 * The engine's plugins/ for the open workspace: the list, each plugin whole, and
 * the operator's switch, delete, saves and actions. Every list read starts
 * again from [plugins] and [extra], so each story mounts on the same list.
 */
export function pluginAsks(plugins: UserPlugin[] = SAMPLE_PLUGINS, extra: UserPluginSummary[] = []): Asks {
  let kept: UserPluginSummary[] = [];
  const list = () => ({ type: "plugins" as const, workspaceDir: WORKSPACE_DIR, plugins: kept });
  return {
    plugins: () => {
      kept = [...plugins.map((m) => summaryOf(m)), ...extra];
      return list();
    },
    plugin: (body) => {
      const plugin = plugins.find((m) => m.id === body.pluginId);
      return plugin ? { type: "plugin", workspaceDir: WORKSPACE_DIR, plugin } : { ok: false, reason: `no plugin ${body.pluginId}`, code: "unknownPlugin" };
    },
    setPluginEnabled: (body) => {
      kept = kept.map((m) => (m.id === body.pluginId ? { ...m, enabled: body.enabled } : m));
      return list();
    },
    deletePlugin: (body) => {
      kept = kept.filter((m) => m.id !== body.pluginId);
      return list();
    },
    savePluginData: (body) => ({ type: "pluginSaved", workspaceDir: WORKSPACE_DIR, pluginId: body.pluginId, revision: body.revision + 1 }),
    pluginAction: () => ({ type: "ok" }),
  };
}

/** Reads the plugin list once the story is on screen, as the workspace window does when it opens (`startUserPlugins`). */
function PluginList(props: { children: ReactNode }) {
  useEffect(() => void loadUserPlugins(), []);
  return <>{props.children}</>;
}

/** [PluginList] as a decorator. The list lives beside the store, so a story that shows no list never reads one. */
export const withPluginList: Decorator = (Story) => (
  <PluginList>
    <Story />
  </PluginList>
);

type Built = { surface: SurfaceModel<ReactCatalogComponent> } | { error: string };

const logAction = action("plugin action");
const logData = action("plugin data");

/**
 * One A2UI surface on the deck catalog, built as PluginPanel builds a plugin's
 * (strict validation, the same envelope), without the plugin list or the engine.
 * The catalog's components are A2UI implementations rather than React ones,
 * so this is how a story shows each on its own. Actions and data changes go
 * to the Actions panel; [showData] prints the data model as it changes, and
 * [showActions] prints each action sent (its name and context), newest last.
 */
export function PluginSurface(props: { components: Component[]; dataModel?: Record<string, unknown>; showData?: boolean; showActions?: boolean; width?: number }) {
  const { components, dataModel = {}, showData = false, showActions = false, width = 380 } = props;
  const key = JSON.stringify([components, dataModel]);
  const [built, setBuilt] = useState<Built | null>(null);
  const [data, setData] = useState<unknown>(dataModel);
  const [sent, setSent] = useState<{ name: string; context?: unknown }[]>([]);
  useEffect(() => {
    const errors: string[] = [];
    setSent([]);
    const heard = (a: ActionPayload) => {
      logAction(a);
      setSent((was) => [...was, { name: a.name, context: a.context }]);
    };
    const processor = new MessageProcessor<ReactCatalogComponent>([deckCatalog], heard, {
      version: "v1.0",
      validationConfig: STRICT_VALIDATION,
      reportErrorsOnly: true,
      errorHandler: (e) => errors.push(e.error.path ? `${e.error.path}: ${e.error.message}` : e.error.message),
    });
    processor.processMessages([createSurfaceOf("story", components, dataModel) as unknown as ProcessableMessage]);
    const surface = processor.getSurface(pluginSurfaceId("story"));
    if (errors.length > 0 || !surface) {
      setBuilt({ error: errors[0] ?? "no surface" });
      return () => processor.dispose();
    }
    setData(surface.dataModel.get("/"));
    const watched = surface.dataModel.subscribe("/", () => {
      const now = surface.dataModel.get("/");
      logData(now);
      setData(structuredClone(now));
    });
    setBuilt({ surface });
    return () => {
      watched.unsubscribe();
      processor.dispose();
    };
    // Rebuilt only when the layout or the starting data changes, as a panel is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return (
    <div style={{ width, display: "flex", flexDirection: "column", background: "var(--cs-bg)", border: "1px solid var(--cs-border)", borderRadius: "var(--cs-radius-xl)", overflow: "hidden" }}>
      <div className={panelStyles.body} data-surface="plugin-story">
        {built && "error" in built && <pre data-state="plugin-error">{built.error}</pre>}
        {built && "surface" in built && <A2uiSurface surface={built.surface} />}
      </div>
      {showData && (
        <pre data-state="plugin-data" style={{ margin: 0, padding: "var(--cs-space-sm) var(--cs-space-lg)", borderTop: "1px solid var(--cs-border)", font: "var(--cs-text-tiny) ui-monospace, monospace", color: "var(--cs-text-secondary)", whiteSpace: "pre-wrap" }}>
          {JSON.stringify(data, null, 2)}
        </pre>
      )}
      {showActions && (
        <pre data-state="plugin-actions" style={{ margin: 0, padding: "var(--cs-space-sm) var(--cs-space-lg)", borderTop: "1px solid var(--cs-border)", font: "var(--cs-text-tiny) ui-monospace, monospace", color: "var(--cs-text-secondary)", whiteSpace: "pre-wrap" }}>
          {JSON.stringify(sent)}
        </pre>
      )}
    </div>
  );
}

/**
 * An installed plugin that adds to the app's menus, thread rows and
 * composers: what docs/plugins/examples/standup shows end to end. Stories
 * put it in the plugin store with `withPointsPlugin`; nothing runs it, so a
 * click only goes to a frame that is not there.
 */
export const POINTS_PLUGIN: InstalledPlugin = {
  manifest: {
    format: "commandslate.plugin/1",
    id: "standup",
    name: "Standup",
    version: "1.0.0",
    icon: "calendar",
    main: ["main.js"],
    permissions: { threads: "read" },
    contributes: {
      commands: [{ id: "write-standup", title: "Standup: write today's" }],
      menus: [
        { id: "summarise", title: "Add to standup", icon: "list-plus", where: ["thread", "message", "file", "repo", "teammate", "terminal"] },
        { id: "blocker", title: "Mark as a blocker", where: ["thread", "message"] },
      ],
      rowActions: [{ id: "flag", title: "Flag for standup", icon: "flag" }],
      composer: [{ id: "insert", title: "Insert standup", icon: "calendar" }],
      slashCommands: [
        { name: "standup", description: "Writes today's standup from this thread" },
        { name: "standup-for", description: "Writes a standup for one teammate", args: "<name>" },
      ],
    },
  },
  dir: "/Users/sample/.commandslate/plugins/standup",
  enabled: true,
  runs: true,
  installedAt: "2026-12-01T09:00:00.000Z",
};

/** The points plugin installed, for the story and gone after it. */
export const withPointsPlugin: Decorator = (Story) => {
  putPlugins({ installed: [POINTS_PLUGIN], stalled: {} });
  useEffect(() => () => putPlugins({ installed: null }), []);
  return <Story />;
};
