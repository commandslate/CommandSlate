// Jira Cloud with the operator's own Atlassian token. Each site of a
// sign-in is its own connection (`jira:<account id>/<cloud id>`) sharing the
// sign-in's tokens; calls go to `<api>/ex/jira/<cloud id>/`. Ids handed out
// carry their site: `<cloud id>/<id>`.
"use strict";

const Jira = (() => {
  const API = "https://api.atlassian.com";
  const ASSIGNED_JQL = "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC";
  const LIST_FIELDS = "summary,status,priority,labels,project,updated,description,issuelinks";
  const PROJECTS_CAP = 300;
  const LABELS_CAP = 1000;
  const JSON_ACCEPT = { Accept: "application/json" };

  /** The sites seen so far by cloud id: an issue's URL is built on its site's. */
  const SITES = new Map();

  async function get(token, path, query) {
    const answer = await send("GET", withQuery(`${API}${path}`, query || {}), token, JSON_ACCEPT);
    try {
      return rest(answer).json;
    } catch (e) {
      if (kindOf(e) === "notFound") fail("unavailable");
      throw e;
    }
  }

  /** An id that goes into a request path as it is: nothing in it can leave its segment. */
  const plain = (id) => typeof id === "string" && /^[A-Za-z0-9_-]+$/.test(id);

  /** The cloud id a connection id ends in. */
  function cloudOfConnection(connectionId) {
    const at = String(connectionId).lastIndexOf("/");
    const cloud = at < 0 ? null : connectionId.slice(at + 1);
    return plain(cloud) ? cloud : null;
  }

  /** `<cloud id>/<id>` as its two halves. */
  function splitId(scoped) {
    const at = String(scoped).indexOf("/");
    if (at < 0) return null;
    const [cloud, id] = [scoped.slice(0, at), scoped.slice(at + 1)];
    return plain(cloud) && plain(id) ? [cloud, id] : null;
  }

  const stateType = (category) => (category === "indeterminate" ? "started" : category === "done" ? "completed" : "unstarted");
  const color = (category) => (category === "indeterminate" ? "#1d7afc" : category === "done" ? "#22a06b" : "#8590a2");

  function priority(name) {
    switch (String(name ?? "").trim().toLowerCase()) {
      case "highest":
      case "blocker":
      case "critical":
        return 1;
      case "high":
      case "major":
        return 2;
      case "medium":
        return 3;
      case "low":
      case "lowest":
      case "minor":
      case "trivial":
        return 4;
      default:
        return 0;
    }
  }

  const byName = (a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0);

  /** The Jira sites [token] opens, by name. The same token can open Confluence too; only Jira sites count. */
  async function readSites(token) {
    const json = await get(token, "/oauth/token/accessible-resources");
    if (!Array.isArray(json)) fail("unavailable");
    const sites = json
      .filter((r) => Array.isArray(r?.scopes) && r.scopes.some((s) => typeof s === "string" && s.includes("jira")))
      .filter((r) => [r.id, r.name, r.url].every((v) => typeof v === "string"))
      .map((r) => ({ id: r.id, name: r.name, url: r.url }))
      .sort(byName);
    for (const site of sites) SITES.set(site.id, site);
    return sites;
  }

  async function site(token, cloud) {
    if (SITES.has(cloud)) return SITES.get(cloud);
    return (await readSites(token)).find((s) => s.id === cloud) ?? fail("unavailable");
  }

  /** The Atlassian account [token] is, with its Jira sites. */
  async function account(token) {
    const me = await get(token, "/me");
    if (typeof me?.account_id !== "string") fail("unavailable");
    const sites = await readSites(token);
    const name = [me.name, me.email].find((n) => typeof n === "string" && n) ?? me.account_id;
    return { id: me.account_id, name, sites };
  }

  function issueFrom(node, s, connectionId) {
    const fields = node?.fields ?? {};
    const status = fields.status ?? {};
    const category = str(status.statusCategory?.key);
    const project = fields.project ?? {};
    const updatedAt = parseTime(fields.updated);
    if (typeof node?.key !== "string" || typeof node.id !== "string" || typeof fields.summary !== "string" || !updatedAt) return null;
    const description = Adf.toMarkdown(fields.description ?? null);
    const blockedBy = (Array.isArray(fields.issuelinks) ? fields.issuelinks : [])
      // An inward link of a blocking type reads "is blocked by" it.
      .filter((l) => typeof l?.type?.name === "string" && l.type.name.toLowerCase() === "blocks")
      .map((l) => l?.inwardIssue?.key)
      .filter((k) => typeof k === "string");
    blockedBy.push(...blockedByLines(description, null));
    return {
      provider: "jira",
      connectionId,
      id: `${s.id}/${node.id}`,
      key: node.key,
      title: fields.summary,
      url: `${s.url.replace(/\/+$/, "")}/browse/${node.key}`,
      updatedAt,
      description,
      stateName: str(status.name),
      stateType: stateType(category),
      stateColor: color(category),
      teamKey: str(project.key),
      teamName: str(project.name),
      priority: priority(fields.priority?.name),
      labels: (Array.isArray(fields.labels) ? fields.labels : []).filter((l) => typeof l === "string"),
      labelColors: {},
      workspace: s.name,
      workspaceId: s.id,
      teamId: typeof project.id === "string" ? `${s.id}/${project.id}` : null,
      stateId: str(status.id),
      blockedBy,
    };
  }

  /** The operator's open issues on [connectionId]'s site. */
  async function assigned(token, connectionId) {
    const cloud = cloudOfConnection(connectionId) ?? fail("unavailable");
    const s = await site(token, cloud);
    const json = await get(token, `/ex/jira/${cloud}/rest/api/3/search/jql`, { jql: ASSIGNED_JQL, fields: LIST_FIELDS, maxResults: "100" });
    if (!Array.isArray(json?.issues)) fail("unavailable");
    return json.issues.map((n) => issueFrom(n, s, connectionId)).filter(Boolean);
  }

  /** A comment block as its latest page, oldest first; the cursor is the first shown index, for `startAt`. */
  function commentPage(block) {
    const all = (Array.isArray(block?.comments) ? block.comments : [])
      .filter((c) => c && typeof c === "object")
      .map((c) => ({ author: str(c.author?.displayName) ?? "", body: Adf.toMarkdown(c.body ?? null) ?? "", at: parseTime(c.created) ?? new Date(0).toISOString() }))
      .sort(byTime);
    const dropped = Math.max(0, all.length - COMMENT_PAGE);
    const first = (Number.isInteger(block?.startAt) && block.startAt > 0 ? block.startAt : 0) + dropped;
    return { comments: all.slice(dropped), older: first > 0 ? String(first) : null };
  }

  /** The page of comments ending before index [end]. Jira may hand back fewer than asked: its `startAt` says where they begin. */
  async function commentsBefore(token, cloud, id, end) {
    const start = Math.max(0, end - COMMENT_PAGE);
    const json = await get(token, `/ex/jira/${cloud}/rest/api/3/issue/${id}/comment`, { startAt: String(start), maxResults: String(end - start), orderBy: "created" });
    if (!Array.isArray(json?.comments)) fail("unavailable");
    return commentPage(json);
  }

  /** [scopedId]'s description, assignee, latest comments and attachments. */
  async function detail(token, scopedId, cachedDescription) {
    const [cloud, id] = splitId(scopedId) ?? fail("unavailable");
    const json = await get(token, `/ex/jira/${cloud}/rest/api/3/issue/${id}`, { fields: "description,assignee,comment,attachment" });
    const fields = json?.fields;
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) fail("unavailable");
    const block = fields.comment ?? {};
    let page = commentPage(block);
    // The issue's comment field may stop short of the newest.
    if (Number.isInteger(block.total) && Array.isArray(block.comments)) {
      const start = Number.isInteger(block.startAt) ? block.startAt : 0;
      if (start + block.comments.length < block.total) page = await commentsBefore(token, cloud, id, block.total);
    }
    const assignee = str(fields.assignee?.displayName);
    return {
      description: Adf.toMarkdown(fields.description ?? null) ?? cachedDescription ?? null,
      assignee: assignee || null,
      comments: page.comments,
      olderComments: page.older,
      attachments: (Array.isArray(fields.attachment) ? fields.attachment : []).filter((a) => typeof a?.content === "string").map((a) => ({ title: str(a.filename) ?? "", url: a.content })),
    };
  }

  /** The projects on [connectionId]'s site the user may create in, as teams with `<cloud id>/<project id>` ids. */
  async function teams(token, connectionId) {
    const cloud = cloudOfConnection(connectionId) ?? fail("unavailable");
    const out = [];
    let start = 0;
    while (out.length < PROJECTS_CAP) {
      const json = await get(token, `/ex/jira/${cloud}/rest/api/3/project/search`, { action: "create", maxResults: "100", startAt: String(start) });
      if (!Array.isArray(json?.values)) fail("unavailable");
      for (const v of json.values) if ([v?.id, v?.key, v?.name].every((x) => typeof x === "string")) out.push({ id: `${cloud}/${v.id}`, key: v.key, name: v.name });
      if (json.values.length === 0 || json.isLast !== false) break;
      start += json.values.length;
    }
    return out.sort(byName);
  }

  /** The labels used on the team's site; Jira labels are free text, so a label's id is its name. */
  async function labels(token, teamId) {
    const [cloud] = splitId(teamId) ?? fail("unavailable");
    const out = [];
    let start = 0;
    while (out.length < LABELS_CAP) {
      const json = await get(token, `/ex/jira/${cloud}/rest/api/3/label`, { maxResults: "1000", startAt: String(start) });
      if (!Array.isArray(json?.values)) fail("unavailable");
      for (const v of json.values) if (typeof v === "string" && v) out.push({ id: v, name: v });
      if (json.values.length === 0 || json.isLast !== false) break;
      start += json.values.length;
    }
    return out.sort(byName);
  }

  /** The issue type a new ticket takes: Task, else the first that is not a sub-task. */
  async function issueType(token, cloud, project) {
    const json = await get(token, `/ex/jira/${cloud}/rest/api/3/issue/createmeta/${project}/issuetypes`);
    const list = Array.isArray(json?.issueTypes) ? json.issueTypes : Array.isArray(json?.values) ? json.values : fail("unavailable");
    const types = list.filter((t) => typeof t?.id === "string" && t.subtask !== true);
    const task = types.find((t) => typeof t.name === "string" && t.name.toLowerCase() === "task");
    return (task ?? types[0])?.id ?? fail("unavailable");
  }

  /** The site's priority that reads as [wanted], or null. */
  async function priorityId(token, cloud, wanted) {
    try {
      const json = await get(token, `/ex/jira/${cloud}/rest/api/3/priority`);
      return (Array.isArray(json) ? json : []).find((p) => typeof p?.id === "string" && priority(p.name) === wanted)?.id ?? null;
    } catch (e) {
      if (kindOf(e) === "unauthorized") throw e;
      return null;
    }
  }

  const write = (token, method, path, body) => send(method, `${API}${path}`, token, JSON_ACCEPT, body);

  /** A Jira create body; Jira takes the description as ADF. */
  function createBody(asked, project, kind, priorityIdText) {
    const fields = { project: { id: project }, issuetype: { id: kind }, summary: asked.title };
    if (priorityIdText) fields.priority = { id: priorityIdText };
    if (asked.description.trim()) fields.description = Adf.fromMarkdown(asked.description);
    if (asked.labelIds.length) fields.labels = asked.labelIds;
    return { fields };
  }

  /**
   * Files [asked] (a Task where it can) with its labels and the matching
   * priority, then assigns it to the user. A refused priority is tried
   * again without one; a failed assign leaves it unassigned.
   */
  async function create(token, asked, connectionId) {
    const [cloud, project] = splitId(asked.teamId) ?? fail("failed");
    let s, account, kind, wanted;
    try {
      s = await site(token, cloud);
      const me = await get(token, `/ex/jira/${cloud}/rest/api/3/myself`);
      account = typeof me?.accountId === "string" ? me.accountId : fail("failed");
      kind = await issueType(token, cloud, project);
      wanted = asked.priority > 0 ? await priorityId(token, cloud, asked.priority) : null;
    } catch (e) {
      throw asWriteError(e);
    }
    const path = `/ex/jira/${cloud}/rest/api/3/issue`;
    let made;
    try {
      made = await sentAnswer(write(token, "POST", path, createBody(asked, project, kind, wanted)));
    } catch (e) {
      if (!(kindOf(e) === "failed" && wanted)) throw e;
      made = await sentAnswer(write(token, "POST", path, createBody(asked, project, kind, null)));
    }
    const id = typeof made?.id === "string" ? made.id : fail("uncertain");
    // Made but not assignable to the user here: still the ticket.
    await write(token, "PUT", `${path}/${id}/assignee`, { accountId: account }).catch(() => undefined);
    // Should the read-back fail it was still made: the caller finds it by title.
    let read;
    try {
      read = await get(token, `${path}/${id}`, { fields: LIST_FIELDS });
    } catch {
      fail("uncertain");
    }
    return issueFrom(read, s, connectionId) ?? fail("uncertain");
  }

  /** The user's issues in the team's project titled exactly [title], made in the last [minutes]: JQL matches by words, so the title is checked here. */
  async function createdSince(token, teamId, title, minutes, connectionId) {
    const [cloud, project] = splitId(teamId) ?? fail("unavailable");
    const s = await site(token, cloud);
    // Relative minutes: JQL's absolute dates are in the user's zone.
    const jql = `project = ${project} AND reporter = currentUser() AND created >= -${minutes}m ORDER BY created DESC`;
    const json = await get(token, `/ex/jira/${cloud}/rest/api/3/search/jql`, { jql, fields: LIST_FIELDS, maxResults: "20" });
    if (!Array.isArray(json?.issues)) fail("unavailable");
    return json.issues.map((n) => issueFrom(n, s, connectionId)).filter((i) => i && i.title === title);
  }

  /** The page of comments before [cursor], a first shown index. */
  async function olderComments(token, scopedId, cursor) {
    const [cloud, id] = splitId(scopedId) ?? fail("unavailable");
    const end = /^\d+$/.test(String(cursor)) ? Number(cursor) : 0;
    if (!(end > 0)) fail("unavailable");
    return commentsBefore(token, cloud, id, end);
  }

  /** A Jira status, at [position]. */
  function statusState(status, position) {
    if (typeof status?.id !== "string" || typeof status.name !== "string") return null;
    const category = str(status.statusCategory?.key);
    return { id: status.id, name: status.name, type: stateType(category), position, color: color(category) };
  }

  /** Every status of project [teamId] (`<cloud id>/<project id>`), once each. */
  async function states(token, teamId) {
    const [cloud, project] = splitId(teamId) ?? fail("unavailable");
    const json = await get(token, `/ex/jira/${cloud}/rest/api/3/project/${project}/statuses`);
    if (!Array.isArray(json)) fail("unavailable");
    const out = [];
    for (const kind of json) {
      for (const status of Array.isArray(kind?.statuses) ? kind.statuses : []) {
        if (out.some((s) => status?.id === s.id)) continue;
        const state = statusState(status, out.length);
        if (state) out.push(state);
      }
    }
    return out;
  }

  /** Issue [scopedId]'s transitions as [transition id, the status it lands on]. */
  async function transitions(token, scopedId) {
    const [cloud, id] = splitId(scopedId) ?? fail("unavailable");
    const json = await get(token, `/ex/jira/${cloud}/rest/api/3/issue/${id}/transitions`);
    if (!Array.isArray(json?.transitions)) fail("unavailable");
    return json.transitions.filter((t) => t?.to && typeof t.to === "object" && typeof t.id === "string").map((t) => [t.id, t.to]);
  }

  /** Where issue [scopedId] can move now: the statuses its transitions land on. */
  async function moveTargets(token, scopedId) {
    const out = [];
    for (const [, to] of await transitions(token, scopedId)) {
      if (out.some((s) => to.id === s.id)) continue;
      const state = statusState(to, out.length);
      if (state) out.push(state);
    }
    return out;
  }

  /** Moves issue [scopedId] by the transition landing on [stateId], else one into the same status category. */
  async function moveTo(token, scopedId, stateId) {
    const [cloud, id] = splitId(scopedId) ?? fail("unavailable");
    const offered = await transitions(token, scopedId);
    const category = (to) => str(to?.statusCategory?.key);
    let pick = offered.find(([, to]) => to.id === stateId)?.[0] ?? null;
    if (pick === null && plain(stateId)) {
      const status = await get(token, `/ex/jira/${cloud}/rest/api/3/status/${stateId}`);
      const wanted = category(status);
      if (wanted !== null) pick = offered.find(([, to]) => category(to) === wanted)?.[0] ?? null;
    }
    if (pick === null) fail("unavailable");
    rest(await write(token, "POST", `/ex/jira/${cloud}/rest/api/3/issue/${id}/transitions`, { transition: { id: pick } }));
  }

  /** Posts [markdown] on issue [scopedId], as ADF. */
  async function addComment(token, scopedId, markdown) {
    const [cloud, id] = splitId(scopedId) ?? fail("failed");
    await sentAnswer(write(token, "POST", `/ex/jira/${cloud}/rest/api/3/issue/${id}/comment`, { body: Adf.fromMarkdown(markdown) }));
  }

  /** Issue [key] on [connectionId]'s site as the list reads it, or null when there is no such issue. */
  async function issue(token, key, connectionId) {
    const cloud = cloudOfConnection(connectionId) ?? fail("unavailable");
    if (!plain(key)) return null;
    const s = await site(token, cloud);
    const answer = await send("GET", withQuery(`${API}/ex/jira/${cloud}/rest/api/3/issue/${key}`, { fields: LIST_FIELDS }), token, JSON_ACCEPT);
    try {
      return issueFrom(rest(answer).json, s, connectionId);
    } catch (e) {
      if (kindOf(e) === "notFound") return null;
      throw e;
    }
  }

  return { readSites, account, assigned, detail, teams, labels, create, createdSince, olderComments, states, moveTargets, moveTo, addComment, issue, cloudOfConnection };
})();
