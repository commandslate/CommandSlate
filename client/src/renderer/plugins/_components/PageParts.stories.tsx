import { A2uiSurface, type ReactCatalogComponent } from "@a2ui/react";
import { MessageProcessor, STRICT_VALIDATION, type ProcessableMessage, type SurfaceModel } from "@a2ui/web_core/v1_0";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useMemo, useState } from "react";

import githubMark from "../../../../bundled-plugins/issues/assets/github.svg?inline";
import jiraMark from "../../../../bundled-plugins/issues/assets/jira.svg?inline";
import linearMark from "../../../../bundled-plugins/issues/assets/linear.svg?inline";
import { PROTOCOL_VERSION } from "../_lib/limits.ts";
import { PAGE_CATALOG_ID, pageCatalog } from "../_lib/pageCatalog.ts";
import { PageContextValue, type PageContext } from "../_lib/pageContext.ts";

type ViewMode = "list" | "board" | "insights" | "choose" | "clear" | "loadingList" | "loadingBoard" | "loadingInsights";

const MARKS = {
  linear: { image: linearMark, name: "Linear", color: "#5e6ad2" },
  jira: { image: jiraMark, name: "Jira", color: "#2684ff" },
  github: { image: githubMark, name: "GitHub" },
};

const VALIDATION = { ...STRICT_VALIDATION, allowOrphanComponents: true };
const asMessage = (m: object) => m as unknown as ProcessableMessage;

const SAMPLE_ISSUES = [
  {
    id: "lin:1",
    key: "GA-1308",
    title: "CSV broadcast sender: new Vue 3 UI + comms API for adhoc email/SMS to uploaded lists",
    stateName: "In Progress",
    stateType: "started",
    stateColor: "#f59e0b",
    priority: 2,
    team: "GRO API",
    labels: ["Feature"],
    thread: "CSV broadcast sender: new Vue 3 UI + comms API for adhoc email/SMS to uploaded lists",
    updatedAt: "2026-12-09T11:03:00.000Z",
  },
  {
    id: "lin:2",
    key: "GA-1247",
    title: "Documents API: new documents microservice as the single store for app and analytics",
    stateName: "In Progress",
    stateType: "started",
    stateColor: "#f59e0b",
    priority: 3,
    team: "GRO API",
    labels: ["Platform"],
    thread: null,
    updatedAt: "2026-12-01T23:28:00.000Z",
  },
  {
    id: "lin:3",
    key: "COM-225",
    title: "Ship the Issues mod inside CommandSlate, installed and on by default",
    stateName: "To Do",
    stateType: "unstarted",
    stateColor: "#94a3b8",
    priority: 1,
    team: "CommandSlate",
    labels: ["Release"],
    thread: "Ship the Issues mod inside CommandSlate, installed and on by default",
    updatedAt: "2026-12-09T04:00:00.000Z",
  },
];

function buildIssuesPage(view: ViewMode) {
  const out: Record<string, unknown>[] = [];
  const add = (c: Record<string, unknown>) => {
    out.push(c);
    return String(c.id);
  };

  // Signed in, but this space shows no account yet: the mod's tracker picker.
  if (view === "choose") {
    const choose = add({
      id: "choose",
      component: "ConnectPage",
      headline: "Pick this space’s trackers",
      lead: "You’re signed in, but this space doesn’t show any account yet. Turn one on and its issues assigned to you appear here; other spaces keep their own choice.",
      providers: [
        { id: "lin", mark: MARKS.linear, title: "Gro Health", about: "Linear", context: { site: "lin", shown: true } },
        { id: "jira", mark: MARKS.jira, title: "grohealth.atlassian.net", about: "Jira", context: { site: "jira", shown: true } },
        { id: "gh", mark: MARKS.github, title: "kieran-builds", about: "GitHub", context: { site: "gh", shown: true } },
      ],
      connectLabel: "Show here",
      cancelLabel: "Cancel",
      actionName: "show",
      more: [{ label: "Connect another tracker", name: "accounts" }],
    });
    add({ id: "a_accounts", component: "Action", label: "Accounts", icon: "users", iconOnly: true, name: "accounts", marks: [MARKS.linear, MARKS.jira, MARKS.github] });
    add({ id: "root", component: "Page", title: "Issues", sub: "no tracker in this space", actions: ["a_accounts"], ruled: true, children: [choose] });
    return { components: out, data: {} };
  }

  // The first read under way: the view's own shape, the refresh spinning.
  if (view === "loadingList" || view === "loadingBoard" || view === "loadingInsights") {
    const shape = view === "loadingBoard" ? { variant: "board", lines: 4 } : view === "loadingInsights" ? { variant: "cards", lines: 4 } : { variant: "list", lines: 7 };
    const sk = add({ id: "sk", component: "Skeleton", ...shape, label: "Loading issues…" });
    add({ id: "a_new", component: "Action", label: "New issue", icon: "plus", variant: "primary", name: "newIssue" });
    add({ id: "a_accounts", component: "Action", label: "Accounts", icon: "users", iconOnly: true, name: "accounts", marks: [MARKS.linear, MARKS.jira] });
    add({ id: "a_refresh", component: "Action", label: "Refresh", icon: "refresh-cw", iconOnly: true, disabled: true, spinning: true, name: "refresh" });
    add({ id: "root", component: "Page", title: "Issues", sub: "Loading issues…", actions: ["a_new", "a_accounts", "a_refresh"], ruled: true, children: [sk] });
    return { components: out, data: {} };
  }

  const actions = [
    add({ id: "a_new", component: "Action", label: "New issue", icon: "plus", variant: "primary", name: "newIssue" }),
    ...(view === "list" ? [add({ id: "a_group", component: "Action", label: "Show as one list", icon: "list", iconOnly: true, name: "group" })] : []),
    add({ id: "a_accounts", component: "Action", label: "Accounts", icon: "users", iconOnly: true, name: "accounts", marks: [MARKS.linear, MARKS.jira] }),
    add({ id: "a_refresh", component: "Action", label: "Refresh", icon: "refresh-cw", iconOnly: true, name: "refresh" }),
  ];

  const viewControls = [
    add({
      id: "view_mode",
      component: "SegmentedControl",
      options: [
        { label: "List", value: "list" },
        { label: "Board", value: "board" },
        { label: "Insights", value: "insights" },
      ],
      value: { "@path": "/view" },
    }),
  ];
  if (view === "list") {
    viewControls.push(
      add({
        id: "sort_mode",
        component: "Select",
        options: [
          { label: "Recently updated", value: "updated" },
          { label: "Highest priority", value: "priority" },
          { label: "Issue key", value: "key" },
        ],
        value: { "@path": "/sort" },
      }),
    );
  }
  viewControls.push(add({ id: "hk_new", component: "Hotkey", keys: "mod+alt+n", label: "New issue", action: { event: { name: "newIssue" } } }));

  // With nothing assigned, the mod drops the filter row: nothing to search or view another way.
  const children: string[] = view === "clear" ? [] : [
    add({
      id: "filters",
      component: "FilterBar",
      search: "",
      searchPlaceholder: "Search issues",
      toggles: [
        { filter: "stage", value: "started", label: "In progress", count: 5, on: true, color: "#f2c94c" },
        { filter: "stage", value: "unstarted", label: "To do", count: 14, on: false },
      ],
      menus: [
        { filter: "team", all: "All teams", value: "GRO API", facets: [{ value: "GRO API", count: 2 }, { value: "CommandSlate", count: 1 }] },
        { filter: "status", all: "All statuses", value: null, facets: [{ value: "In Progress", count: 2 }, { value: "To Do", count: 1 }] },
      ],
      clearLabel: "Clear filters",
      filtered: false,
      end: viewControls,
    }),
  ];

  if (view === "clear") {
    children.push(
      add({
        id: "empty_state",
        component: "EmptyState",
        icon: "check",
        title: "All clear",
        body: "Nothing open is assigned to you in Linear or Jira. Enjoy it, or file the next one.",
        actionLabel: "New issue",
        action: { event: { name: "newIssue" } },
        secondaryLabel: "Refresh",
        secondaryAction: { event: { name: "refresh" } },
      }),
    );
  } else if (view === "list") {
    const list: string[] = [
      add({ id: "s_0", component: "SectionHeader", title: "In Progress", count: 2, color: "#f59e0b" }),
      ...SAMPLE_ISSUES.filter((i) => i.stateType === "started").map((i, n) =>
        add({
          id: `r_s_${n}`,
          component: "ItemRow",
          item: i.id,
          itemKey: i.key,
          title: i.title,
          priority: i.priority,
          tags: i.labels.map((name) => ({ name, color: "#8b5cf6" })),
          subline: i.team,
          ...(i.thread ? { thread: "Thread", threadHint: `In thread: ${i.thread}` } : {}),
          updatedAt: i.updatedAt,
        }),
      ),
      add({ id: "s_1", component: "SectionHeader", title: "To Do", count: 1, color: "#94a3b8" }),
      ...SAMPLE_ISSUES.filter((i) => i.stateType === "unstarted").map((i, n) =>
        add({
          id: `r_u_${n}`,
          component: "ItemRow",
          item: i.id,
          itemKey: i.key,
          title: i.title,
          priority: i.priority,
          tags: i.labels.map((name) => ({ name, color: "#3b82f6" })),
          subline: i.team,
          ...(i.thread ? { thread: "Thread", threadHint: `In thread: ${i.thread}` } : {}),
          updatedAt: i.updatedAt,
        }),
      ),
    ];
    children.push(add({ id: "split", component: "Split", children: list, empty: "", listName: "issues" }));
  } else if (view === "board") {
    children.push(
      add({
        id: "board",
        component: "Board",
        label: "Issues by stage",
        columns: [
          { id: "backlog", title: "Backlog" },
          { id: "unstarted", title: "To do" },
          { id: "started", title: "In progress" },
        ],
        cards: { "@path": "/boardCards" },
        moveAction: { event: { name: "boardMove" } },
        cardAction: { event: { name: "openBoardCard" } },
      }),
    );
  } else {
    children.push(
      add({
        id: "card_stats",
        component: "Card",
        child: add({
          id: "insights_stats",
          component: "Row",
          align: "stretch",
          children: [
            add({ id: "stat_open", component: "Stat", label: "Open", value: "3", caption: "1 account", tone: "neutral", weight: 1 }),
            add({ id: "stat_started", component: "Stat", label: "In progress", value: "2", caption: "67% of these", tone: "info", weight: 1 }),
            add({ id: "stat_urgent", component: "Stat", label: "Urgent & high", value: "2", caption: "1 urgent", tone: "danger", weight: 1 }),
            add({ id: "stat_threads", component: "Stat", label: "In threads", value: "2", caption: "with a thread", tone: "success", weight: 1 }),
          ],
        }),
      }),
      add({
        id: "insights_charts_top",
        component: "Row",
        align: "stretch",
        children: [
          add({
            id: "card_chart_stage",
            component: "Card",
            weight: 1,
            child: add({ id: "chart_stage", component: "Chart", type: "donut", title: "By workflow stage", data: { "@path": "/chartStages" }, x: "stage", series: [{ key: "count", label: "Issues" }], height: 220 }),
          }),
          add({
            id: "card_chart_priority",
            component: "Card",
            weight: 1,
            child: add({ id: "chart_priority", component: "Chart", type: "bar", title: "By priority", data: { "@path": "/chartPriorities" }, x: "priority", series: [{ key: "count", label: "Issues" }], height: 220 }),
          }),
        ],
      }),
      add({
        id: "insights_bottom_row",
        component: "Row",
        align: "stretch",
        children: [
          add({
            id: "card_timeline",
            component: "Card",
            weight: 2,
            child: add({
              id: "tl_col",
              component: "Column",
              children: [
                add({ id: "tl_heading", component: "Text", text: "### Recent activity" }),
                add({ id: "tl_items", component: "Timeline", items: { "@path": "/timeline" } }),
              ],
            }),
          }),
          add({
            id: "card_summary",
            component: "Card",
            weight: 1,
            child: add({
              id: "sum_col",
              component: "Column",
              children: [
                add({ id: "sum_heading", component: "Text", text: "### Workload summary" }),
                add({ id: "sum_kv", component: "KeyValue", items: { "@path": "/summaryFacts" } }),
              ],
            }),
          }),
        ],
      }),
    );
  }

  add({ id: "root", component: "Page", title: "Issues", sub: view === "clear" ? "none open" : "3 open", actions, ruled: true, children });

  return {
    components: out,
    data: {
      view,
      sort: "updated",
      boardCards: SAMPLE_ISSUES.map((i) => ({ id: i.id, column: i.stateType, kicker: [i.key, i.priority === 1 ? "Urgent" : i.priority === 2 ? "High" : null].filter(Boolean).join(" · "), title: i.title, caption: [i.team, i.thread ? "Thread" : null].filter(Boolean).join(" · ") })),
      chartStages: [
        { stage: "In progress", count: 2 },
        { stage: "To do", count: 1 },
      ],
      chartPriorities: [
        { priority: "Urgent", count: 1 },
        { priority: "High", count: 1 },
        { priority: "Medium", count: 1 },
        { priority: "Low", count: 0 },
      ],
      timeline: SAMPLE_ISSUES.map((i) => ({ title: `${i.key} · ${i.title}`, time: i.updatedAt, body: i.team, tone: i.priority === 1 ? "danger" : "info" })),
      summaryFacts: [
        { label: "Active accounts", value: 1 },
        { label: "Teams & repositories", value: 2 },
        { label: "Blocked issues", value: 0 },
        { label: "Last synced", value: "11:03" },
      ],
    },
  };
}

function IssuesPageDemo(props: { initialView: ViewMode }) {
  const [view, setView] = useState<ViewMode>(props.initialView);
  const [state, setState] = useState<{ surface: SurfaceModel<ReactCatalogComponent> } | { error: string } | null>(null);
  const surfaceId = "story:issues-page";

  const ctx = useMemo<PageContext>(
    () => ({ plugin: "issues", surface: "issues", emit: () => undefined, request: () => Promise.resolve(null) }),
    [],
  );

  useEffect(() => {
    const errors: string[] = [];
    const processor = new MessageProcessor<ReactCatalogComponent>([pageCatalog], () => undefined, {
      version: "v1.0",
      validationConfig: VALIDATION,
      reportErrorsOnly: true,
      errorHandler: (e) => errors.push(e.error.path ? `${e.error.path}: ${e.error.message}` : e.error.message),
    });
    const { components, data } = buildIssuesPage(view);
    processor.processMessages([
      asMessage({ version: PROTOCOL_VERSION, createSurface: { surfaceId, catalogId: PAGE_CATALOG_ID, sendDataModel: true, dataModel: data } }),
      asMessage({ version: PROTOCOL_VERSION, updateComponents: { surfaceId, components } }),
    ]);
    const surface = processor.getSurface(surfaceId);
    if (errors.length > 0 || !surface) {
      setState({ error: errors[0] ?? "no surface" });
      return () => processor.dispose();
    }
    const watch = surface.dataModel.subscribe?.("/view", (next) => {
      if (next === "list" || next === "board" || next === "insights") setView(next);
    });
    setState({ surface });
    return () => {
      watch?.unsubscribe?.();
      processor.dispose();
    };
  }, [view]);

  return (
    <div style={{ height: "100vh", display: "flex", background: "var(--cs-bg)" }}>
      <PageContextValue.Provider value={ctx}>
        {state && "error" in state && <pre style={{ padding: 16, color: "var(--cs-danger-text)" }}>{state.error}</pre>}
        {state && "surface" in state && <A2uiSurface surface={state.surface} />}
      </PageContextValue.Provider>
    </div>
  );
}

const meta = {
  title: "Plugins/Page",
  component: IssuesPageDemo,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof IssuesPageDemo>;

export default meta;
type Story = StoryObj<typeof meta>;

export const IssuesList: Story = { args: { initialView: "list" } };
export const IssuesInsights: Story = { args: { initialView: "insights" } };
export const IssuesBoard: Story = { args: { initialView: "board" } };
export const IssuesChooseTrackers: Story = { args: { initialView: "choose" } };
export const IssuesAllClear: Story = { args: { initialView: "clear" } };
export const IssuesLoadingList: Story = { args: { initialView: "loadingList" } };
export const IssuesLoadingBoard: Story = { args: { initialView: "loadingBoard" } };
export const IssuesLoadingInsights: Story = { args: { initialView: "loadingInsights" } };
