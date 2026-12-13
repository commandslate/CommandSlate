import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { useEffect } from "react";

import { mocked, type BridgeMock } from "../../.storybook/mocks/index.ts";
import { appSettingsAsks } from "../../.storybook/mocks/settingsEngine.tsx";
import { reviewBridge, reviewStore } from "../../.storybook/samples/review.ts";
import type { InstalledPlugin, PluginManifest } from "../shared/plugins.ts";
import { App } from "./App.tsx";
import { putPlugins } from "./plugins/_lib/plugins.ts";
import { showSettings } from "./store.ts";

/**
 * The whole window, staged for the website's mods stills
 * (e2e/stills/staged.spec.ts): Settings > Plugins with three mods installed,
 * and a page one of them adds, as its logic last drew it. No mod runs: each
 * page is seeded straight into the plugin store.
 */

type Component = Record<string, unknown>;

const manifest = (m: Omit<PluginManifest, "format">): PluginManifest => ({ format: "commandslate.plugin/1", ...m });

const installed = (m: PluginManifest, more: Partial<InstalledPlugin> = {}): InstalledPlugin => ({
  manifest: m,
  dir: `/Users/sample/.commandslate/plugins/${m.id}`,
  enabled: true,
  runs: false,
  installedAt: "2026-12-01T09:00:00.000Z",
  ...more,
});

const SHIP_ROOM = manifest({
  id: "ship-room",
  name: "Ship room",
  version: "0.3.0",
  description: "This week's releases: deploys, failing checks and who is on call.",
  author: "Made by an agent in Northwind",
  icon: { lucide: "rocket", material: "rocket_launch", phosphor: "rocket" },
  permissions: { threads: "read" },
  contributes: { pages: [{ id: "today", title: "Ship room", icon: { lucide: "rocket", material: "rocket_launch", phosphor: "rocket" } }] },
});

const PLUGINS: InstalledPlugin[] = [
  installed(
    manifest({
      id: "issues",
      name: "Issues",
      version: "1.5.1",
      description: "Your Linear, Jira and GitHub issues, with threads and status rules.",
      author: "CommandSlate",
      icon: { lucide: "ticket", material: "confirmation_number", phosphor: "ticket" },
      contributes: { pages: [{ id: "issues", title: "Issues", icon: { lucide: "ticket", material: "confirmation_number", phosphor: "ticket" } }] },
    }),
    { bundled: true },
  ),
  installed(SHIP_ROOM, { source: { git: "https://git.example.com/northwind/ship-room.git", commit: "4f2a9c1", follow: true } }),
  installed(
    manifest({
      id: "theme-harbour",
      name: "Harbour",
      version: "1.0.0",
      description: "A deep sea-blue theme with rounder corners.",
      author: "Made by an agent in Northwind",
      contributes: { themes: ["harbour"] },
    }),
  ),
];

const text = (id: string, value: string, more: Component = {}): Component => ({ id, component: "Text", text: value, ...more });

/** The Ship room's page: four figures, a week of deploys, the releases on a board and what happened today. */
const SHIP_ROOM_PAGE: Component[] = [
  { id: "root", component: "Page", title: "Ship room", sub: "Week 50 · 4 services", actions: ["a_ask", "a_refresh"], ruled: true, children: ["body"] },
  { id: "a_ask", component: "Action", label: "Ask the Builder", icon: "bot", variant: "primary", name: "askBuilder" },
  { id: "a_refresh", component: "Action", label: "Refresh", icon: "refresh-cw", iconOnly: true, name: "refresh" },
  { id: "body", component: "Column", children: ["stats", "middle", "board_card"], align: "stretch" },
  { id: "stats", component: "Row", children: ["s_deploys", "s_failing", "s_lead", "s_oncall"] },
  { id: "s_deploys", component: "Stat", label: "Deploys this week", value: "38", caption: "up 9 on last week", tone: "success", weight: 1 },
  { id: "s_failing", component: "Stat", label: "Failing checks", value: "2", caption: "both on acme-web", tone: "danger", weight: 1 },
  { id: "s_lead", component: "Stat", label: "Lead time", value: "3.4 h", caption: "was 5.1 h", tone: "info", weight: 1 },
  { id: "s_oncall", component: "Stat", label: "On call", value: "Priya", caption: "until Friday 18:00", weight: 1 },
  { id: "middle", component: "Row", children: ["chart_card", "today_card"] },
  { id: "chart_card", component: "Card", child: "chart", weight: 3 },
  {
    id: "chart",
    component: "Chart",
    type: "area",
    title: "Deploys by day",
    x: "day",
    stacked: true,
    height: 240,
    series: [
      { key: "api", label: "acme-api" },
      { key: "web", label: "acme-web" },
      { key: "mobile", label: "acme-mobile" },
    ],
    data: { "@path": "/deploys" },
  },
  { id: "today_card", component: "Card", child: "today", weight: 2 },
  { id: "today", component: "Column", children: ["today_title", "timeline"] },
  text("today_title", "#### Today"),
  { id: "timeline", component: "Timeline", items: { "@path": "/today" } },
  { id: "board_card", component: "Card", child: "board" },
  {
    id: "board",
    component: "Board",
    label: "Releases",
    columns: [
      { id: "building", title: "Building" },
      { id: "review", title: "In review" },
      { id: "staging", title: "On staging" },
      { id: "live", title: "Live" },
    ],
    cards: { "@path": "/releases" },
    columnKey: "stage",
    titleKey: "title",
    captionKey: "repo",
    kickerKey: "key",
  },
];

const SHIP_ROOM_DATA = {
  deploys: [
    { day: "Mon", api: 3, web: 2, mobile: 1 },
    { day: "Tue", api: 4, web: 3, mobile: 1 },
    { day: "Wed", api: 2, web: 5, mobile: 2 },
    { day: "Thu", api: 5, web: 4, mobile: 1 },
    { day: "Fri", api: 3, web: 1, mobile: 1 },
  ],
  today: [
    { title: "acme-api 4.2.0 live", time: "09:12", body: "Rate limits on the public API", tone: "success" },
    { title: "Sign-in test failing on Safari", time: "10:40", body: "acme-web · the Builder is on it", tone: "danger" },
    { title: "acme-mobile 2.8 to staging", time: "11:05", tone: "info" },
    { title: "Changelog misses #409", time: "11:30", body: "Reviewer left a note", tone: "warning" },
  ],
  releases: [
    { key: "NW-212", title: "Offline drafts", repo: "acme-mobile", stage: "building" },
    { key: "NW-219", title: "Safari sign-in fix", repo: "acme-web", stage: "building" },
    { key: "NW-205", title: "Invoice PDFs", repo: "acme-api", stage: "review" },
    { key: "NW-198", title: "Dark mode settings", repo: "acme-mobile", stage: "staging" },
    { key: "NW-201", title: "Search by tag", repo: "acme-web", stage: "staging" },
    { key: "NW-190", title: "Public API rate limits", repo: "acme-api", stage: "live" },
  ],
};

/** The mods in the plugin store, the Ship room's page drawn, before the window mounts. */
const withMods: Decorator = (Story) => {
  putPlugins({
    installed: PLUGINS,
    surfaces: { "ship-room/today": { components: Object.fromEntries(SHIP_ROOM_PAGE.map((c) => [String(c.id), c])), version: 1, data: SHIP_ROOM_DATA, dataVersion: 1 } },
  });
  return <Story />;
};

const meta = {
  title: "Stills/Mods",
  component: App,
  tags: ["!test"],
  parameters: { layout: "fullscreen" },
  decorators: [
    withMods,
    (Story) => (
      <div style={{ position: "fixed", inset: 0, display: "flex", flexDirection: "column" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The review window's engine, answering Settings and listing the mods. */
const bridge = (): BridgeMock => {
  const base = reviewBridge();
  return { ask: { ...appSettingsAsks, ...base.ask }, methods: { plugins: async () => PLUGINS } };
};

/** Settings > Plugins: three mods installed, each with its switch on. */
export const Settings: Story = {
  decorators: [
    (Story) => {
      // Opened once the window is up, as the gear would: Settings reads its page then.
      useEffect(() => showSettings(true, "plugins"), []);
      return <Story />;
    },
  ],
  parameters: mocked({ store: reviewStore(), bridge: bridge() }),
};

/** The Ship room, a page an agent made, open in the window's middle. */
export const ShipRoom: Story = { parameters: mocked({ store: { ...reviewStore(), view: "plugin:ship-room/today" }, bridge: bridge() }) };
