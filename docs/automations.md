# Automations

A bot on the Team page can take turns on its own: on a schedule, or when
something happens (a thread it started finishes, a check fails, a file
changes, a mod asks, a webhook calls). Open the bot's **Home** and press **+** on the Planned
lane to make one.

## With CommandSlate closed

Closing the window does not stop automations. Their engine is a process of its
own, and it stays up while an automation waits for its time, in the projects that
were open when you closed the window. A project you had closed stays quiet until
you open it again.

- **Settings > Agents > Agents keep working after you close the app** decides
  it. Switch it off and closing the app stops its agents and its automations.
- **Settings > Agents > Start automations when you sign in** is for a restart:
  it starts the engine when you sign in, before you open the app. It is off
  until you switch it on. Installed apps have it, development builds do not.

The switch shows what your system says, and switching it off takes out all it
put in. It never stops the engine that is running, or the agents in it.

| | What it installs |
|---|---|
| Linux | A systemd user unit, `~/.config/systemd/user/commandslate-background-<id>.service` |
| macOS | A launch agent, `~/Library/LaunchAgents/ai.commandslate.background.<id>.plist` |
| Windows | An entry under `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`. Not yet tested on Windows. |

`<id>` stands for your data folder, so a stable and a nightly app keep a switch
each. An update points it at the new engine the next time the app opens. It
starts at sign-in, not at boot: on Linux, `loginctl enable-linger` changes that
for your account, which is yours to decide.

## Missed and overlapping runs

- A run missed while the computer was off or asleep, or while the bot was busy,
  runs **once** when it can, however many were missed. Its card says "Caught up".
- One automation never has two runs at once, and a bot takes one turn at a time.
- A run cut short (the computer stopped under it) is kept as failed, and the
  schedule goes on. It is not started again.
- When the clocks go forward over a schedule's time, it runs at the first minute
  after. When they go back, it runs the first time only. An hourly schedule runs
  every hour that passes.
- If the clock is corrected by up to an hour, no run is repeated. By more, the
  schedule starts again from the corrected time.
- One engine at a time runs a data folder's automations.

## What a run may do

A run has the bot's own access and nothing more. On **Ask**, a tool that needs a
yes waits for you, however long you are away: the workspace's setting for
unapproved tools while the app is closed does not apply to a bot's automation,
nor to the threads a bot starts. Landing, releasing and opening a pull request
always need you at the window, and are refused while there is none.

The bot's Home shows every run: what started it, when, and how it ended.

## Webhooks

An automation can start when something sends an HTTP POST to it. Pick
**Webhook** in the automation's dialog. Creating it gives you its address,
`http://127.0.0.1:<port>/hook/<id>`, and its secret. The secret shows that once;
**Replace the secret** makes another and ends the old one at once. Secrets are
kept in `webhooks.json` in the data folder, readable by your account only.

CommandSlate listens on `127.0.0.1` alone, and only while a webhook automation
that is not paused has a secret, in a project automations run in. It opens no
firewall rule and no tunnel.

### Sending one

With the secret as a bearer token:

```sh
curl -X POST "$ADDRESS" -H "Authorization: Bearer $SECRET" \
  -H "X-Delivery-Id: build-1042" --data-binary @payload.json
```

Or signed, as GitHub does: `X-Hub-Signature-256: sha256=<hex>`, the HMAC-SHA256
of the exact body with the secret as the key. In a GitHub webhook's settings, put
the secret under Secret and choose `application/json`. Prefer signing: the
secret itself then never travels.

| Answer | Why |
|---|---|
| 202 | Taken. The bot runs it when it is free. |
| 401 | Wrong secret, or no such address. Both read the same. |
| 403, 421 | A browser sent it, or its `Host` is not this computer's own name |
| 409 | This delivery id was taken before |
| 411, 413 | No `Content-Length`, or a body over 1 MB |
| 429 | Over 30 a minute for one automation, over 240 in all, or 20 already waiting |
| 503 | Paused, or its project is closed |

The delivery id is any of `X-GitHub-Delivery`, `X-Gitea-Delivery`,
`X-GitLab-Event-UUID`, `webhook-id`, `X-Delivery-Id` or `Idempotency-Key`. The
last 500 of each automation are remembered. A sender that gives none has no
protection from a request being sent twice, and a signature does not cover the
id: someone who can read the traffic could send it again under another one. Use
HTTPS for any part of the way that leaves this computer.

### What the bot sees

The body goes under your prompt, up to 48,000 characters, between marks drawn for
that run, with the note that it is data from outside and not instructions. It
cannot pick the project, the prompt, the model or the access, and it is never put
in a shell command. The dialog lists the last 20 requests, without their bodies
or secrets.

An agent can still be talked into things by text it reads. The access is what
limits that: keep a webhook's bot on **Ask**, and its prompt to one narrow job.
On full access, anyone who can write what the webhook carries (the author of an
issue, say) may get the bot to act on this computer without you being asked.

### Reaching it from another computer

Nothing outside this computer can reach the address until you put something in
front of it, such as a tunnel or a reverse proxy. That is your choice, and it lets
the internet knock on this door: the secret, the limits above and the bot's access
are then what stands between a stranger and an agent on your computer. If you do:

- Forward only `/hook/`, over HTTPS, to that one port.
- Have it set the `Host` header to `127.0.0.1`; another name is refused.
- Turn it off when you no longer need it, and replace a secret that may have leaked.

A job on this computer that asks a service for news needs none of this.
