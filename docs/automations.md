# Automations

A bot on the Team page can take turns on its own: on a schedule, or when
something happens (a thread it started finishes, a check fails, a file
changes, a mod asks). Open the bot's **Home** and press **+** on the Planned
lane to make one.

## With CommandSlate closed

Closing the window does not stop automations. Their engine is a process of its
own, and it stays up while an automation waits for its time, in the spaces that
were open when you closed the window. A space you had closed stays quiet until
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
