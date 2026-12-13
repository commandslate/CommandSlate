# Provider spec: issue-tracker plugins

This doc is for plugins that bring a tracker's issues (Linear, Jira, GitHub or another)
into CommandSlate. Follow the same pattern for each tracker, and the page, rules, tools
and cards built over providers carry over.

## The provider object

One script per tracker defines one top-level object. Its internals sit in an IIFE so
nothing else leaks into the shared scope (`scripts/linear.js`). Add it to the registry in
`scripts/trackers.js`: `const PROVIDERS = { linear: Linear, github: GitHub, jira: Jira }`.

Every function takes the connection's access token first. Refreshing and retrying a
refused token happen above the provider, in `trackers.js`.

| Function | Answers |
| --- | --- |
| `account(token)` | `{ id, name, sites }`: the organisation or site the token opens. `sites` is `null`, or the sites to choose from (Jira) |
| `assigned(token, connectionId)` | The operator's open issues, most recently updated first, as issues (below). At most `LIST_CAP` |
| `detail(token, id, cachedDescription)` | `{ description, assignee, comments: [{ author, body, at }], olderComments, attachments: [{ title, url }] }`. `olderComments` is a cursor or `null` |
| `olderComments(token, id, cursor)` | `{ comments, older }`: the page before `cursor` (where the tracker pages comments) |
| `states(token, teamId)` | `[{ id, name, type, color }]` in the tracker's order. `type` is `backlog`, `unstarted`, `started`, `completed`, `canceled` or `triage` |
| `moveTo(token, id, stateId)` | Moves the issue. Answers nothing |
| `addComment(token, id, markdown)` | Comments. Answers nothing |
| `issue(token, idOrKey, connectionId)` | One issue, or `null` when there's no such issue |
| `teams(token, connectionId?)` | `[{ id, key, name }]`: where an issue can be filed, sorted by name |
| `labels(token, teamId)` | `[{ id, name }]`, sorted by name |
| `create(token, asked, connectionId)` | Files `{ teamId, title, description, priority, labelIds }` assigned to the token's user, and answers the new issue |
| `createdSince(token, teamId, title, since, connectionId)` | The user's issues in the team titled exactly `title`, made since `since`. When a create's answer was lost, this is where it's looked for, so nothing is filed twice |

A tracker that can't do something leaves the function out, and `trackers.js` tells the
operator it's not available. Only trackers listed in `WRITABLE` in `scripts/main.js` show
the status menu and the comment box.

## The issue shape

`issueJson` in `scripts/core.js` makes every issue the list, cache and tools read:

```
{ provider, connectionId, id, key, title, url, updatedAt,
  description, stateName, stateType, stateColor, stateId,
  teamKey, teamName, teamId, priority, labels, labelColors,
  workspace, workspaceId, blockedBy? }
```

- `priority` is 0 for none, then 1 urgent to 4 low.
- `labels` are names, and `labelColors` maps each name to a colour.
- `updatedAt` is ISO time.

## Errors

Throw with `fail(kind)` from `core.js`. The kinds:

| Kind | Where | Means |
| --- | --- | --- |
| `unauthorized` | reads and writes | The token was refused. It's refreshed once, then the operator is asked to reconnect |
| `unavailable` | reads | The tracker couldn't be read. The last list stays on screen |
| `notFound` | reads | No such issue |
| `failed` | writes | Nothing was done |
| `uncertain` | writes | It may have landed. Never retry it blindly; look first (`createdSince`) |
| `reconnect`, `notConfigured`, `rateLimited` | sign-in API | From the token broker |

Never log a token, a request, or a response body.

## Sign-in

Sign in with `cs.oauth.signIn`, with PKCE where the tracker supports it, through a broker
that holds the client secret (the Issues plugin uses `https://api.commandslate.ai`; its
README has the contract). Without a broker, use a personal token in a `secret` setting.
Keep tokens only in `cs.secrets`.

## Checklist

- Ask for the tracker's API hosts in `permissions.hosts` and nothing more.
- Draw only with the page catalog's parts (Page, Action, Notice, FilterBar, Split,
  SectionHeader, ItemRow, ItemDetail, ConnectPage, AccountsDialog, NewItemDialog).
- Name each icon in all three packs.
- Pass the checks in [`README.md`](README.md#checking-a-plugin).
- Then try connect, list, open the pane, move, comment, start a thread, and disconnect.
