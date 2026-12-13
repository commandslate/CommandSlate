// GitHub issues, with the operator's GitHub App user token. The app sees
// only the repositories it is installed on. A repository stands in for the
// team; an issue is Open or Closed; keys and ids are `owner/repo#123`. Pull
// requests are dropped.
"use strict";

const GitHub = (() => {
  const API = "https://api.github.com";
  /** Pages read for a list at most: pull requests come back from the same endpoint and are dropped. */
  const MAX_PAGES = 5;
  const REPOS_CAP = 300;
  const OPEN_COLOR = "#1a7f37";
  const CLOSED_COLOR = "#8250df";
  const HEADERS = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "CommandSlate" };

  async function get(token, path, query) {
    const answer = await send("GET", withQuery(`${API}${path}`, query || {}), token, HEADERS);
    // A 404 here is a repo the app is not installed on, or no such issue.
    try {
      return rest(answer);
    } catch (e) {
      if (kindOf(e) === "notFound") fail("unavailable");
      throw e;
    }
  }

  /** The user [token] is. */
  async function account(token) {
    const me = (await get(token, "/user")).json;
    if (!Number.isInteger(me?.id) || typeof me?.login !== "string" || !me.login) fail("unavailable");
    return { id: String(me.id), name: me.login, sites: null };
  }

  /** Whether the user has installed the app anywhere. With none, the list is empty for that reason alone. */
  async function hasInstallations(token) {
    const json = (await get(token, "/user/installations", { per_page: "1" })).json;
    if (!Number.isInteger(json?.total_count)) fail("unavailable");
    return json.total_count > 0;
  }

  /** `owner/repo` of an issue answer: its `repository`, or else read off its `repository_url`. */
  function repoOf(node) {
    if (typeof node?.repository?.full_name === "string") return node.repository.full_name;
    if (typeof node?.repository_url !== "string") return null;
    const parts = node.repository_url.split("/");
    const at = parts.indexOf("repos");
    if (at < 0 || parts[at + 1] === undefined || parts[at + 2] === undefined) return null;
    return `${parts[at + 1]}/${parts[at + 2]}`;
  }

  function issueFrom(node, connectionId) {
    const repo = repoOf(node);
    const updatedAt = parseTime(node?.updated_at);
    if (!repo || !Number.isInteger(node.number) || typeof node.title !== "string" || typeof node.html_url !== "string" || !updatedAt) return null;
    const key = `${repo}#${node.number}`;
    const closed = node.state === "closed";
    const owner = repo.split("/")[0];
    const labels = (Array.isArray(node.labels) ? node.labels : []).filter((l) => typeof l?.name === "string");
    const labelColors = {};
    for (const l of labels) if (typeof l.color === "string" && /^[0-9a-fA-F]{6}$/.test(l.color)) labelColors[l.name] = `#${l.color.toLowerCase()}`;
    const body = str(node.body);
    return {
      provider: "github",
      connectionId,
      id: key,
      key,
      title: node.title,
      url: node.html_url,
      updatedAt,
      description: body && body.trim() ? body : null,
      stateName: closed ? "Closed" : "Open",
      stateType: closed ? "completed" : "unstarted",
      stateColor: closed ? CLOSED_COLOR : OPEN_COLOR,
      teamKey: repo,
      teamName: repo,
      priority: 0,
      labels: labels.map((l) => l.name),
      labelColors,
      workspace: owner,
      workspaceId: owner,
      teamId: repo,
      stateId: closed ? "closed" : "open",
      blockedBy: blockedByLines(body, repo),
    };
  }

  /** Assigned to the user, open, most recently updated first. */
  async function assigned(token, connectionId) {
    const out = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const answer = await get(token, "/issues", { filter: "assigned", state: "open", sort: "updated", direction: "desc", per_page: "100", page: String(page) });
      if (!Array.isArray(answer.json)) fail("unavailable");
      for (const node of answer.json) {
        if (!node || typeof node !== "object" || "pull_request" in node) continue;
        if (out.length < LIST_CAP) {
          const issue = issueFrom(node, connectionId);
          if (issue) out.push(issue);
        }
      }
      if (!answer.hasNext || out.length >= LIST_CAP) break;
    }
    return out.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  }

  /**
   * [id]'s body, assignees and latest ten comments. GitHub lists comments
   * oldest first, so the last page of ten holds them, and the one before
   * it fills a short last page.
   */
  async function detail(token, id, cachedDescription) {
    const key = githubKey(id) ?? fail("unavailable");
    const path = `/repos/${key[0]}/${key[1]}/issues/${key[2]}`;
    const json = (await get(token, path)).json;
    if (!json || typeof json !== "object" || Array.isArray(json)) fail("unavailable");
    const count = Number.isInteger(json.comments) && json.comments > 0 ? json.comments : 0;
    let comments = [];
    if (count > 0) {
      const last = Math.ceil(count / COMMENT_PAGE);
      const first = last > 1 && count % COMMENT_PAGE !== 0 ? last - 1 : last;
      for (let page = first; page <= last; page++) {
        const list = (await get(token, `${path}/comments`, { per_page: "10", page: String(page) })).json;
        if (!Array.isArray(list)) fail("unavailable");
        for (const c of list) {
          if (typeof c?.body !== "string") continue;
          comments.push({ author: str(c.user?.login) ?? "", body: c.body, at: parseTime(c.created_at) ?? new Date(0).toISOString() });
        }
      }
      comments.sort(byTime);
    }
    const assignees = (Array.isArray(json.assignees) ? json.assignees : []).map((a) => a?.login).filter((l) => typeof l === "string");
    const body = str(json.body);
    return {
      description: body && body.trim() ? body : (cachedDescription ?? null),
      assignee: assignees.length ? assignees.join(", ") : null,
      comments: comments.slice(Math.max(0, comments.length - COMMENT_PAGE)),
      attachments: [],
      olderComments: null,
    };
  }

  /** `/repos/owner/repo` for a team id, or null for one that is not `owner/repo`. */
  function repoPath(teamId) {
    const at = String(teamId).indexOf("/");
    if (at < 0) return null;
    const [owner, repo] = [teamId.slice(0, at), teamId.slice(at + 1)];
    const plain = (s) => /^[A-Za-z0-9._-]+$/.test(s);
    return plain(owner) && plain(repo) ? `/repos/${owner}/${repo}` : null;
  }

  const byName = (a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0);

  /** The repositories the app is installed on that the user reaches, as teams (`owner/repo` throughout), archived ones left out. */
  async function teams(token) {
    const installs = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const answer = await get(token, "/user/installations", { per_page: "100", page: String(page) });
      if (!Array.isArray(answer.json?.installations)) fail("unavailable");
      for (const i of answer.json.installations) if (Number.isInteger(i?.id)) installs.push(i.id);
      if (!answer.hasNext) break;
    }
    const seen = new Set();
    const out = [];
    for (const id of installs) {
      for (let page = 1; page <= MAX_PAGES; page++) {
        if (out.length >= REPOS_CAP) break;
        const answer = await get(token, `/user/installations/${id}/repositories`, { per_page: "100", page: String(page) });
        if (!Array.isArray(answer.json?.repositories)) fail("unavailable");
        for (const r of answer.json.repositories) {
          if (r?.archived === true || typeof r?.full_name !== "string") continue;
          if (seen.has(r.full_name.toLowerCase())) continue;
          seen.add(r.full_name.toLowerCase());
          out.push({ id: r.full_name, key: r.full_name, name: r.full_name });
        }
        if (!answer.hasNext) break;
      }
    }
    return out.sort(byName);
  }

  /** The repository's labels; a label's id is its name. */
  async function labels(token, teamId) {
    const repo = repoPath(teamId) ?? fail("unavailable");
    const out = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const answer = await get(token, `${repo}/labels`, { per_page: "100", page: String(page) });
      if (!Array.isArray(answer.json)) fail("unavailable");
      for (const l of answer.json) if (typeof l?.name === "string") out.push({ id: l.name, name: l.name });
      if (!answer.hasNext) break;
    }
    return out.sort(byName);
  }

  async function login(token) {
    const me = (await get(token, "/user")).json;
    if (typeof me?.login !== "string" || !me.login) fail("unavailable");
    return me.login;
  }

  /** Opens [asked] in the repository its team names, assigned to the user. GitHub has no priority. */
  async function create(token, asked, connectionId) {
    const repo = repoPath(asked.teamId) ?? fail("failed");
    let me;
    try {
      me = await login(token);
    } catch (e) {
      throw asWriteError(e);
    }
    const body = { title: asked.title, assignees: [me] };
    if (asked.description.trim()) body.body = asked.description;
    if (asked.labelIds.length) body.labels = asked.labelIds;
    const made = await sentAnswer(send("POST", `${API}${repo}/issues`, token, HEADERS, body));
    return issueFrom(made, connectionId) ?? fail("uncertain");
  }

  /** The user's issues in [teamId] titled exactly [title], made since [since]. GitHub's `since` is the last update, so creation is checked again. */
  async function createdSince(token, teamId, title, since, connectionId) {
    const repo = repoPath(teamId) ?? fail("unavailable");
    const me = await login(token);
    const json = (await get(token, `${repo}/issues`, { creator: me, state: "all", since, sort: "created", direction: "desc", per_page: "30" })).json;
    if (!Array.isArray(json)) fail("unavailable");
    const floor = Date.parse(parseTime(since) ?? "");
    return json
      .filter((n) => n && !("pull_request" in n) && n.title === title)
      .filter((n) => {
        const at = parseTime(n.created_at);
        return at !== null && !(Date.parse(at) < floor);
      })
      .map((n) => issueFrom(n, connectionId))
      .filter(Boolean);
  }

  function issuePath(id) {
    const key = githubKey(id);
    return key ? `/repos/${key[0]}/${key[1]}/issues/${key[2]}` : null;
  }

  /** A GitHub issue is only Open or Closed. */
  const states = () => [
    { id: "open", name: "Open", type: "unstarted", position: 0, color: OPEN_COLOR },
    { id: "closed", name: "Closed", type: "completed", position: 1, color: CLOSED_COLOR },
  ];

  /** Closes (as completed) or reopens issue [id]. */
  async function moveTo(token, id, stateId) {
    const path = issuePath(id) ?? fail("unavailable");
    const body = { state: stateId };
    if (stateId === "closed") body.state_reason = "completed";
    else if (stateId !== "open") fail("unavailable");
    rest(await send("PATCH", `${API}${path}`, token, HEADERS, body));
  }

  /** Posts [markdown] on issue [id]. */
  async function addComment(token, id, markdown) {
    const path = issuePath(id) ?? fail("failed");
    await sentAnswer(send("POST", `${API}${path}/comments`, token, HEADERS, { body: markdown }));
  }

  /** Issue [key] as the list reads it, or null when there is no such issue here (a pull request counts as none). */
  async function issue(token, key, connectionId) {
    const path = issuePath(key);
    if (!path) return null;
    const answer = await send("GET", `${API}${path}`, token, HEADERS);
    try {
      const read = rest(answer);
      return read.json && !("pull_request" in read.json) ? issueFrom(read.json, connectionId) : null;
    } catch (e) {
      if (kindOf(e) === "notFound") return null;
      throw e;
    }
  }

  return { account, hasInstallations, assigned, detail, teams, labels, create, createdSince, states, moveTo, addComment, issue };
})();
