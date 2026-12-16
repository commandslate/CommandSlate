// GitLab issues on gitlab.com, with the operator's OAuth token. A project
// stands in for the team, named by its full path (`group/sub/project`); an
// issue is Open or Closed; keys and ids are GitLab's own full reference,
// `group/sub/project#123`. System notes are not comments.
"use strict";

const GitLab = (() => {
  const API = "https://gitlab.com/api/v4";
  const MAX_PAGES = 5;
  const PROJECTS_CAP = 300;
  const OPEN_COLOR = "#108548";
  const CLOSED_COLOR = "#1f75cb";
  const HEADERS = { Accept: "application/json" };

  const project = (path) => `/projects/${encodeURIComponent(path)}`;

  async function get(token, path, query) {
    const answer = await send("GET", withQuery(`${API}${path}`, query || {}), token, HEADERS);
    try {
      return rest(answer);
    } catch (e) {
      if (kindOf(e) === "notFound") fail("unavailable");
      throw e;
    }
  }

  /** Every page of a list, up to [cap] items. */
  async function list(token, path, query, cap) {
    const out = [];
    for (let page = 1; page <= MAX_PAGES && out.length < cap; page++) {
      const answer = await get(token, path, { ...query, per_page: "100", page: String(page) });
      if (!Array.isArray(answer.json)) fail("unavailable");
      out.push(...answer.json);
      if (!answer.hasNext) break;
    }
    return out.slice(0, cap);
  }

  async function me(token) {
    const json = (await get(token, "/user")).json;
    if (!Number.isInteger(json?.id) || typeof json?.username !== "string" || !json.username) fail("unavailable");
    return json;
  }

  /** The user [token] is. */
  async function account(token) {
    const json = await me(token);
    return { id: String(json.id), name: json.username, sites: null };
  }

  function issueFrom(node, connectionId) {
    const key = gitlabKey(node?.references?.full);
    const updatedAt = parseTime(node?.updated_at);
    if (!key || typeof node.title !== "string" || typeof node.web_url !== "string" || !updatedAt) return null;
    const [path, iid] = key;
    const id = `${path}#${iid}`;
    const closed = node.state === "closed";
    const top = path.split("/")[0];
    // Labels are objects with `with_labels_details`, plain names otherwise.
    const labels = (Array.isArray(node.labels) ? node.labels : []).map((l) => (typeof l === "string" ? { name: l } : l)).filter((l) => typeof l?.name === "string");
    const labelColors = {};
    for (const l of labels) if (typeof l.color === "string" && /^#[0-9a-fA-F]{6}$/.test(l.color)) labelColors[l.name] = l.color.toLowerCase();
    const body = str(node.description);
    return {
      provider: "gitlab",
      connectionId,
      id,
      key: id,
      title: node.title,
      url: node.web_url,
      updatedAt,
      description: body && body.trim() ? body : null,
      stateName: closed ? "Closed" : "Open",
      stateType: closed ? "completed" : "unstarted",
      stateColor: closed ? CLOSED_COLOR : OPEN_COLOR,
      teamKey: path,
      teamName: path,
      priority: 0,
      labels: labels.map((l) => l.name),
      labelColors,
      workspace: top,
      workspaceId: top,
      teamId: path,
      stateId: closed ? "closed" : "open",
      blockedBy: blockedByLines(body, path),
    };
  }

  /** Assigned to the user, open, most recently updated first. */
  async function assigned(token, connectionId) {
    const nodes = await list(
      token,
      "/issues",
      { scope: "assigned_to_me", state: "opened", order_by: "updated_at", sort: "desc", with_labels_details: "true" },
      LIST_CAP,
    );
    return nodes
      .map((n) => issueFrom(n, connectionId))
      .filter(Boolean)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  }

  function issuePath(id) {
    const key = gitlabKey(id);
    return key ? `${project(key[0])}/issues/${key[1]}` : null;
  }

  /** [id]'s body, assignees and latest ten human comments. */
  async function detail(token, id, cachedDescription) {
    const path = issuePath(id) ?? fail("unavailable");
    const json = (await get(token, path)).json;
    if (!json || typeof json !== "object" || Array.isArray(json)) fail("unavailable");
    // shortcut: system notes share the ten, so a busy issue may show fewer than ten comments; page further if that bites.
    const notes = (await get(token, `${path}/notes`, { sort: "desc", order_by: "created_at", per_page: "10" })).json;
    if (!Array.isArray(notes)) fail("unavailable");
    const comments = notes
      .filter((n) => n && n.system !== true && typeof n.body === "string")
      .map((n) => ({ author: str(n.author?.username) ?? "", body: n.body, at: parseTime(n.created_at) ?? new Date(0).toISOString() }))
      .sort(byTime);
    const assignees = (Array.isArray(json.assignees) ? json.assignees : []).map((a) => a?.username).filter((u) => typeof u === "string");
    const body = str(json.description);
    return {
      description: body && body.trim() ? body : (cachedDescription ?? null),
      assignee: assignees.length ? assignees.join(", ") : null,
      comments,
      attachments: [],
      olderComments: null,
    };
  }

  const byName = (a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0);

  /** The projects the user is a member of with issues on, as teams (full path throughout). */
  async function teams(token) {
    const nodes = await list(
      token,
      "/projects",
      { membership: "true", archived: "false", with_issues_enabled: "true", order_by: "last_activity_at", simple: "true" },
      PROJECTS_CAP,
    );
    return nodes
      .map((p) => p?.path_with_namespace)
      .filter((p) => typeof p === "string")
      .map((p) => ({ id: p, key: p, name: p }))
      .sort(byName);
  }

  /** The project's labels, its groups' included; a label's id is its name. */
  async function labels(token, teamId) {
    const nodes = await list(token, `${project(teamId)}/labels`, { include_ancestor_groups: "true" }, 500);
    return nodes
      .filter((l) => typeof l?.name === "string")
      .map((l) => ({ id: l.name, name: l.name }))
      .sort(byName);
  }

  /** Opens [asked] in the project its team names, assigned to the user. GitLab Free has no priority. */
  async function create(token, asked, connectionId) {
    if (!gitlabKey(`${asked.teamId}#1`)) fail("failed");
    let user;
    try {
      user = await me(token);
    } catch (e) {
      throw asWriteError(e);
    }
    const body = { title: asked.title, assignee_ids: [user.id] };
    if (asked.description.trim()) body.description = asked.description;
    if (asked.labelIds.length) body.labels = asked.labelIds.join(",");
    const made = await sentAnswer(send("POST", `${API}${project(asked.teamId)}/issues`, token, HEADERS, body));
    return issueFrom(made, connectionId) ?? fail("uncertain");
  }

  /** The user's issues in [teamId] titled exactly [title], made since [since]. */
  async function createdSince(token, teamId, title, since, connectionId) {
    const user = await me(token);
    const json = (await get(token, `${project(teamId)}/issues`, { author_id: String(user.id), created_after: since, search: title, in: "title", per_page: "30" })).json;
    if (!Array.isArray(json)) fail("unavailable");
    return json
      .filter((n) => n?.title === title)
      .map((n) => issueFrom(n, connectionId))
      .filter(Boolean);
  }

  /** A GitLab Free issue is only Open or Closed. */
  const states = () => [
    { id: "open", name: "Open", type: "unstarted", position: 0, color: OPEN_COLOR },
    { id: "closed", name: "Closed", type: "completed", position: 1, color: CLOSED_COLOR },
  ];

  /** Closes or reopens issue [id]. */
  async function moveTo(token, id, stateId) {
    const path = issuePath(id) ?? fail("unavailable");
    const event = { closed: "close", open: "reopen" }[stateId] ?? fail("unavailable");
    rest(await send("PUT", `${API}${path}`, token, HEADERS, { state_event: event }));
  }

  /** Posts [markdown] on issue [id]. */
  async function addComment(token, id, markdown) {
    const path = issuePath(id) ?? fail("failed");
    await sentAnswer(send("POST", `${API}${path}/notes`, token, HEADERS, { body: markdown }));
  }

  /** Issue [key] as the list reads it, or null when there is no such issue here. */
  async function issue(token, key, connectionId) {
    const path = issuePath(key);
    if (!path) return null;
    const answer = await send("GET", `${API}${path}`, token, HEADERS);
    try {
      return issueFrom(rest(answer).json, connectionId);
    } catch (e) {
      if (kindOf(e) === "notFound") return null;
      throw e;
    }
  }

  return { account, assigned, detail, teams, labels, create, createdSince, states, moveTo, addComment, issue };
})();
