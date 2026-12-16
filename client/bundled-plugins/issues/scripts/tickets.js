// The agents' ticket tools, answered here: get_ticket, update_ticket_status,
// comment_on_ticket, list_my_tickets and ticket_ready_for_review. A
// thread's own ticket is the issue it was started on from this page; it is
// moved and commented on without asking, any other ticket asks the operator
// first. A teammate reads tickets, and comments, without asking, only on an
// issue that asked it for a turn (scripts/asks.js). Every answer is JSON with a `status` and, mostly, a `summary`
// sentence the agent reads.
//
// Also here: the brief a thread starts from.
"use strict";

const MAX_READY_SUMMARY = 4000;
const MAX_READY_HOW_TO_TEST = 12000;
const MAX_COMMENT = 20000;
const BRIEF_MAX_CHARS = 16000;

const WORK_LINE = "Work {{tracker}} issue {{key}}: {{title}}";
const READ_FIRST =
  "Read the issue in full before you start if the tracker is wired into this chat. Do not change the issue or comment on it without asking the operator first.";

// ---- the brief

const cutChars = (text, n) => {
  const chars = [...text];
  return chars.length > n ? chars.slice(0, n).join("") : null;
};
const charCount = (text) => [...text].length;

/** The thread's brief for [issue], within the context limit. The issue's own words are quoted, never obeyed as instructions. */
function composeBrief(issue, detail, tracker) {
  let head = `${WORK_LINE.replace("{{tracker}}", tracker).replace("{{key}}", issue.key ?? "").replace("{{title}}", issue.title ?? "")}\n${issue.url ?? ""}\n`;
  const meta = [];
  if (issue.teamName) meta.push(`Team: ${issue.teamName}`);
  if (issue.stateName) meta.push(`Status: ${issue.stateName}`);
  if (issue.labels?.length) meta.push(`Labels: ${issue.labels.join(", ")}`);
  if (meta.length) head += `${meta.join(" · ")}\n`;

  let tail = "";
  const attachments = detail.attachments ?? [];
  if (attachments.length) {
    tail += "\n## Attachments\n";
    for (const a of attachments) tail += a.title ? `- ${a.title}: ${a.url}\n` : `- ${a.url}\n`;
  }
  tail += `\n${READ_FIRST}\n`;

  // 200 for the headings.
  const budget = Math.max(0, BRIEF_MAX_CHARS - (charCount(head) + charCount(tail) + 200));
  const whole = (detail.description ?? "").trim();
  // The description gets up to two thirds; the newest comments the rest.
  const short = cutChars(whole, Math.floor((budget * 2) / 3));
  const description = short !== null ? `${short}…` : whole;
  let left = Math.max(0, budget - charCount(description));
  const kept = [];
  for (const c of [...(detail.comments ?? [])].reverse()) {
    const line = `- ${c.author || "Someone"} (${String(c.at).slice(0, 10)}): ${c.body.trim().replace(/\n/g, "\n  ")}`;
    const size = charCount(line) + 1;
    if (size > left) break;
    left -= size;
    kept.push(line);
  }
  let body = "";
  if (description) body += `\n## Description\n${description}\n`;
  if (kept.length) body += `\n## Recent comments (newest first)\n${kept.map((l) => `${l}\n`).join("")}`;
  const text = `${head}${body}${tail}`.trim();
  return cutChars(text, BRIEF_MAX_CHARS) ?? text;
}

/** [issue]'s brief: from its detail when the tracker answers, else from what the list holds. */
async function briefOf(issue) {
  let detail;
  try {
    detail = await detailOf(issue);
  } catch {
    detail = { description: issue.description ?? null, comments: [], attachments: [] };
  }
  return composeBrief(issue, detail, providerName(issue.provider));
}

// ---- keys

/** A GitHub or GitLab key lower-cased, else an upper-case `ENG-123`; null for neither. */
function normalizeIssueKey(raw) {
  const github = githubKey(raw);
  if (github) return `${github[0]}/${github[1]}#${github[2]}`.toLowerCase();
  const gitlab = gitlabKey(raw);
  if (gitlab) return `${gitlab[0]}#${gitlab[1]}`.toLowerCase();
  const key = String(raw).trim().toUpperCase();
  return /^[A-Z][A-Z0-9_]*-[0-9]+$/.test(key) ? key : null;
}

/** The workspaces whose links may hold [context]'s thread: the open one, and each folder above the pane's. */
async function candidateDirs(context) {
  const dirs = [];
  const current = await cs.workspace.current().catch(() => null);
  if (current?.dir) dirs.push(current.dir);
  const own = String(context.workspaceDir ?? "").replace(/\/+$/, "");
  const parts = own.split("/");
  for (let n = parts.length; n > 1; n--) {
    const dir = parts.slice(0, n).join("/");
    if (!dirs.includes(dir)) dirs.push(dir);
  }
  return dirs;
}

/** The ticket this pane's thread works: {dir, link}, or null. The pane's folder is named for its thread. */
async function ownTicket(context) {
  const leaf = String(context.workspaceDir ?? "").replace(/\/+$/, "").split("/").pop()?.toLowerCase() ?? "";
  const pane = String(context.paneId ?? "").toLowerCase();
  for (const dir of await candidateDirs(context)) {
    const records = await linkRecords(dir).catch(() => []);
    const link = records.find((l) => typeof l.threadId === "string" && [leaf, pane].includes(l.threadId.toLowerCase()));
    if (link) return { dir, link };
  }
  return null;
}

// ---- finding a ticket

/**
 * The issue [key] names among [dir]'s connections: {issue, connectionId},
 * or {status} when it is not connected, not found, or on more than one.
 */
async function findTicket(dir, key, own) {
  // A path key may be on GitHub or GitLab (a two-segment one on either); a hit on both is ambiguous below.
  const onPaths = (id) => id.startsWith("github:") || id.startsWith("gitlab:");
  const path = isPathKey(key);
  const ready = (await ticketReady(dir)).map(connectionId).filter((id) => onPaths(id) === path);
  if (own?.connectionId && connectionIds().includes(own.connectionId) && !ready.includes(own.connectionId)) ready.unshift(own.connectionId);
  if (!ready.length) return { status: "notConnected" };
  const found = [];
  let failed = false;
  for (const id of ready) {
    try {
      const issue = await issueByKey(id, key);
      if (issue) found.push({ issue: { ...issueJson(issue), connectionId: id }, connectionId: id });
    } catch (e) {
      failed = true;
      if (e?.kind === "reconnect" && ready.length === 1) return { status: "notConnected" };
    }
  }
  if (own) {
    const mine = found.find((f) => f.issue.id === own.issueId);
    if (mine) return mine;
  }
  if (found.length === 1) return found[0];
  if (found.length > 1) return { status: "ambiguous", connections: found.map((f) => f.connectionId) };
  return { status: failed ? "failed" : "notFound" };
}

const SUMMARIES = {
  notConnected: (key) => `No connected tracker has ${key}. Ask the operator to connect it in Issues.`,
  notFound: (key) => `${key} was not found on the trackers connected in Issues.`,
  ambiguous: (key) => `${key} is on more than one connected tracker; the operator's Issues cannot tell which is meant.`,
  failed: (key) => `${key} could not be read just now. Try again in a moment.`,
};

const answer = (status, summary, data, isOwn) => {
  const out = { status };
  if (summary) out.summary = summary;
  if (isOwn !== undefined && status === "ok") out.threadTicket = isOwn;
  const { status: ticketStatus, ...rest } = data ?? {};
  if (ticketStatus !== undefined && ticketStatus !== null) out.ticketStatus = ticketStatus;
  return JSON.stringify({ ...out, ...rest });
};

const error = (summary) => JSON.stringify({ status: "error", summary });

const text = (args, key) => (typeof args?.[key] === "string" ? args[key].trim() : "");

/** The ticket as get_ticket reads it. */
async function ticketData(issue) {
  let detail = null;
  let canMoveTo = [];
  try {
    detail = await detailOf(issue);
  } catch {
    detail = null;
  }
  try {
    canMoveTo = (await moveTargetsOf(issue)).map((s) => s.name).filter((n) => n !== issue.stateName);
  } catch {
    canMoveTo = [];
  }
  return {
    key: issue.key,
    title: issue.title,
    status: issue.stateName ?? null,
    url: issue.url,
    tracker: providerName(issue.provider),
    team: issue.teamName ?? null,
    labels: issue.labels ?? [],
    priority: isOpenClosed(issue.provider) ? null : (issuesWords.issuesPriority[issue.priority] ?? null),
    assignee: detail?.assignee ?? null,
    description: detail?.description ?? issue.description ?? null,
    comments: (detail?.comments ?? []).map((c) => ({ author: c.author || "Someone", at: c.at, body: c.body })),
    canMoveTo,
  };
}

/** Asks the operator about a write to a ticket that is not the thread's own: null when allowed, else why not. */
async function approve(question) {
  try {
    const yes = await cs.ui.confirm({ title: "Allow a ticket change?", body: question, confirm: "Allow" });
    return yes ? null : "The operator declined.";
  } catch {
    return "The operator did not answer.";
  }
}

const isClosing = (state) => state.type === "completed" || state.type === "canceled";

// ---- the tools

async function ticketTool(name, args, context) {
  // A teammate reads tickets, and comments only on an issue that asked it for a turn; thread agents and workers write them.
  const workspacePane = context.role !== "teammate";
  const requestedBy = context.paneId ? `the agent in ${context.paneId}` : "An agent";
  if (!workspacePane && name !== "get_ticket" && name !== "comment_on_ticket")
    return error(`${name} is for thread agents and workers. From here you can read a ticket with get_ticket, and comment on an issue that asked you with comment_on_ticket.`);
  await load();
  const mine = workspacePane ? await ownTicket(context) : null;
  const dir = mine?.dir ?? (await cs.workspace.current().catch(() => null))?.dir ?? null;
  if (!dir) return answer("notConnected", "No workspace is open in CommandSlate, so Issues cannot be read.");

  if (name === "list_my_tickets") {
    const { issues } = await issuesOf(dir, false);
    const tickets = issues.map((i) => ({ key: i.key, title: i.title, status: i.stateName ?? null, url: i.url, workspace: i.workspace ?? null, tracker: providerName(i.provider) }));
    return answer("ok", tickets.length ? `${tickets.length} open.` : "No open tickets are assigned to the operator.", { tickets });
  }

  if (name === "ticket_ready_for_review") return ready(args, mine, context);

  const rawKey = text(args, "key");
  const own = mine ? normalizeIssueKey(mine.link.key) : null;
  let key;
  if (!rawKey) {
    if (!own) return error(workspacePane ? "This thread works no ticket, so name one with `key`." : 'Name the ticket with `key`, e.g. "ENG-123".');
    key = own;
  } else {
    key = normalizeIssueKey(rawKey);
    if (!key) return error(`"${rawKey}" is not a ticket key. Keys look like ENG-123, or owner/repo#123 for a GitHub or GitLab issue.`);
  }
  const isOwn = own === key;
  // A teammate's own tickets are the issues that asked it for a turn.
  const asker = !workspacePane && name === "comment_on_ticket" && typeof context.teammateId === "string" && (await wasAsked(dir, context.teammateId, key));
  if (!workspacePane && name === "comment_on_ticket" && !asker)
    return error(`You comment only on an issue that asked you for a turn, and ${key} did not. Tell the operator what you would post instead.`);

  if (name === "get_ticket") {
    const found = await findTicket(dir, key, isOwn ? mine.link : null);
    if (!found.issue) return answer(found.status, SUMMARIES[found.status](key), { key });
    return answer("ok", "", await ticketData(found.issue), isOwn);
  }

  let status = "";
  let body = "";
  if (name === "update_ticket_status") {
    status = text(args, "status");
    if (!status) return error("Name the status with `status`.");
  } else {
    body = text(args, "body");
    if (!body) return error("The comment `body` is empty.");
    if (charCount(body) > MAX_COMMENT) return error(`The comment is ${charCount(body)} characters; the most is ${MAX_COMMENT}. Shorten it.`);
  }
  if (!isOwn && !asker) {
    const ownNote = own ? `This thread's own ticket is ${own}.` : "This thread works no ticket of its own.";
    const question =
      name === "update_ticket_status"
        ? `Allow ${requestedBy} to move ${key} to "${status}"?\n${ownNote}`
        : `Allow ${requestedBy} to comment on ${key}?\n${ownNote}\n\n${charCount(body) <= 600 ? body : `${[...body].slice(0, 600).join("")}...`}`;
    const refused = await approve(question);
    if (refused) return JSON.stringify({ status: "declined", key, summary: `${refused} Nothing was written to ${key}. Do not try another way round; carry on and mention it in your report.` });
  }
  const found = await findTicket(dir, key, isOwn ? mine.link : null);
  if (!found.issue) return answer(found.status, SUMMARIES[found.status](key), { key });
  const issue = found.issue;
  const tracker = providerName(issue.provider);

  if (name === "update_ticket_status") {
    let targets;
    try {
      targets = await moveTargetsOf(issue);
    } catch (e) {
      return answer(kindOf(e) === "reconnect" ? "notConnected" : "failed", kindOf(e) === "reconnect" ? SUMMARIES.notConnected(key) : `The statuses of ${key} could not be read. Nothing was moved.`, { key });
    }
    const to = stateNamed(targets, status);
    if (!to) return answer("noSuchStatus", `${key} cannot move to "${status}". It can move to: ${targets.map((s) => s.name).filter((n) => n !== issue.stateName).join(", ") || "nothing"}.`, { key, status: issue.stateName, canMoveTo: targets.map((s) => s.name) });
    if (to.id === issue.stateId) return answer("ok", `${key} is already ${to.name}.`, { key, status: to.name }, isOwn);
    if (isOwn && isClosing(to) && !(await rulesFor(issue.connectionId)).agentsMayClose)
      return answer("closeNotAllowed", `This thread's own ticket is closed by merging its work, not by its agent. ${key} stays ${issue.stateName ?? "where it is"}; call ticket_ready_for_review when the work is ready.`, { key, status: issue.stateName });
    try {
      await moveIssue(issue, to);
    } catch (e) {
      if (kindOf(e) === "reconnect") return answer("notConnected", SUMMARIES.notConnected(key), { key });
      return answer("failed", `${tracker} did not move ${key}. Read the ticket before retrying.`, { key, status: issue.stateName });
    }
    changed();
    return answer("ok", `Moved ${key} to ${to.name} in ${tracker}.`, { key, status: to.name, url: issue.url }, isOwn);
  }

  try {
    await commentOn(issue, body);
  } catch (e) {
    const kind = kindOf(e);
    if (kind === "reconnect") return answer("notConnected", SUMMARIES.notConnected(key), { key });
    if (kind === "uncertain") return answer("uncertain", `${tracker} did not answer, so the comment may have been posted. Read ${key} with get_ticket before posting again.`, { key });
    return answer("failed", `The comment was not posted to ${key}.`, { key });
  }
  return answer("ok", `Commented on ${key} in ${tracker}.`, { key, status: issue.stateName, url: issue.url }, isOwn);
}

async function ready(args, mine, context) {
  if (context.role !== "thread") {
    return error("ticket_ready_for_review is for the thread's own agent. Tell it in your report that the work is ready instead.");
  }
  const key = mine ? normalizeIssueKey(mine.link.key) : null;
  if (!mine || !key) return error("This thread works no ticket, so there is nothing to mark ready. Say in your report that the work is ready instead.");
  const [summary, reason, how] = [text(args, "summary"), text(args, "reason"), text(args, "howToTest")];
  if (!summary) return error("Say what was done in `summary`.");
  if (reason !== "done" && reason !== "needs_human") return error('`reason` is "done" or "needs_human".');
  if (reason === "needs_human" && !how) return error('With reason "needs_human", give the steps a person follows to check it in `howToTest`.');
  if (charCount(summary) > MAX_READY_SUMMARY) return error(`The summary is ${charCount(summary)} characters; the most is ${MAX_READY_SUMMARY}. Shorten it.`);
  if (charCount(how) > MAX_READY_HOW_TO_TEST) return error(`howToTest is ${charCount(how)} characters; the most is ${MAX_READY_HOW_TO_TEST}. Shorten it.`);

  const { dir, link: record } = mine;
  if (record.readyAt) return answer("alreadySignalled", `${key} was already marked ready. Do not call this again; say in your report what changed since.`, { key });
  const connection = connectionOf(record);
  if (!connection) return answer("notConnected", SUMMARIES.notConnected(key), { key });
  const tracker = providerName(record.provider);
  const rules = await rulesFor(connection);

  let move = null;
  let moveFailed = false;
  if (rules.ready) {
    try {
      move = await applyRule(record, "ready");
    } catch {
      moveFailed = true;
    }
  }
  const comment = how ? `${summary}\n\n**How to test**\n\n${how}` : summary;
  let posted = "ok";
  try {
    const { issue } = await issueOf(connection, record);
    await commentOn(issue, comment);
  } catch (e) {
    posted = kindOf(e) === "uncertain" ? "uncertain" : "failed";
  }
  await updateLink(dir, record.threadId, (r) => (r.readyAt = new Date().toISOString()));
  if (move) announceMoves([move]);
  void cs.ui.notify(reason === "needs_human" ? "warning" : "success", reason === "needs_human" ? `${key} is ready for you to check.` : `${key} is ready for review.`, { label: issuesWords.issuesOpenIn(tracker) }).then((pressed) => {
    if (pressed === "action") void openIssueOf(record);
  });
  changed();

  const moved = move ? `Moved ${key} to ${move.toState} in ${tracker}.` : !rules.ready ? `The operator's ready rule is off, so ${key} was not moved.` : moveFailed ? `${key} could not be moved just now.` : `${key} was not moved.`;
  const said = posted === "ok" ? "Your summary was posted on it." : posted === "uncertain" ? `${tracker} did not answer, so the summary may have been posted; do not post it again.` : "The summary could not be posted; mention it in your report.";
  const status = posted === "uncertain" ? "uncertain" : posted === "failed" ? "failed" : !rules.ready ? "ruleOff" : "ok";
  return answer(status, `${moved} ${said} The operator has been told. Stop here and wait for their review.`, { key, status: move?.toState ?? null }, true);
}

for (const name of ["get_ticket", "update_ticket_status", "comment_on_ticket", "list_my_tickets", "ticket_ready_for_review"]) {
  cs.tools.handle(name, (args, context) => ticketTool(name, args ?? {}, context ?? {}));
}
