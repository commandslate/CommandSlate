// The Issues page: the open issues assigned to the operator on the trackers
// this workspace shows, and the picked one beside them. Before a tracker is
// connected it is the page that connects one. Drawn with the page catalog,
// so it is the app's own list, filters, pane and dialogs; every word is
// here.
"use strict";

const PAGE = cs.page("issues");
/** How often the trackers are read while the page is open. */
const REFRESH_MS = 3 * 60 * 1000;
/** How often the push and merge rules look at the issue threads. */
const CHECK_MS = 2 * 60 * 1000;
/** While Install was pressed, how often the list is read until a repo has the app. */
const INSTALL_POLL_MS = 30 * 1000;
/** Issues read longer ago than this are read again when the page comes on screen. */
const STALE_MS = 60 * 1000;
/** The least time between two reads the page asks for on its own (on screen, back online). */
const MIN_READ_GAP_MS = 15 * 1000;
/** While a tracker can't be reached, the pauses before each read again; the last repeats. */
const OFFLINE_RETRY_MS = [15 * 1000, 30 * 1000, 60 * 1000, 2 * 60 * 1000];
/** After the page could not be drawn or opened, the pauses before each try again; the last repeats. */
const RECOVER_MS = [2 * 1000, 5 * 1000, 15 * 1000, 30 * 1000, 60 * 1000];
/** Draws in a row that fail for a reason other than a tracker or the host not answering before it counts as broken. */
const BROKEN_AFTER = 3;
/** The trackers whose status and comments are changed from the pane. */
const WRITABLE = ["linear", "jira"];
/** The workflow stages in the order work moves through the list. */
const STAGES = ["started", "unstarted", "backlog", "triage"];
const MARK_COLORS = { linear: "#5e6ad2", jira: "#2684ff", gitlab: "#fc6d26" };

const issuesWords = {
  issues: "Issues",
  issuesConnectHeadline: "Bring your issues into CommandSlate",
  issuesConnectLead: "Connect a tracker to see the open issues assigned to you, and start a thread from any of them.",
  issuesConnect: "Connect",
  issuesConnectTitle: (p) => `Connect ${p}`,
  issuesConnectBody: (p) => `Sign in to ${p} in your browser to see the open issues assigned to you.`,
  issuesConnecting: "Finish signing in in your browser…",
  issuesCancelConnect: "Cancel",
  issuesNoProviders: "No issue trackers are available yet.",
  issuesReadingProviders: "Reading the trackers…",
  issuesOffline: "Couldn’t reach CommandSlate. Showing the last issues loaded.",
  issuesReconnectRow: (p) => `${p} needs you to sign in again.`,
  issuesReconnect: "Reconnect",
  issuesUnavailableRow: (p, at) => (at ? `Couldn’t reach ${p}. Showing the issues loaded at ${at}.` : `Couldn’t reach ${p}. Showing the last issues loaded.`),
  issuesOfflineAll: (at) =>
    at
      ? `Couldn’t reach your trackers. Showing the issues loaded at ${at}; they update on their own once you’re back online.`
      : "Couldn’t reach your trackers. They update on their own once you’re back online.",
  issuesProblem: "Issues hit a problem; retrying.",
  issuesRetry: "Retry",
  issuesNoAccessRow: (site) => `No access to ${site}. Ask a site admin to allow CommandSlate, or reconnect to grant it again.`,
  issuesGithubNotInstalled:
    "The CommandSlate app isn’t installed on any of your GitHub repositories yet, so there are no issues to show. Install it on the repositories whose issues you want here.",
  issuesGithubNotInstalledRow: (account) => `${account} hasn’t installed the CommandSlate app on any GitHub repository yet.`,
  issuesGithubInstall: "Install on GitHub",
  issuesRefresh: "Refresh",
  issuesRefreshUpdated: (ago) => `Refresh · updated ${ago}`,
  issuesSearch: "Search issues",
  issuesAllTeams: "All teams",
  issuesAllStatuses: "All statuses",
  issuesAllLabels: "All labels",
  issuesClearFilters: "Clear filters",
  issuesGroupByStatus: "Group by status",
  issuesOneList: "Show as one list",
  issuesView: "View",
  issuesViewList: "List",
  issuesViewBoard: "Board",
  issuesViewInsights: "Insights",
  issuesSort: "Sort",
  issuesSortUpdated: "Recently updated",
  issuesSortPriority: "Highest priority",
  issuesSortKey: "Issue key",
  issuesStatOpen: "Open",
  issuesStatInProgress: "In progress",
  issuesStatUrgentHigh: "Urgent & high",
  issuesStatInThreads: "In threads",
  issuesStatAccounts: (n) => (n === 1 ? "1 account" : `${n} accounts`),
  issuesStatShare: (pct) => `${pct}% of these`,
  issuesStatNoneActive: "none active",
  issuesStatUrgent: (n) => `${n} urgent`,
  issuesStatHigh: (n) => (n === 0 ? "none urgent" : `${n} high`),
  issuesStatBlocked: (n) => `${n} blocked`,
  issuesStatThreads: "with a thread",
  issuesThreadChip: "Thread",
  issuesEmptyCaughtUpTitle: "All clear",
  issuesEmptyIn: (trackers) =>
    `Nothing open is assigned to you in ${trackers.length <= 1 ? (trackers[0] ?? "your trackers") : `${trackers.slice(0, -1).join(", ")} or ${trackers.at(-1)}`}. Enjoy it, or file the next one.`,
  issuesChooseHeadline: "Pick this space’s trackers",
  issuesChooseLead: "You’re signed in, but this space doesn’t show any account yet. Turn one on and its issues assigned to you appear here; other spaces keep their own choice.",
  issuesShowHere: "Show here",
  issuesConnectOther: "Connect another tracker",
  issuesNoneHere: "no tracker in this space",
  issuesEmptyNoMatchTitle: "No matching issues",
  issuesEmptyNoMatchBody: "Try adjusting or clearing your active filters.",
  issuesEmptyNoAccountsTitle: "No accounts shown in this space",
  issuesEmptyGithubTitle: "Install CommandSlate on GitHub",
  issuesManageAccounts: "Manage accounts",
  issuesLoading: "Loading issues…",
  issuesBoardLabel: "Issues by stage",
  issuesBoardCantMove: (p) => `${p} issues can’t be moved between stages here.`,
  issuesBoardNoTarget: (stage) => `No matching status for ${stage} in this team.`,
  issuesInsightsByStage: "By workflow stage",
  issuesInsightsByPriority: "By priority",
  issuesInsightsByTeam: "By team or repository",
  issuesInsightsActivity: "Updated over the last 14 days",
  issuesInsightsTimeline: "Recent activity",
  issuesInsightsSummary: "Workload summary",
  issuesHotkeyNew: "New issue",
  issuesHotkeyRefresh: "Refresh",
  issuesCount: (n) => (n === 0 ? "none open" : `${n} open`),
  issuesCountFiltered: (shown, total) => `${shown} of ${total}`,
  issuesStage: { started: "In progress", unstarted: "To do", backlog: "Backlog", triage: "Triage" },
  issuesNoStatus: "No status",
  issuesEmpty: "No open issues are assigned to you.",
  issuesNoMatch: "No issues match these filters.",
  issuesCapNote: (n) => `Showing the ${n} most recently updated.`,
  issuesAccounts: "Accounts",
  issuesAccountsTitle: "Tracker accounts",
  issuesAccountsLead: "Accounts are signed in once on this device. Choose which ones this space shows; other spaces keep their own choice.",
  issuesShowHere: "Show in this space",
  issuesConnectAnother: (p) => `Connect another ${p} workspace`,
  issuesDisconnect: "Disconnect",
  issuesDisconnectHint: (name) => `Signs out of ${name} on this device, in every space.`,
  issuesDisconnectNoRevokeHint: (name) =>
    `Signs out of ${name} on this device, in every space. To remove CommandSlate’s access completely, remove it from your account’s connected apps.`,
  issuesStatus: { connected: "Connected", needsReconnect: "Sign in again", noAccess: "No access" },
  issuesSiteNoAccess: "No access to this site. Ask a site admin to allow CommandSlate, or reconnect to grant it again.",
  issuesAccountNeedsSignIn: (p) => `${p} · needs you to sign in again`,
  issuesPriority: ["No priority", "Urgent", "High priority", "Medium priority", "Low priority"],
  issuesOpenIn: (p) => `Open in ${p}`,
  issuesStartThread: "Start thread",
  issuesStartThreadFor: (key) => `Start a thread for ${key}`,
  issuesBriefReading: "Reading the issue…",
  issuesInThread: (title) => `In thread: ${title}`,
  // A filed ticket's card says who works it in one badge; its title is on the card already.
  issuesBuilding: (name) => `${name} is building`,
  issuesInAThread: "In a thread",
  issuesThreadState: (who, state) => `${who} · ${state}`,
  issuesThreadDone: "done",
  issuesThreadWaiting: "waiting on you",
  issuesOpenThread: "Open thread",
  issuesClosePane: "Close",
  issuesMovedTo: (key, state, p) => `Moved ${key} to ${state} in ${p}.`,
  issuesUndo: "Undo",
  issuesUndoFailed: (key) => `Could not move ${key} back`,
  issuesRuleTurnOff: "Turn off",
  issuesRuleTurnOffFailed: "Could not turn the rule off",
  issuesNewIssue: "New issue",
  issuesNewIssueCreated: (key, p) => `${key} created in ${p} and assigned to you`,
  issuesRulesTitle: (account) => `Status in ${account}`,
  issuesRulesHint:
    "A status missing from a ticket’s team is skipped; for start and merge, the team’s own In Progress and Done are used instead. A squash merge counts once its branch is deleted from origin and fetched.",
  issuesRule: { start: "When a thread starts", ready: "When the agent says it’s ready", push: "When its branch is pushed", merge: "When its work is merged" },
  issuesRuleDoNothing: "Do nothing",
  issuesRulesReadFailed: "The statuses could not be read just now; the rules keep what they name.",
  issuesRulesSaveFailed: "Could not save the status rule",
  issuesAgentsMayClose: "Agents may close tickets",
  issuesAgentsMayCloseHint: "Lets a thread’s agent move its own ticket to a done or canceled status. Off, merging the work is what closes it.",
  untitled: "Untitled",
  close: "Close",
  ticketMayHaveBeenCreated: (p) => `${p} did not answer after the ticket was sent, so it may have been created. Check ${p} before you create it again.`,
  ticketSignInAgain: (p) => `${p} refused the sign-in. Reconnect it from the Issues view.`,
  ticketCouldNotCreate: (p) => `The ticket could not be created in ${p}. Try again in a moment.`,
  ticketNoTracker: "No connected Linear, GitHub, GitLab or Jira account is shown in this space.",
};
const W = issuesWords;

/** The pane's words for [p]: templates keep `{name}` for what the pane fills itself. */
const detailStrings = (p) => ({
  someone: "Someone",
  noStatus: W.issuesNoStatus,
  changeStatus: "Status: {name}. Change status",
  moveTo: "Move to",
  readingStatuses: "Reading the statuses…",
  moveTargetsFailed: "The statuses could not be read just now.",
  noMoves: "There is no other status to move it to.",
  commentReconnect: `Reconnect ${p} in Issues`,
  commentUncertain: `${p} did not answer, so the comment may have been posted. Check ${p} before posting it again.`,
  commentFailed: `The comment could not be posted to ${p}. Your text is still here.`,
  commentPlaceholder: "Add a comment. Markdown works.",
  commentPostTooltip: "Post the comment ({shortcut})",
  commentPost: "Comment",
  moveFailed: "Could not move it to {to}, so it is back at {from}.",
  closePane: W.issuesClosePane,
  inThread: "In thread: {title}",
  openThread: W.issuesOpenThread,
  startThread: W.issuesStartThread,
  openIn: W.issuesOpenIn(p),
  status: "Status",
  team: "Team",
  assignee: "Assignee",
  unassigned: "Unassigned",
  priority: "Priority",
  labels: "Labels",
  loadFailed: `Could not read the latest from ${p}; showing what was cached.`,
  noDescription: "No description.",
  comments: "Comments",
  showOlder: "Show older comments",
  olderFailed: "Older comments could not be read just now.",
  noComments: "No comments yet.",
});

/** The new-issue form's words; `{provider}` is filled by the form, `.repo`/`.project`/`.team` win for that kind of account. */
const NEW_ITEM_STRINGS = {
  dialogTitle: "New {provider} ticket",
  newItem: W.issuesNewIssue,
  loading: "Loading from {provider}…",
  noTracker: W.ticketNoTracker,
  account: "Account",
  accountOption: "{provider} · {label}",
  title: "Title",
  description: "Description",
  descriptionHint: "Markdown",
  team: "Team",
  "team.project": "Project",
  "team.repo": "Repository",
  "loadFailed.repo": "Could not read the repositories from {provider}.",
  "loadFailed.project": "Could not read the projects from {provider}.",
  "loadFailed.team": "Could not read the teams from {provider}.",
  "noTeams.repo": "{provider} has no repository you can file in. Install the CommandSlate app on one from the Issues view.",
  "noTeams.project": "{provider} has no project you can create issues in.",
  "noTeams.team": "{provider} has no team you can file in.",
  "pickTeam.repo": "Pick a repository for the ticket.",
  "pickTeam.project": "Pick a project for the ticket.",
  "pickTeam.team": "Pick a team for the ticket.",
  priority: "Priority",
  noPriority: "{provider} has no priority.",
  labels: "Labels",
  labelsFailed: "The labels could not be read just now.",
  "noLabels.repo": "This repository has no labels.",
  "noLabels.project": "This Jira site has no labels yet.",
  "noLabels.team": "This team has no labels.",
  "labelsHint.repo": "Only the repository's existing labels. None is created.",
  "labelsHint.project": "Only labels already used on this Jira site. None is created.",
  "labelsHint.team": "Only the team's existing labels. None is created.",
  titleRequired: "Give the ticket a title.",
  cancel: "Cancel",
  create: "Create in {provider}",
};

const ACCOUNTS_STRINGS = {
  reconnect: W.issuesReconnect,
  disconnect: W.issuesDisconnect,
  showHere: W.issuesShowHere,
  rulesDoNothing: W.issuesRuleDoNothing,
  rulesReadFailed: W.issuesRulesReadFailed,
  rulesHint: W.issuesRulesHint,
  agentsMayCloseHint: W.issuesAgentsMayCloseHint,
  agentsMayClose: W.issuesAgentsMayClose,
  close: W.close,
};

const NO_FILTERS = { search: "", connection: null, stage: null, team: null, status: null, label: null };
const VIEWS = ["list", "board", "insights"];
const SORTS = ["updated", "priority", "key"];
const PRIORITY_CHART = ["None", "Urgent", "High", "Medium", "Low"];

const UI = {
  dir: null,
  /** The workspace as last opened, to open again after a failed start. */
  workspace: null,
  folders: [],
  visible: false,
  /** The connections were read and the space opened; until then a failed start is tried again. */
  booted: false,
  /** The last draw could not build the page: the fallback is up and a try again is on its way. */
  problem: false,
  /** When the trackers were last asked, whether or not they answered. */
  lastTried: 0,
  filters: { ...NO_FILTERS },
  grouped: true,
  view: "list",
  sort: "updated",
  splitRatio: 0.58,
  selected: null,
  accounts: false,
  filing: false,
  refreshing: false,
  /** A space just opened with nothing cached: drawn as loading until its first read. */
  opening: false,
  readingProviders: false,
  /** The last `issuesOf` read: {issues, links, fetchedAt, capped}, or null before the first. */
  reply: null,
  threads: [],
  awaitingInstall: false,
  /** Each connection's status names for the rules editor, "failed", or missing while read. */
  ruleNames: {},
  rules: {},
  /** The threads that carry a badge now. */
  badged: new Set(),
};

// ---- what the list is made of

const teamOf = (i) => i.teamName ?? i.teamKey ?? "";
const statusOf = (i) => i.stateName ?? "";
const selectionOf = (i) => `${i.connectionId}:${i.id}`;
const hasFilters = (f) => Boolean(f.search.trim() || f.connection || f.stage || f.team || f.status || f.label);

function matches(i, f) {
  const search = f.search.trim().toLowerCase();
  if (search && !`${i.key} ${i.title}`.toLowerCase().includes(search)) return false;
  if (f.connection && i.connectionId !== f.connection) return false;
  if (f.stage && i.stateType !== f.stage) return false;
  if (f.team && teamOf(i) !== f.team) return false;
  if (f.status && statusOf(i) !== f.status) return false;
  if (f.label && !(i.labels ?? []).includes(f.label)) return false;
  return true;
}

const filtered = (issues, f) => issues.filter((i) => matches(i, f));

/** Priority rank for sorting: 1 (Urgent) .. 4 (Low), then 0 (None) last. */
const priorityRank = (p) => (p >= 1 && p <= 4 ? p : 5);

/** Orders [issues] by the active sort mode. */
function sortedIssues(issues, mode) {
  const copy = [...issues];
  if (mode === "priority") {
    return copy.sort((a, b) => priorityRank(a.priority ?? 0) - priorityRank(b.priority ?? 0) || String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }
  if (mode === "key") {
    return copy.sort((a, b) => String(a.key).localeCompare(String(b.key), undefined, { numeric: true }));
  }
  return copy.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

/** Normalises an issue's workflow stage onto one of the board columns. */
const stageOf = (issue) => (STAGES.includes(issue.stateType) ? issue.stateType : "unstarted");

/** Whether [issue] is linked to a live thread in this workspace. */
const hasLiveThread = (issue) => Boolean(issue.threadId && UI.threads.some((t) => t.id === issue.threadId));

/** Chart data: issues per workflow stage. */
function stageChartData(issues) {
  const order = ["started", "unstarted", "backlog", "triage"];
  return order
    .map((s) => ({ stage: W.issuesStage[s] ?? s, count: issues.filter((i) => stageOf(i) === s).length }))
    .filter((d) => d.count > 0);
}

/** Chart data: issues per priority level. */
function priorityChartData(issues) {
  const order = [1, 2, 3, 4, 0];
  return order.map((p) => ({ priority: PRIORITY_CHART[p], count: issues.filter((i) => (i.priority ?? 0) === p).length }));
}

/** Chart data: top 7 teams/repos + Other (8 slices/bars max). */
function teamChartData(issues) {
  const counts = new Map();
  for (const i of issues) {
    const label = teamOf(i) || "Unassigned";
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const ranked = [...counts].map(([team, count]) => ({ team, count })).sort((a, b) => b.count - a.count || a.team.localeCompare(b.team));
  if (ranked.length <= 8) return ranked;
  const top = ranked.slice(0, 7);
  const other = ranked.slice(7).reduce((sum, r) => sum + r.count, 0);
  return [...top, { team: "Other", count: other }];
}

/** Chart data: issues updated per day over the last 14 days. */
function activityChartData(issues) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const buckets = [];
  const byKey = new Map();
  for (let offset = 13; offset >= 0; offset--) {
    const d = new Date(today.getTime() - offset * 86400000);
    const key = d.toISOString().slice(0, 10);
    const label = d.toLocaleDateString([], { month: "short", day: "numeric" });
    const row = { day: label, count: 0 };
    buckets.push(row);
    byKey.set(key, row);
  }
  for (const i of issues) {
    const key = typeof i.updatedAt === "string" ? i.updatedAt.slice(0, 10) : "";
    const row = byKey.get(key);
    if (row) row.count += 1;
  }
  return buckets;
}

/** Timeline items for the 12 most recently updated issues. */
function timelineItems(issues) {
  return sortedIssues(issues, "updated")
    .slice(0, 12)
    .map((i) => {
      const tone = i.priority === 1 ? "danger" : i.stateType === "started" ? "info" : i.priority === 2 ? "warning" : "neutral";
      const parts = [statusOf(i) || W.issuesNoStatus, teamOf(i), hasLiveThread(i) ? W.issuesInThread(threadTitle(i) ?? W.untitled) : null].filter(Boolean);
      return { title: `${i.key} · ${i.title}`, time: i.updatedAt, body: parts.join(" · "), tone };
    });
}

function counted(values) {
  const counts = new Map();
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => a.value.localeCompare(b.value));
}

/** Each filter's values, counted over the issues the other filters leave. */
function facets(issues, f) {
  const present = new Set(issues.map((i) => i.stateType ?? ""));
  const stageCounts = counted(filtered(issues, { ...f, stage: null }).map((i) => i.stateType ?? ""));
  return {
    stages: STAGES.filter((s) => present.has(s)).map((value) => ({ value, count: stageCounts.find((c) => c.value === value)?.count ?? 0 })),
    accounts: counted(filtered(issues, { ...f, connection: null }).map((i) => i.connectionId)),
    teams: counted(filtered(issues, { ...f, team: null }).map(teamOf)),
    statuses: counted(filtered(issues, { ...f, status: null }).map(statusOf)),
    labels: counted(filtered(issues, { ...f, label: null }).flatMap((i) => i.labels ?? [])),
  };
}

/** The issues under their status, the statuses in stage order. */
function sections(issues) {
  const by = new Map();
  for (const issue of issues) {
    const name = statusOf(issue) || W.issuesNoStatus;
    const stage = STAGES.indexOf(issue.stateType ?? "");
    const section = by.get(name) ?? { name, color: issue.stateColor ?? null, issues: [], stage: stage < 0 ? STAGES.length : stage };
    section.issues.push(issue);
    by.set(name, section);
  }
  return [...by.values()].sort((a, b) => a.stage - b.stage || a.name.localeCompare(b.name));
}

/** The sign-in a connection's tokens belong to: a Jira site shares its account's. */
const signInOf = (c) => (c.provider === "jira" ? c.id.split("/")[0] : c.id);

/** [shown] with one row per lapsed sign-in. */
function oneEachSignIn(shown) {
  const seen = new Set();
  return shown.filter((c) => {
    if (c.status !== "needsReconnect") return true;
    if (seen.has(signInOf(c))) return false;
    seen.add(signInOf(c));
    return true;
  });
}

function bySignIn(connections) {
  const groups = new Map();
  for (const c of connections) groups.set(signInOf(c), [...(groups.get(signInOf(c)) ?? []), c]);
  return [...groups.values()];
}

const markOf = (provider, name) => {
  const mark = { image: `assets/${provider}.svg`, name };
  if (MARK_COLORS[provider]) mark.color = MARK_COLORS[provider];
  return mark;
};

function clockTime(at) {
  const when = new Date(at);
  const time = when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (when.toDateString() === new Date().toDateString()) return time;
  return `${when.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
}

const threadTitle = (issue) => (issue.threadId ? UI.threads.find((t) => t.id === issue.threadId)?.title : undefined) ?? undefined;

// ---- drawing

let drawing = null;
let drawAgain = false;
/** The number the sidebar row shows (null for none), as last sent; undefined until one is. */
let sidebarShown;
/** The components of the last page that was built whole, for the fallback. */
let lastGood = null;
/** Draws in a row whose page could not be built. */
let drawFailures = 0;

/**
 * The sidebar row's number: the issues in the space still to do, whatever the filters (not done,
 * released, closed or canceled: every tracker's finished states read "completed" or "canceled").
 * Null, no number at all, until they have been read: never a 0 that only means "not known".
 */
function sidebarCount() {
  if (!UI.reply || T.connections.length === 0) return null;
  return toDoOf(UI.reply.issues ?? []) || null;
}

/** Sends the sidebar row's number when it changed, apart from the page: a page that fails to draw never holds it back. */
async function sendCount() {
  const count = sidebarCount();
  if (count === sidebarShown) return;
  try {
    await PAGE.count(count);
    sidebarShown = count;
  } catch (e) {
    // Sent again on the next draw.
    sidebarShown = undefined;
    cs.log(`counting Issues: ${e?.message ?? e}`);
  }
}

/** A tracker or the host that did not answer, rather than something wrong in the page itself. */
const transient = (e) => e instanceof TrackerError || e?.code === "timeout" || /timed out/i.test(String(e?.message ?? ""));

/**
 * Draws the page again, once for any number of changes at a time. Never leaves
 * it blank: a page that can't be built is drawn from the last one that was, or
 * from the cached issues, under a notice with Retry, and tried again on its own.
 */
function draw() {
  if (drawing) {
    drawAgain = true;
    return drawing;
  }
  drawing = (async () => {
    try {
      do {
        drawAgain = false;
        await sendCount();
        let built;
        try {
          built = await components();
          lastGood = built.list;
          if (drawFailures > 0 || UI.problem) drawn();
        } catch (e) {
          built = notBuilt(e);
        }
        await PAGE.render(built.list);
        if (built.data) await PAGE.data(built.data);
      } while (drawAgain);
    } catch (e) {
      // The host refused the render or did not answer: the next try draws it.
      cs.log(`drawing Issues: ${e?.message ?? e}`);
      scheduleRecovery();
    } finally {
      drawing = null;
    }
  })();
  return drawing;
}

/** The page was built again after failing: the notice goes and the retries stop. */
function drawn() {
  drawFailures = 0;
  UI.problem = false;
  if (UI.booted) recovered();
}

/** The page [e] kept from being built: the fallback, with a try again on its way. */
function notBuilt(e) {
  drawFailures += 1;
  UI.problem = true;
  const why = `drawing Issues: ${e?.message ?? e}`;
  // Only a fault that keeps happening, and not a tracker or the host being slow, marks the plugin failed in Settings > Plugins.
  if (!transient(e) && drawFailures === BROKEN_AFTER) cs.log("error:", why);
  else cs.log(why);
  scheduleRecovery();
  return fallbackPage();
}

/** The page drawn when it could not be built: the last good one, or the cached issues, under a notice with Retry. */
function fallbackPage() {
  const notice = { id: "n_problem", component: "Notice", text: W.issuesProblem, actionLabel: W.issuesRetry, name: "retry" };
  try {
    const root = lastGood?.find((c) => c.id === "root");
    if (root) {
      const rest = lastGood.filter((c) => c.id !== "root" && c.id !== "n_problem");
      return { list: [...rest, notice, { ...root, children: ["n_problem", ...(root.children ?? []).filter((id) => id !== "n_problem")] }], data: null };
    }
    const rows = sortedIssues((UI.reply?.issues ?? []).filter(isIssue), "updated")
      .slice(0, LIST_CAP)
      .map((i, n) => ({
        id: `fb_${n}`,
        component: "ItemRow",
        item: selectionOf(i),
        itemKey: i.key,
        title: i.title,
        priority: i.priority ?? 0,
        priorityName: W.issuesPriority[i.priority ?? 0] ?? W.issuesPriority[0],
        tags: [],
        updatedAt: i.updatedAt,
        url: i.url,
        openLabel: W.issuesOpenIn(providerName(i.provider)),
      }));
    const list = [notice, ...rows];
    if (rows.length) list.push({ id: "fb_split", component: "Split", children: rows.map((r) => r.id), empty: "", listName: "issues" });
    list.push({ id: "root", component: "Page", title: W.issues, ruled: true, children: ["n_problem", ...(rows.length ? ["fb_split"] : [])] });
    return { list, data: null };
  } catch {
    return { list: [notice, { id: "root", component: "Page", title: W.issues, ruled: true, children: ["n_problem"] }], data: null };
  }
}

changes.add(() => void draw());

async function components() {
  const tr = await trackersOf(UI.dir);
  const providerOf = (id) => tr.providers.find((p) => p.id === id);
  const name = (id) => providerOf(id)?.name ?? providerName(id);
  const error = tr.error;
  const out = [];
  const add = (c) => (out.push(c), c.id);

  if (tr.connections.length === 0) {
    const note = tr.providers.length > 0 ? undefined : !UI.booted || UI.readingProviders ? W.issuesReadingProviders : tr.providersFailed ? W.issuesOffline : W.issuesNoProviders;
    const connect = add({
      id: "connect",
      component: "ConnectPage",
      headline: W.issuesConnectHeadline,
      lead: W.issuesConnectLead,
      providers: tr.providers.map((p) => ({
        id: p.id,
        mark: markOf(p.id, p.name),
        title: W.issuesConnectTitle(p.name),
        about: tr.connecting === p.id ? W.issuesConnecting : W.issuesConnectBody(p.name),
        waiting: tr.connecting === p.id,
      })),
      connectLabel: W.issuesConnect,
      cancelLabel: W.issuesCancelConnect,
      busy: tr.connecting !== null,
      ...(note ? { note } : {}),
      error,
    });
    add({ id: "root", component: "Page", title: W.issues, children: [connect] });
    return { list: out, data: null };
  }

  const all = UI.reply?.issues ?? [];
  const f = UI.filters;
  const visible = sortedIssues(filtered(all, f), UI.sort);
  const shown = tr.connections.filter((c) => c.shown);
  const mixedTrackers = new Set(shown.map((c) => c.provider)).size > 1;
  const mixedAccounts = shown.length > 1;
  const notInstalled = shown.filter((c) => c.notInstalled && c.status === "connected");
  if (notInstalled.length === 0) UI.awaitingInstall = false;
  const canFile = shown.some((c) => c.status === "connected");
  const selected = all.find((i) => selectionOf(i) === UI.selected) ?? null;

  const actions = [
    add({
      id: "a_new",
      component: "Action",
      label: W.issuesNewIssue,
      icon: "plus",
      variant: "primary",
      disabled: !canFile,
      ...(canFile ? {} : { title: W.ticketNoTracker }),
      name: "newIssue",
    }),
    ...(UI.view === "list"
      ? [add({ id: "a_group", component: "Action", label: UI.grouped ? W.issuesOneList : W.issuesGroupByStatus, icon: UI.grouped ? "list" : "list-tree", iconOnly: true, name: "group" })]
      : []),
    // The trackers this space shows, as their marks (every signed-in one while it shows none).
    add({
      id: "a_accounts",
      component: "Action",
      label: W.issuesAccounts,
      icon: "users",
      iconOnly: true,
      name: "accounts",
      marks: [...new Set((shown.length > 0 ? shown : tr.connections).map((c) => c.provider))].slice(0, 4).map((p) => markOf(p, name(p))),
    }),
    add({
      id: "a_refresh",
      component: "Action",
      label: UI.reply?.fetchedAt ? W.issuesRefreshUpdated(clockTime(Date.parse(UI.reply.fetchedAt))) : W.issuesRefresh,
      icon: "refresh-cw",
      iconOnly: true,
      disabled: UI.refreshing,
      spinning: UI.refreshing,
      name: "refresh",
    }),
  ];

  const children = [];
  const loadedAt = UI.reply?.fetchedAt ? clockTime(Date.parse(UI.reply.fetchedAt)) : null;
  // Every tracker out of reach (offline): one notice for them all, with when the issues shown were read.
  const reachable = shown.filter((c) => c.status === "connected");
  const allOffline = reachable.length > 0 && reachable.every((c) => c.unavailable);
  if (allOffline) children.push(add({ id: "n_offline_all", component: "Notice", text: W.issuesOfflineAll(loadedAt) }));
  oneEachSignIn(shown).forEach((c, n) => {
    const id = `n_${n}`;
    const reconnect = { actionLabel: W.issuesReconnect, busy: tr.connecting === c.provider, name: "reconnect", context: { provider: c.provider } };
    if (c.status === "needsReconnect") children.push(add({ id, component: "Notice", text: W.issuesReconnectRow(c.accountLabel ?? c.label), ...reconnect }));
    else if (c.status === "noAccess") children.push(add({ id, component: "Notice", text: W.issuesNoAccessRow(c.label), ...reconnect }));
    else if (c.unavailable) {
      if (!allOffline) children.push(add({ id, component: "Notice", text: W.issuesUnavailableRow(c.label, loadedAt) }));
    }
    // With nothing listed the empty state says it instead.
    else if (c.notInstalled && all.length > 0) {
      const url = providerOf(c.provider)?.installUrl;
      children.push(add({ id, component: "Notice", text: W.issuesGithubNotInstalledRow(c.label), ...(url ? { actionLabel: W.issuesGithubInstall, name: "install", context: { url } } : {}) }));
    }
  });
  if (tr.providersFailed && !allOffline) children.push(add({ id: "n_offline", component: "Notice", text: W.issuesOffline }));
  if (error) children.push(add({ id: "n_error", component: "Notice", text: error }));

  // Signed in, but this space shows no account yet: each one offered to turn on here, and nothing to search.
  if (shown.length === 0) {
    children.push(
      add({
        id: "choose",
        component: "ConnectPage",
        headline: W.issuesChooseHeadline,
        lead: W.issuesChooseLead,
        providers: tr.connections.map((c) => ({
          id: c.id,
          mark: markOf(c.provider, name(c.provider)),
          title: c.label,
          about: c.status === "connected" ? name(c.provider) : W.issuesAccountNeedsSignIn(name(c.provider)),
          context: { site: c.id, shown: true },
        })),
        connectLabel: W.issuesShowHere,
        cancelLabel: W.issuesCancelConnect,
        actionName: "show",
        more: [{ label: W.issuesConnectOther, name: "accounts" }],
        busy: tr.connecting !== null,
      }),
    );
    if (UI.accounts) children.push(add(accountsDialog(tr, name)));
    add({ id: "root", component: "Page", title: W.issues, sub: W.issuesNoneHere, actions: ["a_accounts"], ruled: true, children });
    return { list: out, data: null };
  }

  const data = {
    view: UI.view,
    sort: UI.sort,
    splitRatio: UI.splitRatio,
    boardCards: [],
    chartStages: [],
    chartPriorities: [],
    chartTeams: [],
    chartActivity: [],
    timeline: [],
    summaryFacts: [],
  };

  const initialLoading = all.length === 0 && (UI.reply === null || UI.refreshing || UI.opening);
  if (initialLoading) {
    // The view to come, in its own shape: the filter row, then the list's rows, the board's columns or the insights' cards.
    const shape = UI.view === "board" ? { variant: "board", lines: 4 } : UI.view === "insights" ? { variant: "cards", lines: 4 } : { variant: "list", lines: 7 };
    children.push(add({ id: `sk_${shape.variant}`, component: "Skeleton", ...shape, label: W.issuesLoading }));
  } else {
    const startedCount = visible.filter((i) => i.stateType === "started").length;
    const urgentCount = visible.filter((i) => i.priority === 1).length;
    const highCount = visible.filter((i) => i.priority === 2).length;
    const threadedCount = visible.filter(hasLiveThread).length;
    const blockedCount = visible.filter((i) => Array.isArray(i.blockedBy) && i.blockedBy.length > 0).length;

    // The view's own controls ride at the end of the filter row: one bar over the issues, not two.
    const viewControls = [];
    if (all.length > 0) {
      viewControls.push(
        add({
          id: "view_mode",
          component: "SegmentedControl",
          options: [
            { label: W.issuesViewList, value: "list" },
            { label: W.issuesViewBoard, value: "board" },
            { label: W.issuesViewInsights, value: "insights" },
          ],
          value: { "@path": "/view" },
        }),
      );
      if (UI.view === "list") {
        viewControls.push(
          add({
            id: "sort_mode",
            component: "Select",
            options: [
              { label: W.issuesSortUpdated, value: "updated" },
              { label: W.issuesSortPriority, value: "priority" },
              { label: W.issuesSortKey, value: "key" },
            ],
            value: { "@path": "/sort" },
          }),
        );
      }
    }
    // Bound, never drawn: Settings > Keyboard lists them (contributes.hotkeys).
    if (canFile) viewControls.push(add({ id: "hk_new", component: "Hotkey", keys: "mod+alt+n", label: W.issuesHotkeyNew, action: { event: { name: "newIssue" } } }));
    viewControls.push(add({ id: "hk_refresh", component: "Hotkey", keys: "mod+alt+r", label: W.issuesHotkeyRefresh, action: { event: { name: "refresh" } } }));

    const fc = facets(all, f);
    // With nothing assigned there is nothing to search, filter or view another way: only the bound keys stay.
    if (all.length === 0) children.push(...viewControls);
    else children.push(
      add({
        id: "filters",
        component: "FilterBar",
        search: f.search,
        searchPlaceholder: W.issuesSearch,
        toggles: fc.stages.map((s) => {
          // The dot the list's group for that stage wears: its issues' own status colour.
          const tone = all.map((i) => (i.stateType === s.value ? stateColorOf(i) : undefined)).find(Boolean);
          return { filter: "stage", value: s.value, label: W.issuesStage[s.value] ?? s.value, count: s.count, on: f.stage === s.value, ...(tone ? { color: tone } : {}) };
        }),
        menus: [
          { filter: "team", all: W.issuesAllTeams, value: f.team, facets: fc.teams },
          { filter: "status", all: W.issuesAllStatuses, value: f.status, facets: fc.statuses },
          { filter: "label", all: W.issuesAllLabels, value: f.label, facets: fc.labels },
        ],
        chips: shown.map((c) => ({
          filter: "account",
          value: c.id,
          label: c.label,
          count: fc.accounts.find((a) => a.value === c.id)?.count ?? 0,
          on: f.connection === c.id,
          mark: markOf(c.provider, name(c.provider)),
        })),
        clearLabel: W.issuesClearFilters,
        filtered: hasFilters(f),
        end: viewControls,
      }),
    );

    let aside;
    if (selected && visible.length > 0 && UI.view !== "insights") {
      const p = name(selected.provider);
      const c = tr.connections.find((x) => x.id === selected.connectionId);
      const block = c?.status !== "connected" ? `Reconnect ${p} in Issues to change its status or comment.` : c.unavailable ? `${p} cannot be reached, so this issue is read-only for now.` : null;
      const live = hasLiveThread(selected);
      aside = add({
        id: "detail",
        component: "ItemDetail",
        item: selected,
        itemKey: selected.key,
        title: selected.title,
        url: selected.url,
        status: selected.stateName ? { id: selected.stateId ?? selected.stateName, name: selected.stateName, color: selected.stateColor ?? null } : null,
        team: selected.teamName ?? null,
        priority: selected.priority ?? 0,
        priorityName: W.issuesPriority[selected.priority ?? 0] ?? W.issuesPriority[0],
        tags: (selected.labels ?? []).map((l) => ({ name: l, color: selected.labelColors?.[l] ?? null })),
        description: selected.description ?? null,
        thread: live ? (threadTitle(selected) ?? W.untitled) : null,
        writable: WRITABLE.includes(selected.provider),
        block,
        strings: detailStrings(p),
      });
    }

    if (visible.length === 0) {
      if (all.length > 0) {
        children.push(
          add({
            id: "empty_state",
            component: "EmptyState",
            icon: "search",
            title: W.issuesEmptyNoMatchTitle,
            body: W.issuesEmptyNoMatchBody,
            actionLabel: W.issuesClearFilters,
            action: { event: { name: "clearFilters" } },
          }),
        );
      } else if (notInstalled.length > 0 && notInstalled.length === shown.length) {
        const url = providerOf(notInstalled[0].provider)?.installUrl;
        children.push(
          add({
            id: "empty_state",
            component: "EmptyState",
            icon: "info",
            title: W.issuesEmptyGithubTitle,
            body: W.issuesGithubNotInstalled,
            ...(url ? { actionLabel: W.issuesGithubInstall, action: { event: { name: "install", context: { url } } } } : {}),
          }),
        );
      } else {
        children.push(
          add({
            id: "empty_state",
            component: "EmptyState",
            icon: "check",
            title: W.issuesEmptyCaughtUpTitle,
            body: W.issuesEmptyIn([...new Set(shown.map((c) => name(c.provider)))]),
            ...(canFile ? { actionLabel: W.issuesNewIssue, action: { event: { name: "newIssue" } } } : {}),
            secondaryLabel: W.issuesRefresh,
            secondaryAction: { event: { name: "refresh" } },
          }),
        );
      }
    } else if (UI.view === "board") {
      const hasTriage = visible.some((i) => stageOf(i) === "triage");
      const boardStages = hasTriage ? ["triage", "backlog", "unstarted", "started"] : ["backlog", "unstarted", "started"];
      const columns = boardStages.map((s) => ({ id: s, title: W.issuesStage[s] ?? s }));
      data.boardCards = visible.map((issue) => {
        const prio = issue.priority >= 1 && issue.priority <= 2 ? PRIORITY_CHART[issue.priority] : null;
        const caption = [teamOf(issue), hasLiveThread(issue) ? W.issuesThreadChip : null].filter(Boolean).join(" · ");
        return {
          id: selectionOf(issue),
          column: stageOf(issue),
          kicker: [issue.key, prio].filter(Boolean).join(" · "),
          title: issue.title,
          caption: caption || statusOf(issue) || W.issuesNoStatus,
        };
      });
      const boardId = add({
        id: "board",
        component: "Board",
        label: W.issuesBoardLabel,
        columns,
        cards: { "@path": "/boardCards" },
        moveAction: { event: { name: "boardMove" } },
        cardAction: { event: { name: "openBoardCard" } },
      });
      if (aside) {
        children.push(
          add({
            id: "board_split",
            component: "Splitter",
            first: boardId,
            second: aside,
            direction: "horizontal",
            value: { "@path": "/splitRatio" },
            label: "Board and issue detail",
          }),
        );
      } else {
        children.push(boardId);
      }
    } else if (UI.view === "insights") {
      data.chartStages = stageChartData(visible);
      data.chartPriorities = priorityChartData(visible);
      data.chartTeams = teamChartData(visible);
      data.chartActivity = activityChartData(visible);
      data.timeline = timelineItems(visible);
      const uniqueTeams = new Set(visible.map(teamOf).filter(Boolean)).size;
      data.summaryFacts = [
        // What the stats over it do not say.
        { label: "Active accounts", value: shown.length },
        { label: "Teams & repositories", value: uniqueTeams },
        { label: "Blocked issues", value: blockedCount },
        { label: "Last synced", value: UI.reply?.fetchedAt ? clockTime(Date.parse(UI.reply.fetchedAt)) : "—" },
      ];

      const stat = (id, label, value, caption, tone) => add({ id, component: "Stat", label, value: String(value), caption, tone, weight: 1 });
      const statsRow = add({
        id: "insights_stats",
        component: "Row",
        align: "stretch",
        children: [
          stat("stat_open", W.issuesStatOpen, visible.length, hasFilters(f) ? W.issuesCountFiltered(visible.length, all.length) : W.issuesStatAccounts(shown.length), "neutral"),
          stat("stat_started", W.issuesStatInProgress, startedCount, visible.length ? W.issuesStatShare(Math.round((startedCount / visible.length) * 100)) : W.issuesStatNoneActive, startedCount > 0 ? "info" : "neutral"),
          stat("stat_urgent", W.issuesStatUrgentHigh, urgentCount + highCount, urgentCount > 0 ? W.issuesStatUrgent(urgentCount) : W.issuesStatHigh(highCount), urgentCount > 0 ? "danger" : highCount > 0 ? "warning" : "neutral"),
          stat("stat_threads", W.issuesStatInThreads, threadedCount, blockedCount > 0 ? W.issuesStatBlocked(blockedCount) : W.issuesStatThreads, threadedCount > 0 ? "success" : "neutral"),
        ],
      });
      const insightsRows = [add({ id: "card_stats", component: "Card", child: statsRow })];

      const chStage = add({
        id: "chart_stage",
        component: "Chart",
        type: "donut",
        title: W.issuesInsightsByStage,
        data: { "@path": "/chartStages" },
        x: "stage",
        series: [{ key: "count", label: "Issues" }],
        height: 220,
      });
      const chPriority = add({
        id: "chart_priority",
        component: "Chart",
        type: "bar",
        title: W.issuesInsightsByPriority,
        data: { "@path": "/chartPriorities" },
        x: "priority",
        series: [{ key: "count", label: "Issues" }],
        height: 220,
      });
      insightsRows.push(
        add({
          id: "insights_charts_top",
          component: "Row",
          children: [
            add({ id: "card_chart_stage", component: "Card", child: chStage, weight: 1 }),
            add({ id: "card_chart_priority", component: "Card", child: chPriority, weight: 1 }),
          ],
          align: "stretch",
        }),
      );

      const chTeams = add({
        id: "chart_teams",
        component: "Chart",
        type: "bar",
        title: W.issuesInsightsByTeam,
        data: { "@path": "/chartTeams" },
        x: "team",
        series: [{ key: "count", label: "Issues" }],
        height: 220,
      });
      const chActivity = add({
        id: "chart_activity",
        component: "Chart",
        type: "area",
        title: W.issuesInsightsActivity,
        data: { "@path": "/chartActivity" },
        x: "day",
        series: [{ key: "count", label: "Updated" }],
        height: 220,
      });
      insightsRows.push(
        add({
          id: "insights_charts_mid",
          component: "Row",
          children: [
            add({ id: "card_chart_teams", component: "Card", child: chTeams, weight: 1 }),
            add({ id: "card_chart_activity", component: "Card", child: chActivity, weight: 1 }),
          ],
          align: "stretch",
        }),
      );

      const tlTitle = add({ id: "tl_heading", component: "Text", text: `### ${W.issuesInsightsTimeline}` });
      const tlList = add({ id: "tl_items", component: "Timeline", items: { "@path": "/timeline" } });
      const tlCol = add({ id: "tl_col", component: "Column", children: [tlTitle, tlList] });
      const sumTitle = add({ id: "sum_heading", component: "Text", text: `### ${W.issuesInsightsSummary}` });
      const sumKv = add({ id: "sum_kv", component: "KeyValue", items: { "@path": "/summaryFacts" } });
      const sumCol = add({ id: "sum_col", component: "Column", children: [sumTitle, sumKv] });
      insightsRows.push(
        add({
          id: "insights_bottom_row",
          component: "Row",
          children: [
            add({ id: "card_timeline", component: "Card", child: tlCol, weight: 2 }),
            add({ id: "card_summary", component: "Card", child: sumCol, weight: 1 }),
          ],
          align: "stretch",
        }),
      );
      // Straight into the page's body, as the board goes: it pads them under the filter row and scrolls them.
      children.push(...insightsRows);
    } else {
      let rowN = 0;
      const row = (issue) => {
        const p = name(issue.provider);
        const account = mixedAccounts ? tr.connections.find((c) => c.id === issue.connectionId)?.label : undefined;
        const subline = [issue.teamName, account].filter(Boolean).join("  ·  ");
        const thread = threadTitle(issue);
        return add({
          id: `r_${rowN++}`,
          component: "ItemRow",
          item: selectionOf(issue),
          itemKey: issue.key,
          title: issue.title,
          priority: issue.priority ?? 0,
          priorityName: W.issuesPriority[issue.priority ?? 0] ?? W.issuesPriority[0],
          ...(mixedTrackers ? { mark: markOf(issue.provider, p) } : {}),
          tags: (issue.labels ?? []).map((l) => ({ name: l, color: issue.labelColors?.[l] ?? null })),
          ...(subline ? { subline } : {}),
          // The thread is named for the issue more often than not: then the chip only says there is one.
          ...(thread ? { thread: thread === issue.title ? W.issuesThreadChip : thread, threadHint: W.issuesInThread(thread) } : {}),
          updatedAt: issue.updatedAt,
          url: issue.url,
          openLabel: W.issuesOpenIn(p),
          selected: selected === issue,
        });
      };
      const list = [];
      if (UI.grouped) {
        sections(visible).forEach((s, n) => {
          list.push(add({ id: `s_${n}`, component: "SectionHeader", title: s.name, count: s.issues.length, color: s.color }));
          for (const issue of s.issues) list.push(row(issue));
        });
      } else for (const issue of visible) list.push(row(issue));

      children.push(
        add({
          id: "split",
          component: "Split",
          children: list,
          ...(aside ? { aside } : {}),
          empty: "",
          ...(UI.reply?.capped ? { note: W.issuesCapNote(LIST_CAP) } : {}),
          listName: "issues",
        }),
      );
    }
  }

  if (UI.accounts) children.push(add(accountsDialog(tr, name)));
  if (UI.filing) children.push(add({ id: "newItem", component: "NewItemDialog", priorities: W.issuesPriority, strings: NEW_ITEM_STRINGS }));

  add({
    id: "root",
    component: "Page",
    title: W.issues,
    sub: initialLoading ? W.issuesLoading : hasFilters(f) ? W.issuesCountFiltered(visible.length, all.length) : W.issuesCount(all.length),
    actions,
    ruled: true,
    children,
  });
  return { list: out, data };
}

function accountsDialog(tr, name) {
  return {
    id: "accounts",
    component: "AccountsDialog",
    title: W.issuesAccountsTitle,
    lead: W.issuesAccountsLead,
    accounts: bySignIn(tr.connections).map((sites) => {
      const first = sites[0];
      const label = first.accountLabel ?? first.label;
      const p = name(first.provider);
      const revocable = tr.providers.find((x) => x.id === first.provider)?.revocable ?? true;
      const needsReconnect = sites.some((s) => s.status === "needsReconnect");
      return {
        id: first.id,
        provider: first.provider,
        name: label,
        about: needsReconnect ? W.issuesAccountNeedsSignIn(p) : p,
        warn: needsReconnect,
        mark: markOf(first.provider, p),
        disconnectHint: revocable ? W.issuesDisconnectHint(label) : W.issuesDisconnectNoRevokeHint(label),
        sites: sites.map((site) => {
          const rules = UI.rules[site.id] ?? defaultRules(site.provider);
          return {
            id: site.id,
            label: site.label,
            ...(site.status === "needsReconnect" ? { status: W.issuesStatus.needsReconnect } : {}),
            shown: site.shown ?? false,
            ...(site.status === "noAccess" ? { noAccess: W.issuesSiteNoAccess } : {}),
            rules: {
              title: W.issuesRulesTitle(site.label),
              events: EVENTS.map((event) => ({ event, label: W.issuesRule[event], value: rules[event] ?? null })),
              names: UI.ruleNames[site.id] ?? null,
              agentsMayClose: rules.agentsMayClose === true,
            },
          };
        }),
      };
    }),
    add: tr.providers.map((p) => ({ provider: p.id, label: tr.connections.some((c) => c.provider === p.id) ? W.issuesConnectAnother(p.name) : W.issuesConnectTitle(p.name) })),
    busy: tr.connecting !== null,
    ...(tr.connecting ? { waiting: W.issuesConnecting } : {}),
    refused: tr.error,
    strings: ACCOUNTS_STRINGS,
  };
}

// ---- reading

/** Reads the cached list again, and with [refresh] the trackers first. */
// What each space's Issues row last showed, so an unchanged space is not sent again.
const spaceMarksSent = new Map();
const spaceCountsSent = new Map();

/** Issues in [issues] still to do: not done, released, closed or canceled (every tracker's finished states read "completed" or "canceled"). */
const toDoOf = (issues) => issues.filter((i) => i.stateType !== "completed" && i.stateType !== "canceled").length;

/**
 * Every space's Issues row, whichever space is on screen: the marks of the trackers it shows, one
 * per kind, and its issues still to do from the cache all spaces share.
 */
async function spaceMarks() {
  const spaces = await cs.workspace.list().catch(() => []);
  for (const { dir } of spaces) {
    const chosen = await selected(dir).catch(() => new Set());
    const providers = [...new Set(T.connections.filter((c) => chosen.has(connectionId(c))).map((c) => c.provider))];
    const sig = providers.join(",");
    if (spaceMarksSent.get(dir) !== sig) {
      spaceMarksSent.set(dir, sig);
      await PAGE.marks(providers.map((p) => markOf(p, providerName(p))), dir).catch(() => undefined);
    }
    const issues = chosen.size > 0 ? ((await issuesOf(dir, false).catch(() => null))?.issues ?? null) : [];
    if (issues === null) continue;
    const count = toDoOf(issues) || null;
    if (spaceCountsSent.get(dir) === count) continue;
    // Marked sent only once it was: one the host lost goes again on the next pass.
    if (await PAGE.count(count, dir).then(() => true, () => false)) spaceCountsSent.set(dir, count);
  }
}

/** Reads in flight that ask the trackers; the refresh button spins while there is one. */
let refreshes = 0;

/**
 * Reads the cached list again, and with [refresh] the trackers first, then draws. Never
 * rejects: it runs off timers and events, where a rejection would read as the plugin failing.
 */
async function reload(refresh) {
  if (!UI.dir) return;
  const dir = UI.dir;
  if (refresh) {
    refreshes += 1;
    UI.refreshing = true;
    UI.lastTried = Date.now();
    void draw();
  }
  try {
    const reply = await issuesOf(dir, refresh);
    if (UI.dir === dir) UI.reply = reply;
    if (refresh) askTeammates(dir, reply.issues).catch((e) => cs.log(`asking teammates: ${e?.message ?? e}`));
  } catch (e) {
    cs.log(`reading the issues: ${e?.message ?? e}`);
  } finally {
    if (refresh) {
      refreshes -= 1;
      UI.refreshing = refreshes > 0;
    }
  }
  if (refresh) followConnection();
  await draw();
  for (const [what, step] of [
    ["badging threads", badges],
    ["counting spaces", spaceMarks],
    ["telling the teammates", () => publishForTeammates(refresh)],
  ]) {
    try {
      await step();
    } catch (e) {
      cs.log(`${what}: ${e?.message ?? e}`);
    }
  }
}

// ---- coming back by itself: offline, and a page or start that failed

/** True when the last read could not reach CommandSlate or a tracker. */
const outOfReach = () => T.providersFailed || T.unavailable.size > 0;

let offlineTimer = null;
let offlineTries = 0;

/** After a read: while something is out of reach, reads again after a growing pause; once all answer, stops. */
function followConnection() {
  if (!outOfReach()) {
    offlineTries = 0;
    if (offlineTimer) clearTimeout(offlineTimer);
    offlineTimer = null;
    return;
  }
  if (offlineTimer) return;
  const ms = OFFLINE_RETRY_MS[Math.min(offlineTries, OFFLINE_RETRY_MS.length - 1)];
  offlineTries += 1;
  offlineTimer = setTimeout(() => {
    offlineTimer = null;
    if (T.connections.length > 0) void reload(true);
  }, ms);
}

/** The computer is back online: read now, with no wait. The polling above covers a frame that is never told. */
function backOnline() {
  offlineTries = 0;
  if (offlineTimer) clearTimeout(offlineTimer);
  offlineTimer = null;
  if (!UI.booted || UI.problem) return void recover();
  if (T.connections.length > 0 && refreshes === 0) void reload(true);
}
if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("online", backOnline);

let recoverTimer = null;
let recoverTries = 0;

/** Tries again after a growing pause: the start, when it never got through, else the page. */
function scheduleRecovery() {
  if (recoverTimer) return;
  const ms = RECOVER_MS[Math.min(recoverTries, RECOVER_MS.length - 1)];
  recoverTries += 1;
  recoverTimer = setTimeout(() => {
    recoverTimer = null;
    void recover();
  }, ms);
}

/** Back on its feet: the pending try again is dropped and the pauses start short again. */
function recovered() {
  recoverTries = 0;
  if (recoverTimer) clearTimeout(recoverTimer);
  recoverTimer = null;
}

/** One try again: the start over if it never got through, else the list read and drawn again. */
async function recover() {
  try {
    if (!UI.booted) return await openWorkspace(UI.workspace, true);
    await reload(UI.reply === null);
  } catch (e) {
    cs.log(`recovering Issues: ${e?.message ?? e}`);
    scheduleRecovery();
  }
}

const stateColorOf = (issue) => {
  if (/^#?[0-9a-f]{6}$/i.test(issue.stateColor ?? "")) return `#${issue.stateColor.replace("#", "")}`;
  if (issue.provider === "jira" && issue.stateType === "started") return "#1d7afc";
  if (issue.provider === "github" && issue.stateType === "unstarted") return "#1a7f37";
  if (issue.provider === "gitlab" && issue.stateType === "unstarted") return "#108548";
  return issue.stateType === "started" ? "#f2c94c" : undefined;
};

/** The issue each thread works, on its row: key, title as a reminder, and its status. */
async function badges() {
  const links = UI.reply?.links ?? [];
  const issues = UI.reply?.issues ?? [];
  const now = new Set();
  for (const link of links) {
    if (typeof link.threadId !== "string") continue;
    const issue = issues.find((i) => i.provider === link.provider && i.id === link.issueId);
    const badge = { label: link.key, title: issue ? `${link.key} · ${issue.title}` : link.key, icon: "ticket" };
    // Its row reads Merged once the thread's work is in.
    if (link.merged === true) badge.merged = true;
    if (issue) {
      badge.text = issue.title;
      badge.image = `assets/${issue.provider}.svg`;
      if (MARK_COLORS[issue.provider]) badge.imageColor = MARK_COLORS[issue.provider];
      if (issue.stateName) badge.status = issue.stateName;
      const color = stateColorOf(issue);
      if (color) badge.color = color;
    }
    now.add(link.threadId);
    await cs.badges.set(link.threadId, badge).catch(() => undefined);
  }
  for (const gone of [...UI.badged].filter((id) => !now.has(id))) await cs.badges.set(gone, null).catch(() => undefined);
  UI.badged = now;
}

async function readThreads() {
  UI.threads = await cs.threads.list().catch(() => UI.threads);
}

/** The status names and rules of every connection, for the accounts dialog. */
async function readRules() {
  for (const c of T.connections) {
    const id = connectionId(c);
    UI.rules[id] = await rulesFor(id);
  }
  void draw();
  for (const c of T.connections) {
    const id = connectionId(c);
    if (T.statuses.get(id) !== "connected") continue;
    try {
      UI.ruleNames[id] = await statusNames(id);
    } catch {
      UI.ruleNames[id] = "failed";
    }
    void draw();
  }
}

// ---- moves the rules made

/** Tells the operator of each move, with Undo and Turn off. */
function announceMoves(moves) {
  if (!moves.length) return;
  void reload(false);
  const dir = UI.dir;
  for (const move of moves) {
    const p = providerName(move.provider);
    void cs.ui.notify("success", W.issuesMovedTo(move.key, move.toState, p), { label: W.issuesUndo }, { label: W.issuesRuleTurnOff }).then((pressed) => {
      if (pressed === "action")
        undoMove(dir, move).then(
          () => reload(false),
          () => void cs.ui.notify("error", W.issuesUndoFailed(move.key)),
        );
      else if (pressed === "also")
        turnOffRule(move).then(
          () => (UI.rules[move.connectionId] = undefined),
          () => void cs.ui.notify("error", W.issuesRuleTurnOffFailed),
        );
    });
  }
}

/** Opens the issue a link names in the browser. */
async function openIssueOf(link) {
  const issue = (UI.reply?.issues ?? []).find((i) => i.provider === link.provider && i.id === link.issueId);
  if (issue?.url) await cs.open(issue.url);
}

async function check() {
  if (!UI.dir) return;
  try {
    const { moves, merged } = await checkThreads(UI.dir);
    announceMoves(moves);
    if (merged) void reload(false);
  } catch (e) {
    cs.log(`checking the issue threads: ${e?.message ?? e}`);
  }
}

// ---- what the page asks

const refusedWith = (kind, message) => {
  const e = new Error(message || kind);
  e.code = kind;
  return e;
};

const issueArg = (args) => {
  const item = args?.item;
  if (!isIssue(item) || typeof item.connectionId !== "string") throw refusedWith("failed", "not an issue");
  return item;
};

cs.handle("detail", async (args) => {
  const issue = issueArg(args);
  if (args.olderThan) {
    const page = await olderCommentsOf(issue, String(args.olderThan));
    return { comments: commentsJson(page.comments), olderComments: page.older };
  }
  const d = await detailOf(issue);
  return { description: d.description ?? null, assignee: d.assignee ?? null, comments: commentsJson(d.comments), olderComments: d.olderComments ?? null };
});

cs.handle("moveTargets", async (args) => (await moveTargetsOf(issueArg(args))).map((s) => ({ id: s.id, name: s.name, color: s.color ?? null, type: s.type, position: s.position })));

cs.handle("move", async (args) => {
  const issue = issueArg(args);
  const state = args.state;
  if (!state || typeof state.id !== "string" || typeof state.name !== "string") throw refusedWith("failed", "no status");
  try {
    await moveIssue(issue, state);
  } catch (e) {
    throw refusedWith(kindOf(e) === "reconnect" ? "reconnect" : "failed", e?.message);
  }
  void reload(false);
  return null;
});

cs.handle("comment", async (args) => {
  const issue = issueArg(args);
  const body = typeof args.body === "string" ? args.body : "";
  if (!body.trim()) throw refusedWith("failed", "The comment is empty.");
  try {
    await commentOn(issue, body);
  } catch (e) {
    const kind = kindOf(e);
    throw refusedWith(kind === "reconnect" || kind === "uncertain" ? kind : "failed", e?.message);
  }
  return null;
});

cs.handle("brief", async (args) => briefOf(issueArg(args)));

const kindOfProvider = (provider) => (isOpenClosed(provider) ? "repo" : provider === "jira" ? "project" : "team");

cs.handle("teams", async () => {
  if (!UI.dir) return [];
  const out = [];
  for (const c of await ticketReady(UI.dir)) {
    const id = connectionId(c);
    const one = { id, name: providerName(c.provider), label: c.label, kind: kindOfProvider(c.provider), priority: !isOpenClosed(c.provider), teams: [] };
    try {
      one.teams = (await teamsOf(id)).map((t) => ({ id: t.id, key: t.key ?? t.name, name: t.name }));
    } catch {
      one.error = true;
    }
    out.push(one);
  }
  return out;
});

cs.handle("labels", async (args) => labelsOf(String(args?.connectionId ?? ""), String(args?.teamId ?? "")));

cs.handle("defaultTeam", async (args) => {
  const id = String(args?.connectionId ?? "");
  if (!UI.dir || !id) return null;
  return lastTeamFor(UI.dir, id.split(":")[0], UI.folders);
});

// ---- what the page does

/** Starts a thread on [issue], in [repos] when given, else the ones its work goes in; its id, or null when the operator cancels. */
/**
 * Starts a thread on [issue] in [given] repos, else the ones its team's work
 * goes in: through the Start thread dialog, or with [builder] ({id, name}) at
 * once as that builder teammate's own thread, the brief composed here as the
 * dialog would ask for it. Rejects when the app refuses the start.
 */
async function startThreadFor(issue, given, builder) {
  const repos = given?.length ? given : UI.dir ? await reposFor(UI.dir, issue) : [];
  // The issue's own line stands in for a brief that could not be composed.
  const line = `${issue.key}: ${issue.title}\n${issue.url}`;
  const threadId = await cs.threads.start(
    builder
      ? {
          title: issue.title,
          brief: (await briefOf(issue).catch(() => "")) || line,
          teammateId: builder.id,
          ...(repos?.length ? { repos } : {}),
        }
      : {
          title: issue.title,
          heading: W.issuesStartThreadFor(issue.key),
          subtitle: issue.title,
          brief: line,
          briefRequest: { name: "brief", args: { item: issue } },
          briefPlaceholder: W.issuesBriefReading,
          rememberKey: `${issue.provider}:${issue.teamId ?? issue.teamKey ?? ""}`,
          ...(repos?.length ? { repos } : {}),
        },
  );
  if (!threadId || !UI.dir) return null;
  await readThreads();
  await learnRepos(UI.dir, threadId, issue);
  try {
    announceMoves(await threadStarted(UI.dir, threadId, issue));
  } catch (e) {
    cs.log(`applying the start rule: ${e?.message ?? e}`);
  }
  await reload(false);
  return threadId;
}

async function create(asked) {
  UI.filing = false;
  void draw();
  const id = String(asked.connectionId ?? "");
  const provider = id.split(":")[0];
  const p = providerName(provider);
  const teamId = String(asked.teamId ?? "");
  const title = String(asked.title ?? "").trim();
  if (!title || !teamId || !UI.dir) return void cs.ui.notify("error", W.ticketCouldNotCreate(p));
  if (!(await ticketReady(UI.dir)).some((c) => connectionId(c) === id)) return void cs.ui.notify("error", W.ticketSignInAgain(p));
  const priority = isOpenClosed(provider) ? 0 : Math.max(0, Math.min(4, Math.trunc(Number(asked.priority) || 0)));
  const labelIds = Array.isArray(asked.labelIds) ? asked.labelIds.filter((l) => typeof l === "string") : [];
  let issue;
  try {
    issue = await createIssue(id, { teamId, title, description: String(asked.description ?? ""), priority, labelIds });
  } catch (e) {
    const kind = kindOf(e);
    if (kind === "uncertain") {
      const home = await homeOf(id, teamId).catch(() => null);
      void cs.ui.notify("warning", W.ticketMayHaveBeenCreated(p), home ? { label: W.issuesOpenIn(p) } : undefined).then((pressed) => pressed === "action" && home && cs.open(home));
    } else if (kind === "reconnect") void cs.ui.notify("error", W.ticketSignInAgain(p));
    else void cs.ui.notify("error", W.ticketCouldNotCreate(p));
    return;
  }
  if (UI.folders.length === 1) await rememberTeamFor(UI.dir, provider, teamId, UI.folders[0]).catch(() => undefined);
  // A filter that hides it would leave the pane on an issue not listed.
  if (!filtered([issue], UI.filters).length) UI.filters = { ...NO_FILTERS };
  UI.selected = selectionOf(issue);
  await reload(false);
  void cs.ui.notify("success", W.issuesNewIssueCreated(issue.key, p), { label: W.issuesOpenIn(p) }).then((pressed) => pressed === "action" && cs.open(issue.url));
}

async function connectFrom(provider) {
  await connect(provider, UI.dir);
  await reload(true);
  if (UI.accounts) void readRules();
}

/** Moves an issue dragged to [toStage] on the Board, or snaps the board back if it cannot move. */
async function moveFromBoard(cardId, fromStage, toStage) {
  if (!cardId || !toStage || fromStage === toStage) return;
  const issue = (UI.reply?.issues ?? []).find((i) => selectionOf(i) === cardId);
  if (!issue) return draw();
  const p = providerName(issue.provider);
  if (!WRITABLE.includes(issue.provider)) {
    void cs.ui.notify("warning", W.issuesBoardCantMove(p));
    return draw();
  }
  try {
    const targets = await moveTargetsOf(issue);
    const target = targets.find((s) => s.type === toStage);
    if (!target) {
      void cs.ui.notify("warning", W.issuesBoardNoTarget(W.issuesStage[toStage] ?? toStage));
      return draw();
    }
    await moveIssue(issue, target);
    void cs.ui.notify("success", W.issuesMovedTo(issue.key, target.name, p));
    await reload(false);
  } catch (e) {
    const kind = kindOf(e);
    void cs.ui.notify("error", kind === "reconnect" ? W.ticketSignInAgain(p) : e?.message || `Could not move ${issue.key}`);
    return draw();
  }
}

const FILTER_KEYS = { stage: "stage", team: "team", status: "status", label: "label", account: "connection" };

cs.on("data", async ({ page, value }) => {
  if (page !== "issues" || !value || typeof value !== "object") return;
  let dirty = false;
  if (typeof value.view === "string" && VIEWS.includes(value.view) && value.view !== UI.view) {
    UI.view = value.view;
    await cs.storage.set("view", UI.view).catch(() => undefined);
    dirty = true;
  }
  if (typeof value.sort === "string" && SORTS.includes(value.sort) && value.sort !== UI.sort) {
    UI.sort = value.sort;
    await cs.storage.set("sort", UI.sort).catch(() => undefined);
    dirty = true;
  }
  if (typeof value.splitRatio === "number" && Number.isFinite(value.splitRatio)) {
    UI.splitRatio = Math.max(0.2, Math.min(0.8, value.splitRatio));
  }
  if (dirty) await draw();
});

cs.on("action", async ({ page, name, context }) => {
  if (page !== "issues") return;
  const ctx = context ?? {};
  switch (name) {
    case "connect":
    case "reconnect":
      return connectFrom(String(ctx.provider ?? ""));
    case "cancelConnect":
      return cancelConnect();
    case "install":
      UI.awaitingInstall = true;
      return cs.open(String(ctx.url ?? ""));
    case "newIssue":
      UI.filing = true;
      return draw();
    case "group":
      UI.grouped = !UI.grouped;
      await cs.storage.set("grouped", UI.grouped);
      return draw();
    case "accounts":
      UI.accounts = true;
      void readRules();
      return draw();
    case "refresh":
      return reload(true);
    case "retry":
      // The fallback's Retry: now, and the pauses start short again.
      recovered();
      return recover();
    case "filter":
      if (ctx.filter === "search") UI.filters = { ...UI.filters, search: String(ctx.value ?? "") };
      else if (FILTER_KEYS[ctx.filter]) UI.filters = { ...UI.filters, [FILTER_KEYS[ctx.filter]]: typeof ctx.value === "string" ? ctx.value : null };
      return draw();
    case "clearFilters":
      UI.filters = { ...NO_FILTERS };
      return draw();
    case "open":
      UI.selected = typeof ctx.item === "string" ? ctx.item : null;
      return draw();
    case "openBoardCard":
      UI.selected = typeof ctx.card === "string" ? ctx.card : null;
      return draw();
    case "boardMove":
      return moveFromBoard(typeof ctx.card === "string" ? ctx.card : "", typeof ctx.from === "string" ? ctx.from : "", typeof ctx.to === "string" ? ctx.to : "");
    case "close":
      // The pane names its item; the dialogs do not.
      if (ctx.item) UI.selected = null;
      else {
        UI.accounts = false;
        UI.filing = false;
      }
      return draw();
    case "startThread":
      if (isIssue(ctx.item)) await startThreadFor(ctx.item);
      return;
    case "openThread":
      if (typeof ctx.item?.threadId === "string") await cs.threads.open(ctx.item.threadId);
      return;
    case "show":
      if (typeof ctx.site === "string" && UI.dir) await setShown(UI.dir, ctx.site, ctx.shown === true);
      return reload(true);
    case "disconnect":
      if (typeof ctx.account === "string") await disconnect(ctx.account);
      return reload(false);
    case "setRules":
      if (typeof ctx.site === "string" && ctx.rules && typeof ctx.rules === "object") {
        UI.rules[ctx.site] = rulesFrom(ctx.rules);
        void draw();
        await saveRules(ctx.site, ctx.rules).catch(() => void cs.ui.notify("error", W.issuesRulesSaveFailed));
      }
      return;
    case "create":
      return create(ctx);
    default:
      return;
  }
});

// ---- the workspace and the timers

const TIMERS = { refresh: null, install: null, check: null };

/** Starts the refresh and rule-check timers only while at least one tracker is connected. */
function syncTimers() {
  if (T.connections.length > 0) {
    // Off the page too: every space's sidebar count stays current.
    TIMERS.refresh ??= setInterval(() => void reload(true), REFRESH_MS);
    TIMERS.install ??= setInterval(() => UI.awaitingInstall && void reload(true), INSTALL_POLL_MS);
    TIMERS.check ??= setInterval(() => void check(), CHECK_MS);
  } else {
    for (const k of Object.keys(TIMERS)) {
      if (TIMERS[k]) clearInterval(TIMERS[k]);
      TIMERS[k] = null;
    }
  }
}
changes.add(syncTimers);

async function ensureProviders() {
  if (T.providers.length || UI.readingProviders) return;
  UI.readingProviders = true;
  void draw();
  try {
    await loadProviders();
  } catch (e) {
    cs.log(`reading the trackers: ${e?.message ?? e}`);
  } finally {
    UI.readingProviders = false;
  }
  await draw();
}

/** Counts the space switches, so a slow one overtaken by the next lets it be. */
let opening = 0;

/**
 * Opens [workspace]'s Issues; with [again], the same space over (a start that
 * failed). The connections that can't be read leave the page drawn from what
 * is known, with a try again on its way, never blank and never waiting for good.
 */
async function openWorkspace(workspace, again = false) {
  const dir = workspace?.dir ?? null;
  if (dir === UI.dir && UI.booted && !again) return;
  const turn = ++opening;
  const sameSpace = dir === UI.dir;
  UI.workspace = workspace ?? null;
  // The space left stays on screen while the next one's issues are read from the cache, then the page is
  // drawn once with them: never blank, never a skeleton or an empty state between two spaces' lists.
  let loaded = true;
  try {
    await load();
  } catch (e) {
    loaded = false;
    cs.log(`reading the connections: ${e?.message ?? e}`);
  }
  const reply = dir && loaded ? await issuesOf(dir, false).catch(() => null) : null;
  const threads = await cs.threads.list().catch(() => UI.threads);
  if (turn !== opening) return;
  UI.dir = dir;
  UI.folders = Array.isArray(workspace?.folders) ? workspace.folders : [];
  // The same space opened over keeps what it showed until something newer is read.
  UI.reply = reply ?? (sameSpace ? UI.reply : null);
  UI.threads = threads;
  if (!sameSpace) {
    UI.selected = null;
    UI.filters = { ...NO_FILTERS };
    UI.accounts = false;
    UI.filing = false;
  }
  // Nothing cached for this space yet: it is loading until the tracker answers, not "all caught up".
  UI.opening = T.connections.length > 0 && (UI.reply?.issues?.length ?? 0) === 0;
  if (!sameSpace) resetTeammates();
  syncTimers();
  if (!loaded) {
    // Drawn from what is known (the fallback, as the connections can't be read), and started again shortly.
    UI.booted = false;
    await draw();
    scheduleRecovery();
    return;
  }
  await draw();
  if (T.connections.length > 0 || UI.visible) await loadProviders().catch((e) => cs.log(`reading the trackers: ${e?.message ?? e}`));
  if (turn !== opening) return;
  UI.booted = true;
  recovered();
  void spaceMarks().catch((e) => cs.log(`counting spaces: ${e?.message ?? e}`));
  if (!dir) return draw();
  for (const [what, step] of [
    ["badging threads", badges],
    ["telling the teammates", () => publishForTeammates(false)],
    ["showing ticket cards", showCards],
  ]) {
    try {
      await step();
    } catch (e) {
      cs.log(`${what}: ${e?.message ?? e}`);
    }
  }
  if (T.connections.length > 0) {
    await reload(true);
    if (turn !== opening) return;
    void check();
  }
  UI.opening = false;
  await draw();
}

cs.on("workspace", (w) => void openWorkspace(w));
cs.on("threads", async () => {
  await readThreads();
  await draw();
  // A card and a note name the thread their ticket went to.
  await showCards();
  await publishForTeammates();
});
cs.on("pageShown", ({ page }) => {
  if (page !== "issues") return;
  UI.visible = true;
  // A start or a page that failed tries again now, with the operator looking.
  if (!UI.booted || UI.problem) {
    recovered();
    return void recover();
  }
  if (!T.providers.length) void ensureProviders();
  if (T.connections.length === 0 || refreshes > 0) return;
  // Issues read a while ago are read again, but not on every glance at the page.
  const age = UI.reply?.fetchedAt ? Date.now() - Date.parse(UI.reply.fetchedAt) : Infinity;
  if (UI.awaitingInstall || (age > STALE_MS && Date.now() - UI.lastTried > MIN_READ_GAP_MS)) void reload(true);
});
cs.on("pageHidden", ({ page }) => {
  if (page === "issues") UI.visible = false;
});

(async () => {
  UI.grouped = (await cs.storage.get("grouped").catch(() => null)) !== false;
  const savedView = await cs.storage.get("view").catch(() => null);
  if (typeof savedView === "string" && VIEWS.includes(savedView)) UI.view = savedView;
  const savedSort = await cs.storage.get("sort").catch(() => null);
  if (typeof savedSort === "string" && SORTS.includes(savedSort)) UI.sort = savedSort;
  await openWorkspace(await cs.workspace.current().catch(() => null));
})();
