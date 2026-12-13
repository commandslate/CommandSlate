// Linear, over its GraphQL API: the operator's open assigned issues, the
// organisation a token opens, one issue's detail, its team's states, moves,
// comments, teams, labels and creates.
"use strict";

const Linear = (() => {
  const ENDPOINT = "https://api.linear.app/graphql";

  const ISSUE_FIELDS = `
id identifier title url updatedAt priority description
state { id name type color }
team { id key name }
labels { nodes { name color } }
inverseRelations(first: 20) { nodes { type issue { identifier } } }`;

  const COMMENT_FIELDS = "nodes { body createdAt user { name } } pageInfo { hasPreviousPage startCursor }";

  const ASSIGNED = `query AssignedOpen {
  organization { id name }
  viewer {
    assignedIssues(
      first: 100
      orderBy: updatedAt
      filter: { state: { type: { nin: ["completed", "canceled"] } } }
    ) {
      nodes { ${ISSUE_FIELDS} }
    }
  }
}`;

  const DETAIL = `query IssueDetail($id: String!) {
  issue(id: $id) {
    description
    assignee { name displayName }
    comments(last: ${COMMENT_PAGE}) { ${COMMENT_FIELDS} }
    attachments(first: 20) { nodes { title url } }
  }
}`;

  const OLDER = `query OlderComments($id: String!, $before: String!) {
  issue(id: $id) {
    comments(last: ${COMMENT_PAGE}, before: $before) { ${COMMENT_FIELDS} }
  }
}`;

  /** One GraphQL call. Linear answers an expired token with a 400 and AUTHENTICATION_ERROR, so that is read before the status. */
  async function graphql(token, query, variables) {
    const body = { query };
    if (variables) body.variables = variables;
    const answer = await send("POST", ENDPOINT, token, {}, body);
    if (answer.status === 401) fail("unauthorized");
    if (answer.json === null) fail("unavailable");
    if (Array.isArray(answer.json.errors) && answer.json.errors.some((e) => e?.extensions?.code === "AUTHENTICATION_ERROR")) fail("unauthorized");
    if (answer.status !== 200) fail("unavailable");
    return answer.json;
  }

  function issueFrom(node, connectionId, org) {
    if (!node || typeof node !== "object") return null;
    const updatedAt = parseTime(node.updatedAt);
    if (![node.id, node.identifier, node.title, node.url].every((v) => typeof v === "string") || !updatedAt) return null;
    const labels = Array.isArray(node.labels?.nodes) ? node.labels.nodes : [];
    const labelColors = {};
    for (const l of labels) if (typeof l?.name === "string" && typeof l?.color === "string") labelColors[l.name] = l.color;
    return {
      provider: "linear",
      connectionId,
      id: node.id,
      key: node.identifier,
      title: node.title,
      url: node.url,
      updatedAt,
      description: str(node.description),
      stateName: str(node.state?.name),
      stateType: str(node.state?.type),
      stateColor: str(node.state?.color),
      teamKey: str(node.team?.key),
      teamName: str(node.team?.name),
      priority: typeof node.priority === "number" ? Math.trunc(node.priority) : 0,
      labels: labels.map((l) => l?.name).filter((n) => typeof n === "string"),
      labelColors,
      workspace: str(org?.name),
      workspaceId: str(org?.id),
      teamId: str(node.team?.id),
      stateId: str(node.state?.id),
      blockedBy: (node.inverseRelations?.nodes ?? []).filter((r) => r?.type === "blocks").map((r) => r?.issue?.identifier).filter((k) => typeof k === "string"),
    };
  }

  /** The operator's open issues, most recently updated first. */
  async function assigned(token, connectionId) {
    const json = await graphql(token, ASSIGNED);
    const nodes = json.data?.viewer?.assignedIssues?.nodes;
    if (!Array.isArray(nodes)) fail("unavailable");
    return nodes.map((n) => issueFrom(n, connectionId, json.data.organization)).filter(Boolean);
  }

  /** The organisation [token] opens. */
  async function account(token) {
    const json = await graphql(token, "query Org { organization { id name } }");
    const org = json.data?.organization;
    if (typeof org?.id !== "string" || typeof org?.name !== "string") fail("unavailable");
    return { id: org.id, name: org.name, sites: null };
  }

  function commentPage(connection) {
    const comments = (Array.isArray(connection?.nodes) ? connection.nodes : [])
      .filter((c) => typeof c?.body === "string")
      .map((c) => ({ author: str(c.user?.name) ?? "", body: c.body, at: parseTime(c.createdAt) ?? new Date(0).toISOString() }))
      .sort(byTime);
    const info = connection?.pageInfo;
    return { comments, older: info?.hasPreviousPage === true ? str(info.startCursor) : null };
  }

  /** [id]'s description, assignee, latest comments and attachments. */
  async function detail(token, id, cachedDescription) {
    const json = await graphql(token, DETAIL, { id });
    const node = json.data?.issue;
    if (!node || typeof node !== "object") fail("unavailable");
    const page = commentPage(node.comments);
    const assignee = str(node.assignee?.displayName) ?? str(node.assignee?.name);
    return {
      description: str(node.description) ?? cachedDescription ?? null,
      assignee: assignee || null,
      comments: page.comments,
      olderComments: page.older,
      attachments: (node.attachments?.nodes ?? []).filter((a) => typeof a?.url === "string").map((a) => ({ title: str(a.title) ?? "", url: a.url })),
    };
  }

  /** The page of comments before [cursor]. */
  async function olderComments(token, id, cursor) {
    const json = await graphql(token, OLDER, { id, before: cursor });
    const comments = json.data?.issue?.comments;
    if (!comments || typeof comments !== "object") fail("unavailable");
    return commentPage(comments);
  }

  /** [teamId]'s workflow states, in Linear's order. */
  async function states(token, teamId) {
    const json = await graphql(token, "query TeamStates($id: String!) {\n  team(id: $id) { states { nodes { id name type position color } } }\n}", { id: teamId });
    const nodes = json.data?.team?.states?.nodes;
    if (!Array.isArray(nodes)) fail("unavailable");
    return nodes
      .filter((n) => [n?.id, n?.name, n?.type].every((v) => typeof v === "string"))
      .map((n) => ({ id: n.id, name: n.name, type: n.type, position: typeof n.position === "number" ? n.position : 0, color: str(n.color) }))
      .sort((a, b) => a.position - b.position);
  }

  /** Moves issue [id] to state [stateId]. */
  async function moveTo(token, id, stateId) {
    const json = await graphql(token, "mutation MoveIssue($id: String!, $stateId: String!) {\n  issueUpdate(id: $id, input: { stateId: $stateId }) { success }\n}", { id, stateId });
    if (json.data?.issueUpdate?.success !== true) fail("unavailable");
  }

  /** Posts [markdown] on issue [id]. Anything but a refused token may have posted it. */
  async function addComment(token, id, markdown) {
    let json;
    try {
      json = await graphql(token, "mutation AddComment($input: CommentCreateInput!) {\n  commentCreate(input: $input) { success }\n}", { input: { issueId: id, body: markdown } });
    } catch (e) {
      fail(kindOf(e) === "unauthorized" ? "unauthorized" : "uncertain");
    }
    if (json.data?.commentCreate?.success !== true) fail("uncertain");
  }

  /** Issue [id] (its id or its key) as the list reads it, or null when there is no such issue. */
  async function issue(token, id, connectionId) {
    const json = await graphql(token, `query OneIssue($id: String!) {\n  organization { id name }\n  issue(id: $id) { ${ISSUE_FIELDS} }\n}`, { id });
    return issueFrom(json.data?.issue, connectionId, json.data?.organization);
  }

  const byName = (a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0);

  /** The organisation's teams, by name. */
  async function teams(token) {
    const json = await graphql(token, "query Teams { teams(first: 100) { nodes { id key name } } }");
    const nodes = json.data?.teams?.nodes;
    if (!Array.isArray(nodes)) fail("unavailable");
    return nodes.filter((n) => [n?.id, n?.key, n?.name].every((v) => typeof v === "string")).map((n) => ({ id: n.id, key: n.key, name: n.name })).sort(byName);
  }

  /** [teamId]'s labels and the workspace's own, without label groups. */
  async function labels(token, teamId) {
    const query = `query TeamLabels($id: ID!) {
  issueLabels(
    first: 250
    filter: { or: [{ team: { id: { eq: $id } } }, { team: { null: true } }] }
  ) { nodes { id name color isGroup } }
}`;
    const json = await graphql(token, query, { id: teamId });
    const nodes = json.data?.issueLabels?.nodes;
    if (!Array.isArray(nodes)) fail("unavailable");
    return nodes.filter((n) => n?.isGroup !== true && typeof n?.id === "string" && typeof n?.name === "string").map((n) => ({ id: n.id, name: n.name })).sort(byName);
  }

  function createInput(asked, assignee) {
    const input = { teamId: asked.teamId, title: asked.title, assigneeId: assignee };
    if (asked.description.trim()) input.description = asked.description;
    if (asked.priority >= 1 && asked.priority <= 4) input.priority = asked.priority;
    if (asked.labelIds.length) input.labelIds = asked.labelIds;
    return input;
  }

  /** Files [asked] assigned to the token's user. */
  async function create(token, asked, connectionId) {
    let who;
    try {
      who = await graphql(token, "query Viewer { viewer { id } organization { id name } }");
    } catch (e) {
      throw asWriteError(e);
    }
    const viewer = str(who.data?.viewer?.id);
    if (!viewer) fail("failed");
    const mutation = `mutation CreateIssue($input: IssueCreateInput!) {\n  issueCreate(input: $input) { success issue { ${ISSUE_FIELDS} } }\n}`;
    let json;
    try {
      json = await graphql(token, mutation, { input: createInput(asked, viewer) });
    } catch (e) {
      // A refused token made nothing; anything else may have reached Linear.
      fail(kindOf(e) === "unauthorized" ? "unauthorized" : "uncertain");
    }
    const result = json.data?.issueCreate;
    if (result?.success !== true) fail("uncertain");
    return issueFrom(result.issue, connectionId, who.data?.organization) ?? fail("uncertain");
  }

  /** The user's issues in [teamId] titled exactly [title], made since [since]: where a create whose answer was lost is looked for. */
  async function createdSince(token, teamId, title, since, connectionId) {
    const query = `query CreatedSince($team: ID!, $title: String!, $since: DateTimeOrDuration!) {
  organization { id name }
  issues(
    first: 5
    orderBy: createdAt
    filter: {
      team: { id: { eq: $team } }
      creator: { isMe: { eq: true } }
      title: { eq: $title }
      createdAt: { gte: $since }
    }
  ) { nodes { ${ISSUE_FIELDS} } }
}`;
    const json = await graphql(token, query, { team: teamId, title, since });
    const nodes = json.data?.issues?.nodes;
    if (!Array.isArray(nodes)) fail("unavailable");
    return nodes.map((n) => issueFrom(n, connectionId, json.data.organization)).filter(Boolean);
  }

  return { assigned, account, detail, olderComments, states, moveTo, addComment, issue, teams, labels, create, createdSince };
})();
