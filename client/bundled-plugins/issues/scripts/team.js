// Teammates and tickets. A teammate hands work on as a ticket: it calls
// propose_ticket, and the proposal shows as a card above its composer with
// Create, Edit (the new-issue form, filled in) and Not now. Nothing is filed
// until the operator presses one. A filed ticket's card offers a thread on
// it, started in the repos the teammate named: Pass to <builder> first when
// the space has a builder teammate, whose own thread it then is, and Start
// thread for an ordinary one.
//
// What the teammates are told is published for the engine: how to hand work
// on, with the trackers and teams they can file in (cs.agents.context), and
// ahead of each message, their tickets' status (cs.agents.note).
"use strict";

const TEAM = {
  /** Each connection's teams for the hand-off: [{key, name}], or "failed". */
  teams: {},
  /** The hand-off and notes last published, so an unchanged one is not written again. */
  handOff: undefined,
  notes: {},
};

const teamWords = {
  proposed: (p, where) => (where ? `Proposed ticket · ${p} · ${where}` : `Proposed ticket · ${p}`),
  create: (p) => `Create in ${p}`,
  edit: "Edit first",
  notNow: "Not now",
  filed: (key, p) => `Filed ${key} in ${p}`,
  startThread: W.issuesStartThread,
  passTo: (name) => `Pass to ${name}`,
  couldNotPass: (key, name, why) => `Couldn't pass ${key} to ${name}${why ? `: ${why}` : "."}`,
  addBuilder: "Add a builder",
  couldNotAddBuilder: (why) => `Couldn't open the new builder form${why ? `: ${why}` : "."}`,
  couldNotStart: (key, why) => `Couldn't start a thread on ${key}${why ? `: ${why}` : "."}`,
  openThread: W.issuesOpenThread,
  openIn: W.issuesOpenIn,
  dismiss: "Dismiss",
  /** Who works a filed ticket's thread, and how it stands when known: "Bob is building", "Bob · done", "In a thread". */
  inThread: (builder, state) => {
    const who = builder ?? W.issuesInAThread;
    if (state) return W.issuesThreadState(who, state);
    return builder ? W.issuesBuilding(builder) : who;
  },
  threadDone: W.issuesThreadDone,
  threadWaiting: W.issuesThreadWaiting,
  repos: (names) => `Repos: ${names.join(", ")}`,
};

const MAX_CARD_DESCRIPTION = 420;
const MAX_HAND_OFF_TEAMS = 12;

// ---- what is kept: the proposals and the tickets they filed, per workspace

/** Every proposal in [dir]: {id, teammateId, connectionId, teamId, team, title, description, priority, labels, repos, state, issue?, threadId?, builder?: {id, name}}. */
async function proposalsOf(dir) {
  const saved = await cs.storage.get(wsKey(dir, "proposals")).catch(() => null);
  return Array.isArray(saved) ? saved.filter((p) => p && typeof p === "object" && typeof p.id === "string") : [];
}

/** Changes [dir]'s proposals with [change], which may return a new list. */
function changeProposals(dir, change) {
  return serial(wsKey(dir, "proposals"), async () => {
    const list = await proposalsOf(dir);
    const next = change(list) ?? list;
    await cs.storage.set(wsKey(dir, "proposals"), next);
    return next;
  });
}

const cardId = (proposal) => proposal.id;
const proposalOfPage = (page) => (typeof page === "string" && page.startsWith("card-") ? page.slice(5) : null);

// ---- the tool

const kindWord = { team: "team key or name", repo: "repository as owner/repo", project: "project key", gitlab: "project as group/project" };

/** The connection [asked] names among [ready]: by id, provider or label; the only one when it names none. */
function trackerNamed(ready, asked) {
  const want = String(asked ?? "").trim().toLowerCase();
  if (!want) return ready.length === 1 ? ready[0] : null;
  return (
    ready.find((c) => connectionId(c).toLowerCase() === want) ??
    (ready.filter((c) => c.provider === want).length === 1 ? ready.find((c) => c.provider === want) : null) ??
    ready.find((c) => String(c.label ?? "").toLowerCase() === want) ??
    null
  );
}

/** The team [asked] names in [id]: by id, key or name; the only one when it names none. */
async function teamNamed(id, asked) {
  const teams = await teamsOf(id).catch(() => []);
  const want = String(asked ?? "").trim().toLowerCase();
  if (!want) return teams.length === 1 ? teams[0] : null;
  return teams.find((t) => [t.id, t.key, t.name].some((v) => String(v ?? "").toLowerCase() === want)) ?? null;
}

cs.tools.handle("propose_ticket", async (args, context) => {
  const teammateId = typeof context.teammateId === "string" ? context.teammateId : "";
  if (!teammateId) return { text: JSON.stringify({ status: "failed", summary: "Only a teammate proposes tickets." }), isError: true };
  const dir = UI.dir;
  if (!dir) return { text: JSON.stringify({ status: "notConnected", summary: "No workspace is open in CommandSlate." }), isError: true };
  const title = String(args.title ?? "").trim().slice(0, 250);
  if (!title) return { text: JSON.stringify({ status: "failed", summary: "A ticket needs a title." }), isError: true };
  const ready = await ticketReady(dir);
  if (!ready.length) return JSON.stringify({ status: "notConnected", summary: "No tracker is connected in Issues for this workspace: hand the work on as a thread, or tell the developer to connect one." });
  const tracker = trackerNamed(ready, args.tracker);
  if (!tracker) {
    const ids = ready.map((c) => `"${connectionId(c)}" (${providerName(c.provider)} · ${c.label})`).join(", ");
    return { text: JSON.stringify({ status: "ambiguous", summary: `Ask the developer which tracker this goes to, then pass its id as "tracker": ${ids}.` }), isError: true };
  }
  const id = connectionId(tracker);
  const team = await teamNamed(id, args.team);
  const labels = Array.isArray(args.labels) ? args.labels.filter((l) => typeof l === "string").slice(0, 20) : [];
  // The repos it names, held to the workspace's; none named or known, the ones its team's work goes in.
  const { added, found } = await workspaceRepos();
  const repos = [];
  const unknown = [];
  const notAdded = [];
  for (const name of Array.isArray(args.repos) ? args.repos.filter((r) => typeof r === "string").slice(0, 32) : []) {
    const repo = repoNamed(added, name);
    if (repo) {
      if (!repos.includes(repo.path)) repos.push(repo.path);
    } else (repoNamed(found, name) ? notAdded : unknown).push(name);
  }
  const picked = repos.length === 0;
  if (picked) repos.push(...(await reposFor(dir, { provider: tracker.provider, teamId: team?.id, teamKey: team?.key, teamName: team?.name, labels })));
  const proposal = {
    id: `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    teammateId,
    connectionId: id,
    teamId: team?.id ?? null,
    team: team ? (team.key ?? team.name) : null,
    title,
    description: String(args.description ?? "").slice(0, 20000),
    priority: Math.max(0, Math.min(4, Math.trunc(Number(args.priority) || 0))),
    labels,
    repos,
    state: "open",
  };
  // One open proposal a teammate: a new one stands in for the last.
  const replaced = [];
  await changeProposals(dir, (list) => {
    for (const p of list) if (p.teammateId === teammateId && p.state === "open") replaced.push(p.id);
    return [...list.filter((p) => !replaced.includes(p.id)), proposal];
  });
  for (const gone of replaced) await cs.cards.clear(gone).catch(() => undefined);
  await showCard(proposal);
  const notes = [];
  if (!team) notes.push(`The team "${String(args.team ?? "")}" was not found, so the developer picks one when they press Create.`);
  if (unknown.length) notes.push(`Not repos of this workspace, so left out: ${unknown.join(", ")}.`);
  if (notAdded.length) notes.push(`Found in the workspace but not added to it, so a thread cannot work there until the developer adds them: ${notAdded.join(", ")}.`);
  const names = repos.map(leafOf);
  if (names.length) notes.push(`${picked ? "Repos picked for it" : "Repos"}: ${names.join(", ")}.`);
  else if (added.length) notes.push(`No repo was picked; the developer chooses when they start its thread. Repos here: ${added.map((r) => r.name).join(", ")}.`);
  return JSON.stringify({
    status: "shown",
    repos: names,
    summary: `Shown to the developer as a card with Create and Edit; nothing is filed until they press one. ${notes.join(" ")} Introduce it in a sentence; do not repeat the description.`.replace(/\s+/g, " "),
  });
});

// ---- the card

/** The start of a description for the card: its headings as bold lines, so the card stays a card. */
const excerpt = (text) => {
  const t = String(text ?? "")
    .replace(/^#{1,6}\s+(.+?)\s*#*$/gm, "**$1**")
    .trim();
  return t.length > MAX_CARD_DESCRIPTION ? `${t.slice(0, MAX_CARD_DESCRIPTION).trimEnd()}…` : t;
};

/** The open workspace's builder teammates, [{id, name}], as the team stands now. */
async function buildersNow() {
  const team = await cs.team.list().catch(() => []);
  return (Array.isArray(team) ? team : [])
    .filter((t) => t && t.role === "builder" && typeof t.id === "string" && t.id)
    .map((t) => ({ id: t.id, name: String(t.name ?? "").trim() || "builder" }));
}

/** The card of [proposal] as it stands; [editing] adds the form over it, and a filed one offers each of [builders] the work. */
function cardComponents(proposal, editing, builders = []) {
  const p = providerName(proposal.connectionId.split(":")[0]);
  const out = [];
  const add = (c) => (out.push(c), c.id);
  const rows = [];
  const actions = [];
  if (proposal.state === "open") {
    const badges = [
      add({ id: "b_state", component: "Badge", text: "Proposed ticket", tone: "info" }),
      add({ id: "b_tracker", component: "Badge", text: proposal.team ? `${p} · ${proposal.team}` : p, tone: "neutral" }),
    ];
    if (proposal.priority >= 1 && proposal.priority <= 4) {
      const tone = proposal.priority === 1 ? "danger" : proposal.priority === 2 ? "warning" : "neutral";
      badges.push(add({ id: "b_priority", component: "Badge", text: W.issuesPriority[proposal.priority] ?? "", tone }));
    }
    rows.push(add({ id: "head_row", component: "Row", children: badges, align: "center" }));
    rows.push(add({ id: "title", component: "Text", text: `**${proposal.title.replace(/\*/g, "\\*")}**` }));
    const body = excerpt(proposal.description);
    if (body) rows.push(add({ id: "body", component: "Text", text: body }));
    const facts = [];
    if (proposal.repos.length) facts.push({ label: "Repos", value: proposal.repos.map(leafOf).join(", ") });
    if (proposal.labels?.length) facts.push({ label: "Labels", value: proposal.labels.join(", ") });
    if (facts.length) rows.push(add({ id: "facts", component: "KeyValue", items: facts }));
    actions.push(add({ id: "a_create", component: "Action", name: "create", label: teamWords.create(p), variant: "primary" }));
    actions.push(add({ id: "a_edit", component: "Action", name: "edit", label: teamWords.edit }));
    actions.push(add({ id: "a_dismiss", component: "Action", name: "dismiss", label: teamWords.notNow, variant: "quiet" }));
  } else {
    const issue = proposal.issue ?? {};
    const thread = proposal.threadId && UI.threads.find((t) => t.id === proposal.threadId);
    const badges = [
      add({ id: "b_state", component: "Badge", text: issue.key ? `Filed · ${issue.key}` : "Filed", tone: "success" }),
      add({ id: "b_tracker", component: "Badge", text: p, tone: "neutral" }),
    ];
    // One badge for its thread: who builds it (the name as the team has it now, else as it was passed) and
    // how the thread stands. The title is the line below, so the badge does not repeat it.
    if (thread) {
      const builder = proposal.builder ? (builders.find((b) => b.id === proposal.builder.id)?.name ?? proposal.builder.name) : null;
      const done = Boolean(thread.finished) || thread.status?.kind === "merged";
      const state = done ? teamWords.threadDone : thread.status?.waitingOnYou ? teamWords.threadWaiting : null;
      badges.push(add({ id: "b_thread", component: "Badge", text: teamWords.inThread(builder, state), tone: done ? "success" : "info" }));
    }
    rows.push(add({ id: "head_row", component: "Row", children: badges, align: "center" }));
    rows.push(add({ id: "title", component: "Text", text: `**${String(issue.title ?? proposal.title).replace(/\*/g, "\\*")}**` }));
    if (thread) {
      actions.push(add({ id: "a_open_thread", component: "Action", name: "openThread", label: teamWords.openThread, variant: "primary" }));
    } else {
      // A builder takes it on as its own thread; the first is the main way on, an ordinary thread the next.
      const busy = starting.has(proposal.id);
      builders.forEach((b, i) =>
        actions.push(
          add({ id: `a_pass_${i}`, component: "Action", name: "passTo", context: { teammateId: b.id }, label: teamWords.passTo(b.name), disabled: busy, ...(i === 0 ? { variant: "primary" } : {}) }),
        ),
      );
      actions.push(add({ id: "a_start", component: "Action", name: "startThread", label: teamWords.startThread, disabled: busy, ...(builders.length ? {} : { variant: "primary" }) }));
      // No builder yet: one can be made from the Builder preset, and the card then offers it the work.
      if (!builders.length) actions.push(add({ id: "a_add_builder", component: "Action", name: "addBuilder", label: teamWords.addBuilder, icon: "user-plus" }));
    }
    if (issue.url) actions.push(add({ id: "a_open", component: "Action", name: "open", label: teamWords.openIn(p) }));
    actions.push(add({ id: "a_dismiss", component: "Action", name: "dismiss", label: teamWords.dismiss, variant: "quiet" }));
  }
  rows.push(add({ id: "div_actions", component: "Divider", axis: "horizontal" }));
  rows.push(add({ id: "actions", component: "Row", children: actions, align: "center" }));
  if (editing && proposal.state === "open")
    rows.push(
      add({
        id: "form",
        component: "NewItemDialog",
        priorities: W.issuesPriority,
        strings: NEW_ITEM_STRINGS,
        initial: {
          connectionId: proposal.connectionId,
          ...(proposal.teamId ? { teamId: proposal.teamId } : {}),
          title: proposal.title,
          description: proposal.description,
          priority: proposal.priority,
          labelNames: proposal.labels,
        },
      }),
    );
  add({ id: "root", component: "Column", children: rows });
  return out;
}

const editing = new Set();
/** The proposals whose thread is being started, so a second press does not start another. */
const starting = new Set();

/** Shows [proposal]'s card, the builders read afresh, so one added or removed shows the next time it is drawn. */
async function showCard(proposal) {
  const builders = proposal.state === "open" ? [] : await buildersNow();
  return cs.cards.show({ id: cardId(proposal), target: { kind: "teammate", id: proposal.teammateId }, components: cardComponents(proposal, editing.has(proposal.id), builders) }).catch((e) => cs.log(`showing a ticket card: ${e?.message ?? e}`));
}

/** Every card the workspace's proposals call for, as they stand: at boot, and when a thread is renamed or gone. */
async function showCards() {
  if (!UI.dir) return;
  for (const p of await proposalsOf(UI.dir)) if (p.state !== "dismissed") await showCard(p);
}

// ---- what the card does

/** Files [proposal], with what the form changed in [asked] when it was edited. */
async function fileProposal(dir, proposal, asked) {
  const id = String(asked?.connectionId ?? proposal.connectionId);
  const provider = id.split(":")[0];
  const p = providerName(provider);
  const teamId = String(asked?.teamId ?? proposal.teamId ?? "");
  const title = String(asked?.title ?? proposal.title).trim();
  if (!teamId) {
    // No team it could name: the form asks for one.
    editing.add(proposal.id);
    return showCard(proposal);
  }
  if (!title) return void cs.ui.notify("error", W.ticketCouldNotCreate(p));
  if (!(await ticketReady(dir)).some((c) => connectionId(c) === id)) return void cs.ui.notify("error", W.ticketSignInAgain(p));
  let labelIds;
  if (asked && Array.isArray(asked.labelIds)) labelIds = asked.labelIds.filter((l) => typeof l === "string");
  else {
    const names = proposal.labels.map((l) => l.toLowerCase());
    labelIds = names.length ? (await labelsOf(id, teamId).catch(() => [])).filter((l) => names.includes(String(l.name).toLowerCase())).map((l) => l.id) : [];
  }
  const priority = isOpenClosed(provider) ? 0 : Math.max(0, Math.min(4, Math.trunc(Number(asked?.priority ?? proposal.priority) || 0)));
  let issue;
  try {
    issue = await createIssue(id, { teamId, title, description: String(asked?.description ?? proposal.description), priority, labelIds });
  } catch (e) {
    const kind = kindOf(e);
    if (kind === "uncertain") {
      const home = await homeOf(id, teamId).catch(() => null);
      void cs.ui.notify("warning", W.ticketMayHaveBeenCreated(p), home ? { label: W.issuesOpenIn(p) } : undefined).then((pressed) => pressed === "action" && home && cs.open(home));
    } else if (kind === "reconnect") void cs.ui.notify("error", W.ticketSignInAgain(p));
    else void cs.ui.notify("error", W.ticketCouldNotCreate(p));
    return;
  }
  editing.delete(proposal.id);
  if (UI.folders.length === 1) await rememberTeamFor(dir, provider, teamId, UI.folders[0]).catch(() => undefined);
  const filed = { ...proposal, state: "filed", connectionId: id, teamId, issue };
  await changeProposals(dir, (list) => list.map((x) => (x.id === proposal.id ? filed : x)));
  await showCard(filed);
  await reload(false);
}

cs.on("action", async ({ page, name, context }) => {
  const pid = proposalOfPage(page);
  const dir = UI.dir;
  if (!pid || !dir) return;
  const proposal = (await proposalsOf(dir)).find((p) => p.id === pid);
  if (!proposal) return void cs.cards.clear(pid).catch(() => undefined);
  switch (name) {
    case "create":
      return fileProposal(dir, proposal, context && typeof context === "object" && context.connectionId ? context : null);
    case "edit":
      editing.add(pid);
      return showCard(proposal);
    case "close":
      editing.delete(pid);
      return showCard(proposal);
    case "dismiss":
      editing.delete(pid);
      await changeProposals(dir, (list) => list.filter((p) => p.id !== pid));
      await cs.cards.clear(pid).catch(() => undefined);
      return publishForTeammates();
    case "open":
      if (proposal.issue?.url) await cs.open(proposal.issue.url);
      return;
    case "openThread":
      if (proposal.threadId) await cs.threads.open(proposal.threadId);
      return;
    case "startThread":
    case "passTo":
      return startFromCard(dir, proposal, name === "passTo" ? String(context?.teammateId ?? "") : null);
    case "addBuilder":
      // The New teammate form on the Builder preset; once it is saved, the team event redraws this card with Pass to them.
      try {
        if (typeof cs.team.add !== "function") throw new Error("this CommandSlate is too old to add a teammate from a mod");
        await cs.team.add({ role: "builder" });
      } catch (e) {
        void cs.ui.notify("error", teamWords.couldNotAddBuilder(String(e?.message ?? e ?? "").trim()));
      }
      return;
    default:
      return;
  }
});

// A builder added or removed changes what the filed cards offer.
cs.on("team", () => void showCards());

/**
 * Starts [proposal]'s thread on its filed ticket: builder [builderId]'s own,
 * or an ordinary one with none. A start refused or failed says why and leaves
 * the card as it was.
 */
async function startFromCard(dir, proposal, builderId) {
  const pid = proposal.id;
  if (!isIssue(proposal.issue) || starting.has(pid)) return;
  let builder = null;
  if (builderId !== null) {
    builder = (await buildersNow()).find((b) => b.id === builderId) ?? null;
    if (!builder) {
      void cs.ui.notify("error", teamWords.couldNotPass(proposal.issue.key, "that builder", "they are no longer a builder on this team"));
      return showCard(proposal);
    }
  }
  starting.add(pid);
  await showCard(proposal);
  let threadId = null;
  try {
    threadId = await startThreadFor(proposal.issue, proposal.repos, builder);
  } catch (e) {
    const why = String(e?.message ?? e ?? "").trim();
    cs.log(`starting a ticket's thread: ${why}`);
    void cs.ui.notify("error", builder ? teamWords.couldNotPass(proposal.issue.key, builder.name, why) : teamWords.couldNotStart(proposal.issue.key, why));
  } finally {
    starting.delete(pid);
  }
  if (!threadId) return showCard(proposal);
  const started = { ...proposal, threadId, ...(builder ? { builder } : {}) };
  await changeProposals(dir, (list) => list.map((x) => (x.id === pid ? started : x)));
  await showCard(started);
  return publishForTeammates();
}

// ---- what the teammates are told

/** The hand-off: how a teammate files work here, with where it can. Null with nothing connected. */
async function handOffText(dir) {
  const ready = await ticketReady(dir).catch(() => []);
  if (!ready.length) return null;
  const names = [...new Set(ready.map((c) => providerName(c.provider)))];
  const trackers = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const where = [];
  for (const c of ready) {
    const id = connectionId(c);
    if (TEAM.teams[id] === undefined) {
      try {
        TEAM.teams[id] = (await teamsOf(id)).map((t) => t.key ?? t.name);
      } catch {
        TEAM.teams[id] = "failed";
      }
    }
    const teams = TEAM.teams[id];
    const kind = c.provider === "gitlab" ? kindWord.gitlab : kindWord[kindOfProvider(c.provider)];
    const list =
      teams === "failed" || !teams.length
        ? `a ${kind}`
        : teams.length > MAX_HAND_OFF_TEAMS
          ? `a ${kind}: ${teams.slice(0, MAX_HAND_OFF_TEAMS).join(", ")} and ${teams.length - MAX_HAND_OFF_TEAMS} more - ask the developer, or leave it out and they pick one`
          : `one of: ${teams.join(", ")}`;
    where.push(`- ${providerName(c.provider)} · ${c.label} ("tracker": "${id}"): "team" is ${list}`);
  }
  const lines = [
    `HANDING WORK ON - AS A TICKET. The workspace is connected to ${trackers} through the Issues mod, so you hand work on as a ticket the developer approves, never as a thread. Once a piece you scoped is concrete, or they ask you to file it, call the propose_ticket tool (mcp__commandslate-mcp__propose_ticket) once, at the end of your turn.`,
    "Where you can file, and what \"team\" takes there:",
    ...where,
    'priority (optional): 0 none, 1 urgent, 2 high, 3 medium, 4 low; GitHub and GitLab ignore it. labels (optional): existing label names only; others are dropped, none created. repos: every repo that needs changes, by name, main one first. You can read all of the workspace\'s repos: before proposing, search them (READMEs, then the code) for where the work lands, and name the repos where you found code that has to change - a client that only reads a changed API is not one unless it must change too. Include every repo the developer names with @ and look there first. Leave repos out only when searching settles nothing, and the repos the team\'s threads worked in before are picked. description: Markdown - the goal, what you agreed, the files that matter, and how to tell it is done.',
    ...(await repoLines()),
    "The developer sees the proposal as a card with Create and Edit; nothing is filed until they press one. A thread they start from the ticket works in the repos you named. One call files one ticket, never more: one idea is one ticket, however large and however many repos it spans, because a chain of tickets is a chain of merges that must land in order. If the developer's message really holds two unrelated ideas, propose the first and say the second is next. Introduce the ticket in a sentence without repeating the description. Each developer message begins with your tickets and their status.",
  ];
  if (ready.length > 1)
    lines.push(
      "More than one tracker is connected, and which one a ticket goes to is the developer's call, never yours: unless they have already said where this piece of work goes, ask them which tracker - and which team, repository or project - before you call propose_ticket, and pass their answer as \"tracker\".",
    );
  return lines.join("\n");
}

/** The workspace's repos for the hand-off: the added ones by name and remote, and the ones found but not added. */
async function repoLines() {
  const { added, found } = await workspaceRepos();
  const named = (r) => (r.remote ? `${r.name} (${repoSlug(r.remote) ?? r.remote})` : r.name);
  const lines = [];
  if (added.length) lines.push(`Repos in this workspace, for "repos": ${added.map(named).join(", ")}.`);
  else lines.push('This workspace has no repos added yet, so leave "repos" out.');
  if (found.length) lines.push(`Also found here but not added, so no thread can work in them yet (say so if the work needs one): ${found.slice(0, 20).map(named).join(", ")}.`);
  return lines;
}

/** One teammate's tickets, as the note ahead of its next message; null with none. */
function noteFor(proposals) {
  const filed = proposals.filter((p) => p.state === "filed" && p.issue);
  if (!filed.length) return null;
  const issues = UI.reply?.issues;
  const lines = filed.map((p) => {
    const open = issues?.find((i) => i.provider === p.issue.provider && i.id === p.issue.id);
    const status = !issues ? "unknown (Issues not loaded yet)" : open ? (open.stateName ?? "open") : "not in the open list (done, canceled, or reassigned)";
    const thread = p.threadId && UI.threads.find((t) => t.id === p.threadId);
    const where = !thread ? "" : p.builder ? `; passed to ${p.builder.name}, who works it in thread "${thread.title}"` : `; worked in thread "${thread.title}"`;
    return `- ${p.issue.key} "${p.issue.title}": ${status}, ${p.issue.url}${where}`;
  });
  return `[Your tickets - status right now, not shown to the developer]\n${lines.join("\n")}`;
}

/** Publishes the hand-off and each teammate's note, where they changed. */
async function publishForTeammates(refresh) {
  const dir = UI.dir;
  if (!dir) return;
  if (refresh) TEAM.teams = {};
  try {
    const text = await handOffText(dir);
    if (text !== TEAM.handOff) {
      await cs.agents.context(text ? [{ for: ["teammate"], slot: "handOff", text }] : []);
      TEAM.handOff = text;
    }
    const byMate = new Map();
    for (const p of await proposalsOf(dir)) byMate.set(p.teammateId, [...(byMate.get(p.teammateId) ?? []), p]);
    for (const id of new Set([...byMate.keys(), ...Object.keys(TEAM.notes)])) {
      const note = noteFor(byMate.get(id) ?? []);
      if (note === (TEAM.notes[id] ?? null)) continue;
      await cs.agents.note(id, note);
      if (note) TEAM.notes[id] = note;
      else delete TEAM.notes[id];
    }
  } catch (e) {
    cs.log(`telling the teammates: ${e?.message ?? e}`);
  }
}

/** A new workspace: what was published for the last one stays with it. */
function resetTeammates() {
  TEAM.teams = {};
  TEAM.handOff = undefined;
  TEAM.notes = {};
  editing.clear();
}
