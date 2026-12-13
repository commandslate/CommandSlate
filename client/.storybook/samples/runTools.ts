// Run Tools as the engine answers runTargets and runList (runt1): a web app
// and an API in their main checkouts and a thread's worktree, and the runs
// going on them.
import type { RunCheckout, RunGroup, RunRow, RunTarget } from "../../src/engine/wire.ts";

const target = (stack: RunTarget["stack"], project: string, action: string, dir: string, command: string, more: Partial<RunTarget> = {}): RunTarget => ({
  id: `${project}:${action}`,
  stack,
  stackName: stack === "node" ? "Node" : stack === "flutter" ? "Flutter" : ".NET",
  project,
  action,
  dir,
  command,
  longRunning: false,
  default: false,
  ...more,
});

const web = (dir: string): RunTarget[] => [
  target("node", "acme-web", "dev", dir, `cd ${dir} && npm run dev`, { longRunning: true, default: true }),
  target("node", "acme-web", "build", dir, `cd ${dir} && npm run build`),
  target("node", "acme-web", "test", dir, `cd ${dir} && npm run test`),
  target("node", "acme-web", "lint", dir, `cd ${dir} && npm run lint`),
];

const api = (dir: string): RunTarget[] => [
  target("dotnet", "Acme.Api", "run", dir, `dotnet run --project ${dir}/Acme.Api.csproj -c Debug`, { longRunning: true, default: true }),
  target("dotnet", "Acme.Api", "watch", dir, `dotnet watch run --project ${dir}/Acme.Api.csproj -c Debug`, { longRunning: true }),
  target("dotnet", "Acme.Api", "build", dir, `dotnet build --project ${dir}/Acme.Api.csproj -c Debug`),
  target("dotnet", "Acme.Api", "test", dir, `dotnet test --project ${dir}/Acme.Api.csproj -c Debug`),
];

export const RUN_CHECKOUTS: RunCheckout[] = [
  { path: "/Users/sample/repos/acme-web", repo: "acme-web", targets: web("/Users/sample/repos/acme-web") },
  { path: "/Users/sample/repos/acme-api", repo: "acme-api", targets: api("/Users/sample/repos/acme-api/src") },
  { path: "/Users/sample/repos/acme-docs", repo: "acme-docs", targets: [] },
  {
    path: "/Users/sample/.cs/wt/acme-web-3f2",
    repo: "acme-web",
    threadId: "t-login",
    threadTitle: "Sign in with a passkey",
    branch: "feature/passkey-sign-in",
    targets: web("/Users/sample/.cs/wt/acme-web-3f2"),
  },
];

const row = (more: Partial<RunRow> & Pick<RunRow, "sessionId" | "name" | "action" | "dir">): RunRow => ({
  stack: "node",
  title: `${more.name}:${more.action}`,
  running: true,
  command: `npm run ${more.action}`,
  startedAt: "2026-11-28T09:12:00.000000",
  threadId: "",
  byAgent: false,
  ...more,
});

export const RUN_GROUPS: RunGroup[] = [
  {
    sessions: [
      row({ sessionId: "s-dev", name: "acme-web", action: "dev", dir: "/Users/sample/repos/acme-web", url: "http://localhost:5173/" }),
      row({ sessionId: "s-api", name: "Acme.Api", stack: "dotnet", action: "test", dir: "/Users/sample/repos/acme-api/src", running: false, exitCode: 1, command: "dotnet test" }),
    ],
  },
  {
    threadId: "t-login",
    title: "Sign in with a passkey",
    sessions: [
      row({ sessionId: "s-test", name: "acme-web", action: "dev", dir: "/Users/sample/.cs/wt/acme-web-3f2", threadId: "t-login", byAgent: true, url: "http://localhost:41022/" }),
      row({ sessionId: "s-zsh", name: "storybook", title: "storybook", stack: "shell", action: "exec", dir: "/Users/sample/.cs/wt/acme-web-3f2", threadId: "t-login", byAgent: true, running: false, exitCode: 0, command: "npm run storybook" }),
    ],
  },
];
