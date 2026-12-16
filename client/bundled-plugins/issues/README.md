# Issues: a CommandSlate mod

The Issues page as an installable mod. It shows the open Linear, Jira, GitHub and GitLab
(gitlab.com) issues assigned to you, with a pane beside the list where you can change an issue's status and
comment on it. You can start a thread from any issue. Status rules move the issue as the
thread's work goes on. Your agents also get the five ticket tools.

Teammates hand work on as tickets. A teammate is told which trackers and teams it can file
in. It calls `propose_ticket`, and the proposal shows as a card above its chat with
**Create**, **Edit first** (the New issue form, already filled in) and **Not now**. Once the
ticket is filed, the card offers **Start thread**, and the thread works in the repos the
teammate named. Ahead of each message, the teammate is told the status of its tickets. A
thread's row reads Merged once its work is in. `propose_ticket` is marked `proposes:
"ticket"`, so in an outside agent's chat with a teammate the proposal goes back to that
agent instead.

An issue can ask a teammate for a turn. To ask a teammate named Ada, label an open issue
assigned to you `bot:ada`, or mention `@ada` in its title or description. A name with
spaces is written with hyphens in a label, and either way in a mention. Each issue asks
each teammate once.

- If Ada's who-can-ask list includes Issues, the turn starts.
- If it doesn't, the ask waits on Ada's Home until you allow it.

The turn's brief names the issue. When Ada is done, it posts its result back with
`comment_on_ticket`. A teammate can comment, without asking you, only on an issue that asked
it for a turn. The mod reads the trackers for asks every five minutes while the Issues page
is hidden, but only if there is a teammate. This needs a CommandSlate that takes teammate
triggers.

## Install

CommandSlate ships with Issues bundled, installed and turned on by default, and upgrades it with the app when a newer version is bundled. You can still install a different copy from a `.zip` or a git repo in **Settings → Plugins** (a newer or git-installed copy is left alone by app updates).

To install a local build or zip manually:

1. Settings → Plugins → **Install from .zip**, and pick `issues-<version>.zip` (or **Install from git**).
2. Turn it on. **Issues** appears in the sidebar.
3. Connect a tracker from the page. Your browser opens the tracker's own sign-in.

> **Maintainers:** Bump `plugin.json`'s `version` for every change you want shipped in CommandSlate — app startup upgrades the bundled copy only when the bundled version is newer.

Sign-in goes through the CommandSlate API (`https://api.commandslate.ai`). The API swaps
the code for tokens and refreshes them. Every tracker call after that goes from the mod
straight to the tracker, using your own token.

## What it may do (`plugin.json` permissions)

| Permission | Why |
| --- | --- |
| `hosts` | `api.commandslate.ai` for sign-in, plus the four trackers' APIs (`*.atlassian.net` covers Jira sites) |
| `secrets` | The connections and their tokens. They are kept in the OS keychain's store and never written to disk as plain text |
| `oauth` | The browser sign-in, which comes back on the app's loopback `http://127.0.0.1:8976/integrations/<id>/callback` |
| `threads: "write"` | Thread titles on the rows, and starting a thread from an issue |
| `git` | Each thread's branch state (head, pushed, merged), for the push and merge rules |

## Where things are kept

| What | Where | Shared by |
| --- | --- | --- |
| Connections (`cs_integrations`) and tokens (`cs_integration_<id>`) | mod secrets | every space on this device |
| Issues last read (`cache`) | mod storage | every space |
| Status rules (`rules`) | mod storage | every space |
| Which connections a space shows (`ws:<dir>:connections`) | mod storage | that space |
| Which thread works which issue (`ws:<dir>:links`) | mod storage | that space |
| The team a new issue goes to per repo (`ws:<dir>:teamRepos`) | mod storage | that space |
| Teammates' ticket proposals and what they filed (`ws:<dir>:proposals`) | mod storage | that space |
| Which issues asked which teammates (`ws:<dir>:asked`) | mod storage | that space |
| The teammates' hand-off, their ticket notes, the thread badges | published (`published.json`), read by the engine | that space |

The cache outlives restarts and is what shows while a tracker can't be reached. It is kept
under 2 MB of the 4 MB mod storage: descriptions are shortened first, then the least
recently updated issues go.

## When something goes wrong

- Offline, or a tracker down: the cached issues and counts stay, under a notice saying when
  they were loaded. The trackers are read again after 15 s, 30 s, 1 min, then every 2 min,
  and at once when the computer comes back online.
- A page that can't be drawn shows the last one that was, or the cached issues, under
  "Issues hit a problem; retrying." with Retry, and tries again on its own (2 s up to every
  minute). Only a fault that keeps happening is logged as `error:` (failed in
  Settings > Plugins); a tracker or host that did not answer never is.
- A connection read that fails is read again later, never taken as "no connections".
- The sidebar count is sent apart from the page, so a failed draw never freezes it, and it
  is left off, never 0, until issues have been read. The trackers are read every 3 minutes
  whether or not the page is on screen, and again when it is opened on issues over a
  minute old.
- Every queue (`serial`) job is cut off after 2 minutes, so one call the host never answered
  can't hold up the reads behind it.

## Moving over from the built-in Issues

The mod keeps its own sign-ins, so **connect each tracker once more** after installing. The
built-in page's thread links do not carry over: a thread started from the old page loses its
ticket line and status rules. Threads started from the mod get both.

## Scripts

They run in order in one sandboxed frame, so each script sees what the earlier ones declare.

| File | What it holds |
| --- | --- |
| `scripts/core.js` | Errors, one HTTP call with a timeout, the issue shape, SHA-256 and PKCE, one-at-a-time queues |
| `scripts/adf.js` | Atlassian Document Format ↔ Markdown |
| `scripts/linear.js`, `github.js`, `gitlab.js`, `jira.js` | Each tracker: assigned issues, detail, states, moves, comments, teams, labels, create |
| `scripts/trackers.js` | The CommandSlate API client, connections and tokens, refresh, the cache, links, writes, create |
| `scripts/rules.js` | Status rules: start, ready, push and merge, plus undo |
| `scripts/tickets.js` | The agent tools and the brief a thread starts from |
| `scripts/main.js` | The page: list, filters, pane, dialogs, timers, badges and notices |
| `scripts/team.js` | Teammates: `propose_ticket`, its card, the hand-off and the ticket notes |
| `scripts/asks.js` | Issues that ask a teammate for a turn (`bot.trigger`), by label or mention |

## The CommandSlate API it uses

All bodies are JSON. The API never sees a tracker call, only the token exchange.

```
GET  /v1/integrations
     → { providers: [{ id, name, authorizeUrl, clientId, scope, redirectPath, redirectUri,
                       authorizeParams?, pkce?: "S256", revocable, installUrl? }] }
POST /v1/integrations/:provider/token    { code, codeVerifier, redirectUri }
     → { accessToken, refreshToken?, expiresAt?, scope? }
POST /v1/integrations/:provider/refresh  { refreshToken }
     → { accessToken, refreshToken?, expiresAt?, scope? }
POST /v1/integrations/:provider/revoke   { token, tokenTypeHint: "refresh_token" | "access_token" }
     → 200
errors → { error: { code: "reconnect" | "provider_not_configured" | "rate_limited"
                         | "provider_unavailable" | … } }
```

`redirectUri` has to be `http://127.0.0.1:8976` + `redirectPath`. If it isn't, the mod
reports that the tracker is not available.

## Prompt: make a mod for another tracker

Give an agent this prompt, filled in, to build a provider mod on the same pattern:

> Build a CommandSlate mod that brings my open **<Tracker>** issues into CommandSlate the
> way the Issues mod does. Read `docs/mods/README.md`, `docs/mods/page-catalog.md` and
> `docs/mods/provider-spec.md` first, and use `mods/issues` as the worked example.
>
> - Sign in with OAuth through `cs.oauth.signIn`, either via my broker at **<URL>** or with
>   a personal token in a `secret` setting. Keep tokens only in `cs.secrets`.
> - Write a provider object with the same functions as `scripts/linear.js`: `account`,
>   `assigned`, `detail`, `states`, `moveTo`, `addComment`, `issue`, `teams`, `labels`,
>   `create` and `createdSince`. Each returns issues in the shape `issueJson` makes.
> - Draw the page only with the page catalog's components (Page, Action, Notice,
>   FilterBar, Split, SectionHeader, ItemRow, ItemDetail, ConnectPage, AccountsDialog,
>   NewItemDialog). Don't build your own layout. Spacing, type and colour come from the app.
> - Name each icon in all three packs: `{ "lucide", "material", "phosphor" }`.
> - Ask only for the hosts the tracker's API uses.
> - Test it with a fake `cs` before zipping: connect, list, open the pane, move, comment,
>   start a thread, and disconnect.
