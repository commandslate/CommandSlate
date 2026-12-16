// The status rules: what an issue moves to when a thread starts on it, when
// its agent says the work is ready, when its branch is pushed and when its
// work is merged. A rule names a status; one a ticket's team lacks is
// skipped, except that start and merge fall back to the team's own first
// started and first completed status. Rules are kept per connection, on the
// device; which thread works which issue is kept per workspace.
"use strict";

const EVENTS = ["start", "ready", "push", "merge"];

/** The rules a connection starts with: GitHub and GitLab have only Closed; the others move along. */
const defaultRules = (provider) =>
  isOpenClosed(provider)
    ? { start: null, ready: null, push: null, merge: "Closed", agentsMayClose: false }
    : { start: "In Progress", ready: "In Review", push: null, merge: "Done", agentsMayClose: false };

const ruleName = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

function rulesFrom(json) {
  const out = { agentsMayClose: json?.agentsMayClose === true };
  for (const e of EVENTS) out[e] = ruleName(json?.[e]);
  return out;
}

async function rulesFile() {
  const saved = await cs.storage.get("rules");
  return { rules: saved?.rules && typeof saved.rules === "object" ? saved.rules : {}, writeBack: saved?.writeBack !== false };
}

/** [connectionId]'s rules: the saved ones, else none when write-back is off, else the defaults. */
async function rulesFor(connectionId) {
  const file = await rulesFile();
  if (file.rules[connectionId]) return rulesFrom(file.rules[connectionId]);
  if (!file.writeBack) return rulesFrom({});
  return defaultRules(connectionId.split(":")[0]);
}

function saveRules(connectionId, rules) {
  return serial("rules", async () => {
    const file = await rulesFile();
    file.rules = { ...file.rules, [connectionId]: rulesFrom(rules) };
    await cs.storage.set("rules", file);
  });
}

/** Turns off the rule that made [move]. */
async function turnOffRule(move) {
  const rules = await rulesFor(move.connectionId);
  await saveRules(move.connectionId, { ...rules, [move.event]: null });
}

/** Every status name across [connectionId]'s teams (its first thirty), for the rules editor. */
async function statusNames(connectionId) {
  if (connectionId.startsWith("github:")) return unionOfStateNames([GitHub.states()]);
  if (connectionId.startsWith("gitlab:")) return unionOfStateNames([GitLab.states()]);
  const teams = (await teamsOf(connectionId)).slice(0, 30);
  const perTeam = [];
  for (const team of teams) perTeam.push(await statesOf(connectionId, team.id));
  return unionOfStateNames(perTeam);
}

const firstOfType = (states, type) => [...states].sort((a, b) => a.position - b.position).find((s) => s.type === type) ?? null;

/** The status [event]'s rule moves [issue] to, or null for no move. */
async function target(connectionId, issue, event) {
  if (issue.stateType === "completed" || issue.stateType === "canceled") return null;
  if (event === "start" && issue.stateType === "started") return null;
  const rules = await rulesFor(connectionId);
  const name = rules[event];
  if (!name || !issue.teamId) return null;
  const states = await statesOf(connectionId, issue.teamId);
  const found = stateNamed(states, name) ?? (event === "start" ? firstOfType(states, "started") : event === "merge" ? firstOfType(states, "completed") : null);
  if (!found || found.id === issue.stateId) return null;
  if (connectionId.startsWith("jira:")) {
    const reachable = await moveTargetsOf({ ...issue, connectionId });
    if (!reachable.some((s) => s.id === found.id)) return null;
  }
  return found;
}

/** The connection a link's issue is on: its own, else the one its tracker workspace names, else the only one there is. */
function connectionOf(link) {
  const ids = connectionIds();
  if (link.connectionId && ids.includes(link.connectionId)) return link.connectionId;
  const ofProvider = ids.filter((id) => id.startsWith(`${link.provider}:`));
  if (link.workspaceKey && ofProvider.includes(link.workspaceKey)) return link.workspaceKey;
  return ofProvider.length === 1 ? ofProvider[0] : null;
}

/** A link's issue as the tracker has it, else a stand-in that names it. */
async function issueOf(connectionId, link) {
  try {
    const found = await issueByKey(connectionId, link.key);
    if (found && found.id === link.issueId) return { issue: { ...issueJson(found), connectionId }, real: true };
  } catch {
    // The stand-in below.
  }
  return { issue: { provider: link.provider, connectionId, id: link.issueId, key: link.key, title: link.key, url: "", teamId: link.teamId ?? null }, real: false };
}

/** Applies [event]'s rule to [link]'s issue: the move made, or null. */
async function applyRule(link, event) {
  const connectionId = connectionOf(link);
  if (!connectionId) return null;
  // A stand-in has no status to compare against; the rule still names one.
  const { issue, real } = await issueOf(connectionId, link);
  const to = await target(connectionId, issue, event);
  if (!to) return null;
  await moveTo(connectionId, issue.id, to.id);
  if (real) await replaceCached(connectionId, withState(issue, to));
  return {
    threadId: link.threadId,
    event,
    provider: link.provider,
    connectionId,
    issueId: issue.id,
    key: issue.key,
    fromStateId: issue.stateId ?? null,
    fromState: issue.stateName ?? null,
    toStateId: to.id,
    toState: to.name,
  };
}

/** Records the heads a thread's checkouts started from, so a later commit reads as moved. */
async function recordHeads(dir, threadId) {
  let repos = [];
  try {
    repos = await cs.threads.branches(threadId);
  } catch {
    return;
  }
  await updateLink(dir, threadId, (record) => {
    record.startHeads = { ...(record.startHeads ?? {}) };
    for (const r of repos) if (r.head && !(r.dir in record.startHeads)) record.startHeads[r.dir] = r.head;
  });
}

/** A thread was started on [issue]: the link, its heads, and the start rule. The moves made. */
async function threadStarted(dir, threadId, issue) {
  await link(dir, threadId, issue);
  await recordHeads(dir, threadId);
  const record = (await linkRecords(dir)).find((l) => l.threadId === threadId);
  if (!record) return [];
  try {
    const move = await applyRule(record, "start");
    if (!move) return [];
    await updateLink(dir, threadId, (r) => (r.movedFromStateId = move.fromStateId));
    return [move];
  } catch {
    return [];
  }
}

/** Moves [move]'s issue back where it was. */
async function undoMove(dir, move) {
  const record = (await linkRecords(dir)).find((l) => l.threadId === move.threadId);
  const from = move.fromStateId ?? record?.movedFromStateId ?? null;
  if (!from) throw new Error("nothing to move back to");
  await moveTo(move.connectionId, move.issueId, from);
  await mergeCache((issues) => {
    const list = Array.isArray(issues[move.connectionId]) ? issues[move.connectionId] : [];
    const row = list.find((one) => one?.id === move.issueId);
    if (row) Object.assign(row, { stateId: from, stateName: move.fromState ?? row.stateName, updatedAt: new Date().toISOString() });
  });
}

/**
 * The push and merge rules over [dir]'s issue threads. A thread is merged
 * when every checkout has moved past where it started and is in its base,
 * or was seen on origin, is gone from it now and was squashed into its
 * base. It is pushed when every checkout has moved and is pushed. The moves
 * made, and whether any thread's work was merged.
 */
async function checkThreads(dir) {
  const threads = await cs.threads.list().catch(() => null);
  if (!threads) return { moves: [], merged: false };
  const live = new Set(threads.map((t) => t.id));
  let records = await linkRecords(dir);
  if (records.some((l) => !live.has(l.threadId))) {
    await serial(wsKey(dir, "links"), async () => writeLinks(dir, (await linkRecords(dir)).filter((l) => live.has(l.threadId))));
    records = records.filter((l) => live.has(l.threadId));
  }
  const moves = [];
  let merged = false;
  for (const record of records.filter((l) => !l.done)) {
    let repos;
    try {
      repos = await cs.threads.branches(record.threadId);
    } catch {
      continue;
    }
    if (!repos.length) continue;
    const startHeads = { ...(record.startHeads ?? {}) };
    const seen = new Set(Array.isArray(record.onOrigin) ? record.onOrigin : []);
    for (const r of repos) {
      if (r.head && !(r.dir in startHeads)) startHeads[r.dir] = r.head;
      if (r.onOrigin) seen.add(r.dir);
    }
    const moved = repos.every((r) => r.head && r.head !== startHeads[r.dir]);
    const isMerged = moved && repos.every((r) => r.inBase || (seen.has(r.dir) && !r.onOrigin && r.squashedIntoBase));
    const isPushed = moved && repos.every((r) => r.pushed);
    const rules = await rulesFor(connectionOf(record) ?? record.connectionId ?? "");
    const patch = { startHeads, onOrigin: [...seen].sort() };
    try {
      if (!rules.push && !rules.merge) patch.done = true;
      else if (isMerged) {
        patch.done = true;
        patch.merged = true;
        merged = true;
        const move = rules.merge ? await applyRule(record, "merge") : null;
        if (move) moves.push(move);
      } else if (isPushed && rules.push && !record.advancedBy) {
        patch.advancedBy = "push";
        const move = await applyRule(record, "push");
        if (move) moves.push(move);
      }
    } catch {
      // The next check tries again.
      delete patch.done;
      delete patch.advancedBy;
    }
    await updateLink(dir, record.threadId, (r) => Object.assign(r, patch));
  }
  return { moves, merged };
}
