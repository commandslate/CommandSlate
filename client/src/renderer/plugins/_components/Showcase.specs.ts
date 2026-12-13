// Composed plugins built from the deck catalog the way an agent would save
// them with plugin_save: each is the tool's arguments whole (id, name,
// description, icon, components, dataModel). Showcase.stories.tsx draws and
// plays them; Showcase.dom.test.ts runs every one through the client's strict
// deck validation, and the engine's plugin guard reads the same specs from
// Showcase.fixtures.json, so the examples are conformance tests too.

type Component = Record<string, unknown>;

/** One plugin, as plugin_save takes it. */
export type ShowcaseSpec = {
  id: string;
  name: string;
  description: string;
  icon: string;
  components: Component[];
  dataModel: Record<string, unknown>;
};

const at = (path: string) => ({ "@path": path });
const text = (id: string, value: unknown, more: Component = {}): Component => ({ id, component: "Text", text: value, ...more });
const event = (name: string, userMessage: string, context?: Component) => ({ event: { name, userMessage, ...(context ? { context } : {}) } });
const button = (id: string, label: string, action: Component, more: Component = {}): Component[] => [
  { id, component: "Button", child: `${id}_label`, action, ...more },
  text(`${id}_label`, label),
];
const format = (value: string) => ({ "@call": "formatString", args: { value } });

/** 1. A release on one screen: its facts, history, the changelog diff, the time to the freeze, and what to do next. */
export const RELEASE_DASHBOARD: ShowcaseSpec = {
  id: "release-dashboard",
  name: "Release 4.3",
  description: "Where release 4.3 stands: facts, history, changelog and the code freeze.",
  icon: "notifications",
  components: [
    { id: "root", component: "Column", children: ["head", "freeze", "facts", "tabs"] },
    { id: "head", component: "Row", children: ["title", "state", "actions"], align: "center" },
    text("title", "### Release 4.3", { weight: 1 }),
    { id: "state", component: "Badge", text: at("/state"), tone: "warning" },
    {
      id: "actions",
      component: "Menu",
      label: "Release actions",
      variant: "borderless",
      items: [
        { label: "Tag 4.3.0", action: event("tag_release", "Tag the release", { version: at("/version") }) },
        { label: "Post the notes", action: event("post_notes", "Post the release notes in the channel", { version: at("/version") }) },
        { label: "Copy the changelog link", action: { functionCall: { "@call": "copyText", args: { text: at("/changelogUrl") } } } },
        { label: "Hold the release", danger: true, action: event("hold_release", "Hold the release", { version: at("/version") }) },
      ],
    },
    {
      id: "freeze",
      component: "Timer",
      label: "Code freeze",
      target: at("/freezeAt"),
      action: event("freeze_started", "The code freeze has started", { version: at("/version") }),
    },
    { id: "facts", component: "KeyValue", items: at("/facts") },
    {
      id: "tabs",
      component: "Tabs",
      tabs: [
        { title: "History", child: "history" },
        { title: "Changelog", child: "changelog" },
      ],
    },
    { id: "history", component: "Timeline", items: at("/events") },
    { id: "changelog", component: "DiffBlock", title: "CHANGELOG.md", diff: at("/changelog") },
  ],
  dataModel: {
    version: "4.3.0",
    state: "Release candidate",
    freezeAt: "2027-03-01T17:00:00Z",
    changelogUrl: "https://git.example.com/acme/acme-api/compare/v4.2.0...release/4.3",
    facts: [
      { label: "Branch", value: "release/4.3" },
      { label: "Commits since 4.2", value: 48 },
      { label: "Open blockers", value: 1 },
      { label: "Canary", value: "Healthy" },
    ],
    events: [
      { title: "Branch cut", time: "2026-12-07T10:00:00Z", tone: "info" },
      { title: "Canary at 5%", time: "2026-12-08T14:20:00Z", body: "No new errors after 2 hours.", tone: "success" },
      { title: "Sign-in test flaky on Safari", time: "2026-12-09T08:05:00Z", body: "Blocks the tag until it passes twice.", tone: "warning" },
    ],
    changelog: [
      "@@ -1,4 +1,7 @@",
      " # Changelog",
      " ",
      "+## 4.3.0",
      "+- Rate limit the public API (#412)",
      "+- Retry on timeout (#409)",
      "+",
      " ## 4.2.0",
      "-- Draft: audit log",
      "+- Audit log (#398)",
    ].join("\n"),
  },
};

/** 2. The sprint's cards, filtered by owner and label from a popover, with the counts explained. */
export const SPRINT_BOARD: ShowcaseSpec = {
  id: "sprint-board",
  name: "Sprint 48",
  description: "This sprint's cards by column, filtered by owner and label.",
  icon: "calendarToday",
  components: [
    { id: "root", component: "Column", children: ["bar", "board"] },
    { id: "bar", component: "Row", children: ["heading", "count_tip", "filter"], align: "center" },
    text("heading", "### Sprint 48", { weight: 1 }),
    { id: "count_tip", component: "Tooltip", text: "2 in progress, 1 done. The sprint ends Friday.", child: "count" },
    { id: "count", component: "Badge", text: at("/countText"), tone: "info" },
    { id: "filter", component: "Popover", label: "Filter", content: "filter_form" },
    { id: "filter_form", component: "Column", children: ["owners", "labels"] },
    {
      id: "owners",
      component: "Select",
      label: "Owners",
      placeholder: "Anyone",
      multiple: true,
      options: [
        { label: "Sam Rivera", value: "sam" },
        { label: "Ana Lopez", value: "ana" },
        { label: "Lee Chen", value: "lee" },
      ],
      value: at("/filter/owners"),
    },
    { id: "labels", component: "TagInput", label: "Labels", placeholder: "Add a label", suggestions: ["api", "web", "bug", "security"], value: at("/filter/labels") },
    {
      id: "board",
      component: "Board",
      label: "Sprint 48",
      columns: [
        { id: "todo", title: "To do" },
        { id: "doing", title: "Doing" },
        { id: "done", title: "Done" },
      ],
      cards: at("/cards"),
      captionKey: "owner",
      moveAction: event("card_moved", "I moved a card on the sprint board", { title: at("title") }),
      cardAction: event("open_card", "Tell me about this card", { title: at("title") }),
    },
  ],
  dataModel: {
    countText: "5 cards",
    filter: { owners: [], labels: [] },
    cards: [
      { id: "412", title: "Rate limit the API", owner: "Sam", column: "doing" },
      { id: "409", title: "Retry on timeout", owner: "Ana", column: "todo" },
      { id: "415", title: "Sign-in page", owner: "Lee", column: "todo" },
      { id: "418", title: "Cache the session lookup", owner: "Ana", column: "doing" },
      { id: "398", title: "Audit log", owner: "Sam", column: "done" },
    ],
  },
};

/** 3. Open incidents in a table, the picked one's facts and logs in a pane beside it, and a key to acknowledge. */
export const INCIDENT_TRIAGE: ShowcaseSpec = {
  id: "incident-triage",
  name: "Incidents",
  description: "Open incidents, the picked one's logs, and a key to acknowledge it.",
  icon: "warning",
  components: [
    // The Hotkey sits in the root, not the heading's Row: it listens only while focus is in the container holding it.
    { id: "root", component: "Column", children: ["heading", "ack_key", "split"] },
    text("heading", "### 3 open incidents"),
    { id: "ack_key", component: "Hotkey", keys: "mod+shift+a", label: "Acknowledge", action: event("acknowledge", "Acknowledge the picked incident", { incident: at("/picked") }) },
    { id: "split", component: "Splitter", first: "table", second: "detail", value: at("/split"), label: "Incidents and details", direction: "vertical", height: 440 },
    {
      id: "table",
      component: "Table",
      title: "Open incidents",
      rows: at("/incidents"),
      rowKey: "key",
      columns: [
        { key: "key", label: "Incident" },
        { key: "service", label: "Service", sortable: true },
        { key: "age", label: "Open (min)", sortable: true, align: "end" },
      ],
      selection: "single",
      value: at("/picked"),
      rowActions: [{ label: "Page", action: event("page_owner", "Page this service's owner", { incident: at("key"), service: at("service") }) }],
    },
    { id: "detail", component: "Column", children: ["facts", "logs"] },
    { id: "facts", component: "KeyValue", items: at("/detail/facts") },
    { id: "logs", component: "CodeBlock", title: "Last 5 log lines", language: "log", code: at("/detail/logs") },
  ],
  dataModel: {
    split: 0.4,
    picked: "INC-2291",
    incidents: [
      { key: "INC-2291", service: "checkout", age: 14 },
      { key: "INC-2290", service: "search", age: 38 },
      { key: "INC-2288", service: "auth", age: 95 },
    ],
    detail: {
      facts: [
        { label: "Incident", value: "INC-2291" },
        { label: "Severity", value: "SEV-2" },
        { label: "Error rate", value: "4.1%" },
        { label: "Acknowledged", value: "Not yet" },
      ],
      logs: [
        "12:01:07 ERROR checkout POST /pay 502 upstream timed out after 3000 ms",
        "12:01:09 WARN  checkout retrying payment-gw (2 of 3)",
        "12:01:12 ERROR checkout POST /pay 502 upstream timed out after 3000 ms",
        "12:01:15 INFO  payment-gw pool at 64 of 64 connections",
        "12:01:18 ERROR checkout circuit open for payment-gw",
      ].join("\n"),
    },
  },
};

/** 4. Who is on call when: a range to look at, the rota's people, and their shifts on a calendar. */
export const ON_CALL_CALENDAR: ShowcaseSpec = {
  id: "on-call",
  name: "On call",
  description: "Who is on call, and when, for the range you pick.",
  icon: "event",
  components: [
    { id: "root", component: "Column", children: ["range", "people", "calendar"] },
    { id: "range", component: "DateRange", label: "Show", startLabel: "From", endLabel: "To", value: at("/range"), min: "2026-11-01", max: "2027-03-31" },
    { id: "people", component: "Row", children: { path: "/people", componentId: "person" }, align: "center" },
    { id: "person", component: "Avatar", name: at("name"), size: "small", showName: true },
    {
      id: "calendar",
      component: "Calendar",
      label: "On-call rota",
      date: "2026-12-09",
      events: at("/shifts"),
      dayAction: event("plan_day", "Who covers this day?"),
      eventAction: event("open_shift", "Tell me about this shift", { title: at("title") }),
    },
  ],
  dataModel: {
    range: { start: "2026-12-01", end: "2026-12-31" },
    people: [{ name: "Sam Rivera" }, { name: "Ana Lopez" }, { name: "Lee Chen" }],
    shifts: [
      { id: "s1", title: "Sam on call", start: "2026-12-07", end: "2026-12-13", tone: "info" },
      { id: "s2", title: "Ana on call", start: "2026-12-14", end: "2026-12-20", tone: "success" },
      { id: "s3", title: "Lee on call", start: "2026-12-21", end: "2026-12-27", tone: "warning" },
      { id: "s4", title: "Handover", start: "2026-12-14T09:00" },
      { id: "s5", title: "Holiday cover", start: "2026-12-25", tone: "danger" },
    ],
  },
};

/** 5. A deploy in three steps: target, strategy and replicas, then a review before it goes. */
export const DEPLOY_WIZARD: ShowcaseSpec = {
  id: "deploy-wizard",
  name: "Deploy",
  description: "Pick a service, a strategy and replicas, then deploy.",
  icon: "upload",
  components: [
    {
      id: "root",
      component: "Stepper",
      value: at("/step"),
      finishLabel: "Deploy",
      action: event("deploy", "Deploy with these settings", { service: at("/service"), env: at("/env"), strategy: at("/strategy"), replicas: at("/replicas") }),
      steps: [
        { title: "Target", child: "target" },
        { title: "Strategy", child: "strategy_step" },
        { title: "Review", child: "review" },
      ],
    },
    { id: "target", component: "Column", children: ["service", "env"] },
    {
      id: "service",
      component: "Select",
      label: "Service",
      placeholder: "Pick a service",
      options: at("/services"),
      value: at("/service"),
      "@checks": [{ condition: { "@call": "required", args: { value: at("/service") } }, message: "Pick a service to deploy" }],
    },
    {
      id: "env",
      component: "RadioGroup",
      label: "Environment",
      direction: "horizontal",
      options: [
        { label: "Staging", value: "staging" },
        { label: "Production", value: "production" },
      ],
      value: at("/env"),
    },
    { id: "strategy_step", component: "Column", children: ["strategy", "replicas"] },
    {
      id: "strategy",
      component: "SegmentedControl",
      label: "Strategy",
      options: [
        { label: "Rolling", value: "rolling" },
        { label: "Canary", value: "canary" },
        { label: "Blue-green", value: "blue-green" },
      ],
      value: at("/strategy"),
    },
    { id: "replicas", component: "NumberStepper", label: "Replicas", value: at("/replicas"), min: 1, max: 12 },
    { id: "review", component: "Column", children: ["summary", "review_facts"] },
    text("summary", format("Deploy **${/service}** to **${/env}**, ${/strategy}, with ${/replicas} replicas.")),
    { id: "review_facts", component: "KeyValue", items: at("/review") },
  ],
  dataModel: {
    step: 0,
    services: [
      { label: "acme-api", value: "acme-api" },
      { label: "acme-web", value: "acme-web" },
      { label: "acme-worker", value: "acme-worker" },
    ],
    service: "",
    env: "staging",
    strategy: "rolling",
    replicas: 3,
    review: [
      { label: "Image", value: "acme-api:4.3.0-rc.2" },
      { label: "Last deploy", value: "2 days ago" },
      { label: "Migrations", value: "None" },
    ],
  },
};

/** 6. Notification settings folded into sections, with a check on the channel name. */
export const SETTINGS_FORM: ShowcaseSpec = {
  id: "alert-settings",
  name: "Alert settings",
  description: "When and where this thread tells you about failed deploys.",
  icon: "settings",
  components: [
    { id: "root", component: "Column", children: ["sections", "save"] },
    {
      id: "sections",
      component: "Accordion",
      multiple: true,
      items: [
        { title: "Notifications", child: "notify", open: true },
        { title: "Schedule", child: "schedule" },
        { title: "Thresholds", child: "thresholds" },
      ],
    },
    { id: "notify", component: "Column", children: ["failed", "recovered", "channel"] },
    { id: "failed", component: "Switch", label: "Tell me when a deploy fails", value: at("/failed") },
    { id: "recovered", component: "Switch", label: "Tell me when it recovers", value: at("/recovered") },
    {
      id: "channel",
      component: "TextField",
      label: "Channel",
      placeholder: "#deploys",
      value: at("/channel"),
      "@checks": [{ condition: { "@call": "regex", args: { value: at("/channel"), pattern: "^#[a-z0-9-]+$" } }, message: "Start with # and use lowercase letters, digits and dashes" }],
    },
    { id: "schedule", component: "Column", children: ["digest", "quiet"] },
    {
      id: "digest",
      component: "RadioGroup",
      label: "Digest",
      options: [
        { label: "Never", value: "never" },
        { label: "Daily", value: "daily" },
        { label: "Weekly", value: "weekly" },
      ],
      value: at("/digest"),
    },
    { id: "quiet", component: "DateTimeInput", label: "Quiet until", enableDate: true, enableTime: true, min: "2026-12-01T00:00:00", value: at("/quietUntil") },
    { id: "thresholds", component: "Column", children: ["latency", "retries"] },
    { id: "latency", component: "RangeSlider", label: "Alert outside (ms)", min: 0, max: 2000, step: 50, value: at("/latency") },
    {
      id: "retries",
      component: "NumberStepper",
      label: "Retries before alerting",
      min: 0,
      max: 5,
      value: at("/retries"),
    },
    ...button("save", "Save settings", event("save_settings", "Save my alert settings", { failed: at("/failed"), channel: at("/channel"), digest: at("/digest"), retries: at("/retries") }), { variant: "primary" }),
  ],
  dataModel: { failed: true, recovered: false, channel: "#deploys", digest: "daily", quietUntil: "", latency: [100, 800], retries: 2 },
};

/** 7. A pull request: its files, the picked file's diff, and a comment to post. */
export const CODE_REVIEW: ShowcaseSpec = {
  id: "code-review",
  name: "Review #412",
  description: "Read a pull request's diff file by file and leave a comment.",
  icon: "edit",
  components: [
    { id: "root", component: "Column", children: ["title", "split", "comment", "post_row"] },
    text("title", "### #412 Rate limit the public API"),
    { id: "split", component: "Splitter", first: "files", second: "diff", value: 0.45, label: "Files and diff", height: 280 },
    { id: "files", component: "Tree", label: "Changed files", items: at("/files"), value: at("/file"), expandAll: true, action: event("open_file", "Show me this file's diff", { id: at("id") }) },
    { id: "diff", component: "DiffBlock", title: at("/file"), diff: at("/diff") },
    { id: "comment", component: "MarkdownEditor", label: "Comment", placeholder: "Say what to change, and why", rows: 4, value: at("/comment") },
    { id: "post_row", component: "Row", children: ["approve", "post"], justify: "end" },
    ...button("approve", "Approve", event("approve", "Approve #412"), { variant: "borderless" }),
    ...button("post", "Post comment", event("post_comment", "Post my comment on #412", { file: at("/file"), body: at("/comment") }), { variant: "primary" }),
  ],
  dataModel: {
    file: "src/limits.ts",
    comment: "",
    files: [
      {
        id: "src",
        label: "src",
        icon: "folder",
        children: [
          { id: "src/limits.ts", label: "limits.ts", caption: "+6 −1" },
          { id: "src/server.ts", label: "server.ts", caption: "+2" },
        ],
      },
      { id: "test", label: "test", icon: "folder", children: [{ id: "test/limits.test.ts", label: "limits.test.ts", caption: "+18" }] },
    ],
    diff: [
      "@@ -10,7 +10,12 @@ export const LIMITS = {",
      "   burst: 20,",
      "-  perMinute: 600,",
      "+  perMinute: 300,",
      "+  // Keyed by token, not by IP, so a shared office isn't one client.",
      "+  key: (req: Request) => req.token ?? req.ip,",
      " };",
    ].join("\n"),
  },
};

/** 8. A config file edited as YAML beside a live preview, its parsed JSON on a second tab. */
export const CONFIG_EDITOR: ShowcaseSpec = {
  id: "config-editor",
  name: "Deploy config",
  description: "Edit deploy.yaml with a live preview, then apply it.",
  icon: "settings",
  components: [
    { id: "root", component: "Column", children: ["tabs", "apply_row"] },
    {
      id: "tabs",
      component: "Tabs",
      tabs: [
        { title: "Edit", child: "split" },
        { title: "As JSON", child: "json" },
      ],
    },
    { id: "split", component: "Splitter", first: "editor", second: "preview", label: "Editor and preview", height: 280 },
    { id: "editor", component: "CodeEditor", label: "deploy.yaml", language: "yaml", rows: 10, value: at("/yaml") },
    { id: "preview", component: "CodeBlock", title: "Preview", language: "yaml", code: at("/yaml") },
    { id: "json", component: "CodeBlock", title: "deploy.json", language: "json", code: at("/json") },
    { id: "apply_row", component: "Row", children: ["hint", "apply"], align: "center" },
    text("hint", "Applies to staging first.", { variant: "caption", weight: 1 }),
    ...button("apply", "Apply", event("apply_config", "Apply this deploy config", { yaml: at("/yaml") }), { variant: "primary" }),
  ],
  dataModel: {
    yaml: "service: acme-api\nreplicas: 3\nstrategy: canary\nhealth:\n  path: /healthz\n  timeoutMs: 2000\n",
    json: JSON.stringify({ service: "acme-api", replicas: 3, strategy: "canary", health: { path: "/healthz", timeoutMs: 2000 } }, null, 2),
  },
};

/** 9. A runbook's steps, put in order before it runs. */
export const RUNBOOK: ShowcaseSpec = {
  id: "runbook",
  name: "Failover runbook",
  description: "The steps to fail the database over, in the order they run.",
  icon: "check",
  components: [
    { id: "root", component: "Column", children: ["intro", "progress", "steps", "run"] },
    text("intro", "Drag a step, or press Space on its handle and use the arrows, to change the order."),
    { id: "progress", component: "Progress", value: at("/done"), label: "Done" },
    { id: "steps", component: "SortableList", label: "Failover steps", items: at("/steps"), captionKey: "owner", action: event("steps_reordered", "I reordered the failover steps") },
    ...button("run", "Run the next step", event("run_step", "Run the next failover step", { step: at("/steps/0/label") }), { variant: "primary" }),
  ],
  dataModel: {
    done: 0,
    steps: [
      { label: "Freeze writes", owner: "Sam" },
      { label: "Promote the replica", owner: "Ana" },
      { label: "Point the app at the new primary", owner: "Ana" },
      { label: "Check replication lag", owner: "Lee" },
      { label: "Unfreeze writes", owner: "Sam" },
    ],
  },
};

/** 9b. The same runbook once every step has run. */
export const RUNBOOK_DONE: ShowcaseSpec = {
  id: "runbook-done",
  name: "Failover runbook",
  description: "The failover runbook, every step done.",
  icon: "check",
  components: [
    { id: "root", component: "Column", children: ["progress", "empty"] },
    { id: "progress", component: "Progress", value: 1, label: "Done" },
    {
      id: "empty",
      component: "EmptyState",
      icon: "check",
      title: "Failover done",
      body: "All 5 steps ran. The new primary has taken writes for 4 minutes.",
      actionLabel: "Write the summary",
      action: event("write_summary", "Write a summary of the failover"),
    },
  ],
  dataModel: {},
};

/**
 * The chart the metrics plugin draws itself: bars for the hours of the range
 * it is sent, in the theme's accent (red past the limit), under a dashed limit
 * line. Colours are the app's CSS variables, so a theme switch recolours it
 * live; it reports what it drew through its value.
 */
const METRICS_HTML = `<style>
  .plot { position: relative; height: 150px; }
  svg { display: block; width: 100%; height: 100%; overflow: visible; }
  .bar { fill: var(--cs-accent); }
  .bar.over { fill: var(--cs-danger-text); }
  .bar:focus-visible { outline: 2px solid var(--cs-focus-ring); }
  .base { stroke: var(--cs-border); }
  .limit { stroke: var(--cs-danger-text); stroke-dasharray: 4 3; }
  text { fill: var(--cs-text-secondary); font: var(--cs-text-tiny) var(--cs-font-ui); }
  .limit-label { fill: var(--cs-danger-text); }
  p { margin: var(--cs-space-xs) 0 0; color: var(--cs-text-secondary); font-size: var(--cs-text-small); }
</style>
<div class="plot"><svg role="img" aria-label="Requests per hour"></svg></div>
<p id="said">Press a bar to see that hour's slowest requests.</p>
<script>
  const svg = document.querySelector("svg");
  const ns = "http://www.w3.org/2000/svg";
  let theme = null;
  let picked = null;
  const make = (tag, attrs) => {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  };
  function report(rows, range, limitDrawn) {
    const bar = svg.querySelector(".bar:not(.over)");
    canvas.set({
      range,
      drawn: rows.length,
      limitDrawn,
      picked,
      themed: theme && theme.dark ? "dark" : theme ? "light" : null,
      accent: theme ? theme.vars["--cs-accent"] : null,
      barFill: bar ? getComputedStyle(bar).fill : null,
    });
  }
  function draw() {
    const data = canvas.data || {};
    const range = data.range || "6h";
    const rows = (data.series && data.series[range]) || [];
    const limit = data.limit;
    const width = svg.clientWidth || 300;
    const height = svg.clientHeight || 150;
    const top = 14, bottom = height - 18;
    const max = Math.max(1, limit || 0, ...rows.map((r) => r.value)) * 1.05;
    const y = (v) => bottom - (v / max) * (bottom - top);
    const step = width / Math.max(1, rows.length);
    svg.setAttribute("viewBox", "0 0 " + width + " " + height);
    svg.replaceChildren(make("line", { class: "base", x1: 0, x2: width, y1: bottom, y2: bottom }));
    rows.forEach((r, i) => {
      const bar = make("rect", {
        class: "bar" + (limit && r.value > limit ? " over" : ""),
        x: i * step + step * 0.18, width: step * 0.64, y: y(r.value), height: bottom - y(r.value), rx: 2,
        tabindex: 0, role: "button", "aria-label": r.hour + ": " + r.value + " requests",
      });
      const pick = () => {
        picked = r.hour;
        document.getElementById("said").textContent = r.hour + ": " + r.value.toLocaleString() + " requests";
        report(rows, range, !!limit);
        canvas.action("drill", { hour: r.hour, range });
      };
      bar.addEventListener("click", pick);
      bar.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } });
      svg.append(bar);
      // Every other hour labelled once there are many, so the labels never collide.
      if (rows.length <= 6 || i % 2 === 0) {
        const label = make("text", { x: i * step + step / 2, y: height - 4, "text-anchor": "middle" });
        label.textContent = r.hour;
        svg.append(label);
      }
    });
    if (limit) {
      svg.append(make("line", { class: "limit", x1: 0, x2: width, y1: y(limit), y2: y(limit) }));
      // At the start, over the night's short bars, clear of the peak.
      const label = make("text", { class: "limit-label", x: 0, y: y(limit) - 4 });
      label.textContent = "Limit " + limit.toLocaleString();
      svg.append(label);
    }
    report(rows, range, !!limit);
  }
  canvas.on("theme", (t) => { theme = t; draw(); });
  canvas.on("message", () => draw());
  new ResizeObserver(() => draw()).observe(svg);
</script>`;

/** 10. Requests per hour drawn by the plugin's own canvas from the data it is sent, with a range switch. */
export const METRICS_CANVAS: ShowcaseSpec = {
  id: "request-metrics",
  name: "Requests",
  description: "Requests per hour for acme-api, drawn from the latest numbers.",
  icon: "info",
  components: [
    { id: "root", component: "Column", children: ["head", "stats", "chart"] },
    { id: "head", component: "Row", children: ["title", "range"], align: "center" },
    text("title", "### Requests", { weight: 1 }),
    {
      id: "range",
      component: "SegmentedControl",
      label: "Range",
      options: [
        { label: "6h", value: "6h" },
        { label: "12h", value: "12h" },
      ],
      // Inside what the Canvas is sent, so switching it redraws the chart with no round trip.
      value: at("/chart/range"),
    },
    { id: "stats", component: "Row", children: ["peak", "limit"] },
    { id: "peak", component: "Stat", label: "Peak", value: at("/peak"), caption: "at 11:00", tone: "warning" },
    { id: "limit", component: "Stat", label: "Limit", value: "1,200 / h" },
    { id: "chart", component: "Canvas", title: "Requests per hour", height: 200, html: METRICS_HTML, send: at("/chart"), value: at("/view"), actions: ["drill"] },
  ],
  dataModel: {
    peak: "1,340",
    view: {},
    chart: {
      range: "12h",
      limit: 1200,
      series: {
        "6h": [
          { hour: "07:00", value: 420 },
          { hour: "08:00", value: 760 },
          { hour: "09:00", value: 1010 },
          { hour: "10:00", value: 1180 },
          { hour: "11:00", value: 1340 },
          { hour: "12:00", value: 980 },
        ],
        "12h": [
          { hour: "01:00", value: 120 },
          { hour: "02:00", value: 90 },
          { hour: "03:00", value: 80 },
          { hour: "04:00", value: 110 },
          { hour: "05:00", value: 190 },
          { hour: "06:00", value: 260 },
          { hour: "07:00", value: 420 },
          { hour: "08:00", value: 760 },
          { hour: "09:00", value: 1010 },
          { hour: "10:00", value: 1180 },
          { hour: "11:00", value: 1340 },
          { hour: "12:00", value: 980 },
        ],
      },
    },
  },
};

const BUILD_COLUMNS = [
  { key: "name", label: "Build" },
  { key: "status", label: "Result", sortable: true },
  { key: "branch", label: "Branch", sortable: true },
  { key: "mins", label: "Min", sortable: true, align: "end" },
];

/** 11a. Builds still loading: skeletons where the figures and the table will be. */
export const BUILDS_LOADING: ShowcaseSpec = {
  id: "builds-loading",
  name: "Builds",
  description: "Today's CI builds, while they load.",
  icon: "refresh",
  components: [
    { id: "root", component: "Column", children: ["title", "figures", "rows"] },
    text("title", "### Today's builds"),
    { id: "figures", component: "Skeleton", variant: "block", height: 64, label: "Loading the figures" },
    { id: "rows", component: "Skeleton", lines: 5, label: "Loading builds" },
  ],
  dataModel: {},
};

/** 11b. The builds once they arrive: figures over a sortable, paged table. */
export const BUILDS: ShowcaseSpec = {
  id: "builds",
  name: "Builds",
  description: "Today's CI builds, slowest first.",
  icon: "refresh",
  components: [
    { id: "root", component: "Column", children: ["title", "figures", "rows"] },
    text("title", "### Today's builds"),
    { id: "figures", component: "Row", children: ["total", "failed"] },
    { id: "total", component: "Stat", label: "Builds", value: at("/total") },
    { id: "failed", component: "Stat", label: "Failed", value: at("/failed"), caption: at("/failedWhich"), tone: "danger" },
    {
      id: "rows",
      component: "Table",
      title: "Recent runs",
      rows: at("/builds"),
      columns: BUILD_COLUMNS,
      pageSize: 5,
      rowActions: [{ label: "Rerun", action: event("rerun", "Rerun this build", { build: at("name") }) }],
    },
  ],
  dataModel: {
    total: "7",
    failed: "1",
    failedWhich: "#5117 on fix/timeout",
    // Failed first, as the plugin orders them, then newest.
    builds: [
      { id: "b5", name: "#5117", status: "Failed", branch: "fix/timeout", mins: 21 },
      { id: "b1", name: "#5121", status: "Passed", branch: "main", mins: 12 },
      { id: "b2", name: "#5120", status: "Passed", branch: "release/4.3", mins: 18 },
      { id: "b3", name: "#5119", status: "Passed", branch: "feat/limits", mins: 9 },
      { id: "b4", name: "#5118", status: "Passed", branch: "main", mins: 11 },
      { id: "b6", name: "#5116", status: "Passed", branch: "main", mins: 10 },
      { id: "b7", name: "#5115", status: "Passed", branch: "release/4.3", mins: 17 },
    ],
  },
};

/** 11c. No builds today: one way forward. */
export const BUILDS_EMPTY: ShowcaseSpec = {
  id: "builds-empty",
  name: "Builds",
  description: "Today's CI builds, when there are none.",
  icon: "refresh",
  components: [
    { id: "root", component: "Column", children: ["title", "empty"] },
    text("title", "### Today's builds"),
    {
      id: "empty",
      component: "EmptyState",
      icon: "refresh",
      title: "No builds today",
      body: "Nothing has been pushed to a watched branch since midnight.",
      actionLabel: "Build main now",
      action: event("build_main", "Start a build of main"),
    },
  ],
  dataModel: {},
};

/** 12. The team: each person's initials, role and time zone, and a profile card with a way to reach them. */
export const TEAM_DIRECTORY: ShowcaseSpec = {
  id: "team-directory",
  name: "Team",
  description: "Who is on the API team, where they are, and how to reach them.",
  icon: "person",
  components: [
    { id: "root", component: "Column", children: ["title", "people"] },
    text("title", "### API team"),
    { id: "people", component: "List", children: { path: "/people", componentId: "person" } },
    { id: "person", component: "Row", children: ["avatar", "who", "zone_tip", "profile"], align: "center" },
    { id: "avatar", component: "Avatar", name: at("name") },
    { id: "who", component: "Column", children: ["name", "role"], weight: 1 },
    text("name", at("name")),
    text("role", at("role"), { variant: "caption" }),
    { id: "zone_tip", component: "Tooltip", text: at("hours"), child: "zone" },
    { id: "zone", component: "Badge", text: at("zone") },
    { id: "profile", component: "Popover", label: "Profile", variant: "borderless", content: "card" },
    { id: "card", component: "Column", children: ["card_head", "card_facts", "message"] },
    { id: "card_head", component: "Avatar", name: at("name"), size: "large", showName: true },
    { id: "card_facts", component: "KeyValue", items: at("facts") },
    ...button("message", "Message", event("message_person", "Message this person", { name: at("name") }), { variant: "primary" }),
  ],
  dataModel: {
    people: [
      {
        name: "Sam Rivera",
        role: "Tech lead",
        zone: "UTC−5",
        hours: "Works 9:00 to 17:00 in New York",
        facts: [
          { label: "Email", value: "sam@acme.example" },
          { label: "On call", value: "This week" },
          { label: "Reviews this week", value: 7 },
        ],
      },
      {
        name: "Ana Lopez",
        role: "Backend engineer",
        zone: "UTC+1",
        hours: "Works 8:30 to 16:30 in Madrid",
        facts: [
          { label: "Email", value: "ana@acme.example" },
          { label: "On call", value: "No" },
          { label: "Reviews this week", value: 4 },
        ],
      },
      {
        name: "Lee Chen",
        role: "SRE",
        zone: "UTC+8",
        hours: "Works 10:00 to 18:00 in Singapore",
        facts: [
          { label: "Email", value: "lee@acme.example" },
          { label: "On call", value: "No" },
          { label: "Reviews this week", value: 2 },
        ],
      },
    ],
  },
};

/** 13. The review queue: PRs ticked several at a time, filtered by label, with bulk actions in a menu. */
export const PR_QUEUE: ShowcaseSpec = {
  id: "pr-queue",
  name: "Review queue",
  description: "Pull requests waiting on you, with bulk actions.",
  icon: "share",
  components: [
    { id: "root", component: "Column", children: ["bar", "labels", "prs"] },
    { id: "bar", component: "Row", children: ["counts", "bulk"], align: "center" },
    { id: "counts", component: "Row", children: ["waiting", "stale"], weight: 1 },
    { id: "waiting", component: "Badge", text: "4 waiting", tone: "info" },
    { id: "stale", component: "Badge", text: "1 over 3 days", tone: "warning" },
    {
      id: "bulk",
      component: "Menu",
      label: "With picked",
      items: [
        { label: "Approve", action: event("approve_picked", "Approve the picked PRs", { prs: at("/picked") }) },
        { label: "Ask for changes", action: event("request_changes", "Ask for changes on the picked PRs", { prs: at("/picked") }) },
        { label: "Unassign me", danger: true, action: event("unassign", "Take me off the picked PRs", { prs: at("/picked") }) },
      ],
    },
    { id: "labels", component: "TagInput", label: "Only with labels", placeholder: "api, web…", suggestions: ["api", "web", "docs", "security"], allowCustom: false, maxTags: 3, value: at("/labels") },
    {
      id: "prs",
      component: "Table",
      title: "Waiting on you",
      rows: at("/prs"),
      columns: [
        { key: "title", label: "Pull request" },
        { key: "repo", label: "Repo", sortable: true },
        { key: "days", label: "Days", sortable: true, align: "end" },
      ],
      selection: "multiple",
      value: at("/picked"),
    },
  ],
  dataModel: {
    labels: [],
    picked: [],
    prs: [
      { id: "412", title: "Rate limit the public API", repo: "acme-api", days: 1 },
      { id: "409", title: "Retry on timeout", repo: "acme-api", days: 4 },
      { id: "188", title: "Sign-in page redesign", repo: "acme-web", days: 2 },
      { id: "77", title: "Document the limits", repo: "acme-docs", days: 0 },
    ],
  },
};

/** 14. Feature flags per environment, each a switch with what it does on hover. */
export const FEATURE_FLAGS: ShowcaseSpec = {
  id: "feature-flags",
  name: "Feature flags",
  description: "Turn acme-api's feature flags on and off per environment.",
  icon: "settings",
  components: [
    { id: "root", component: "Column", children: ["env", "flags", "rollout", "publish"] },
    {
      id: "env",
      component: "SegmentedControl",
      label: "Environment",
      options: [
        { label: "Dev", value: "dev" },
        { label: "Staging", value: "staging" },
        { label: "Production", value: "production" },
      ],
      value: at("/env"),
    },
    { id: "flags", component: "Column", children: { path: "/flags", componentId: "flag" } },
    { id: "flag", component: "Row", children: ["flag_switch", "flag_tip"], align: "center" },
    { id: "flag_switch", component: "Switch", label: at("name"), value: at("on"), weight: 1 },
    { id: "flag_tip", component: "Tooltip", text: at("about"), child: "flag_icon" },
    { id: "flag_icon", component: "Icon", name: "info" },
    { id: "rollout", component: "Slider", label: "Rollout (%)", min: 0, max: 100, value: at("/rollout") },
    ...button("publish", "Publish flags", event("publish_flags", "Publish these flags", { env: at("/env"), flags: at("/flags"), rollout: at("/rollout") }), { variant: "primary" }),
  ],
  dataModel: {
    env: "staging",
    rollout: 25,
    flags: [
      { name: "new_rate_limits", on: true, about: "Per-token limits from #412" },
      { name: "retry_on_timeout", on: false, about: "Retries a timed-out upstream call once" },
      { name: "audit_log_v2", on: true, about: "Writes the audit log to the new store" },
    ],
  },
};

/** Every showcase plugin, in the order the stories show them. */
export const SHOWCASE: ShowcaseSpec[] = [
  RELEASE_DASHBOARD,
  SPRINT_BOARD,
  INCIDENT_TRIAGE,
  ON_CALL_CALENDAR,
  DEPLOY_WIZARD,
  SETTINGS_FORM,
  CODE_REVIEW,
  CONFIG_EDITOR,
  RUNBOOK,
  RUNBOOK_DONE,
  METRICS_CANVAS,
  BUILDS_LOADING,
  BUILDS,
  BUILDS_EMPTY,
  TEAM_DIRECTORY,
  PR_QUEUE,
  FEATURE_FLAGS,
];
