---
name: run-app-tests
description: Run the agent-free app run (npm run e2e:shell) where the operator can watch it - the real Electron app on the real engine with stand-in claude, gh and glab, driven through onboarding, threads, pull requests, browser tabs, a second computer and restarts. Use when the operator asks to run the app tests, the e2e or shell tests, the agent-free run, or "check-app", or wants to see the app tested before a merge. It is not in CI, so it only runs when asked.
---

# Run the app tests

The agent-free run is local only: CI no longer has a `check-app` job. It
drives the real app, so run it where the operator can watch, never in your
own shell or the background.

## Run it

From the repo root of the checkout:

```sh
slatectl run exec "cd client && CS_E2E_VIDEO=0 npm run e2e:shell" --name app-tests
```

- It type-checks `e2e/`, builds the app (`node build.mjs`, which builds the
  engine too) and plays `client/e2e/shell/shell.spec.ts` and
  `environments.spec.ts` side by side, one Electron window each. The windows
  open on the operator's screen: say so in your reply.
- About 4 minutes after the build. No agent turn is spent and no host is
  reached: the stand-in CLIs answer from files.
- `CS_E2E_VIDEO=0` skips the screen recording, which on some Macs holds the
  window's first load. Leave it out when the operator wants the videos
  (`client/e2e/.out/video/`).
- One spec only: add its file to the command,
  `npm run e2e:shell -- shell.spec.ts`; one scenario: `-- -g "<title>"`.
  Within a spec the scenarios build on each other, so `-g` only works for
  the first ones of a file.
- Reuse a running `app-tests` run (`slatectl run list`) instead of starting
  a second: two runs fight over the build.

## Read the result

- The run's terminal ends in Playwright's list: each scenario with its time,
  then `N passed` or the failures with their error.
- On a failure, the trace is in `client/e2e/.out/shell-results/` (open it with
  `npx playwright show-trace <trace.zip>` from `client/`), and each step's
  screenshots in `client/e2e/.out/steps/`. Read the error, the step it
  stopped at and the app's last output (printed with the failure) before
  changing anything.
- A failure is a bug to fix in the app or the spec, not a reason to skip the
  scenario. Fix it, run it again and report both runs.

## Knobs

| Variable | Does |
| --- | --- |
| `CS_E2E_VIDEO=0` | no recording |
| `CS_E2E_SCRATCH=<dir>` | keep the scratch data root there instead of the temp folder |
| `CS_E2E_QUIT_S` | seconds a quit may take before the app is killed (15) |
| `CS_E2E_NO_SANDBOX=1` | Chromium without its sandbox: a Linux container run as root only |

On Linux without a display, wrap the npm command in
`xvfb-run --auto-servernum dbus-run-session --`.
