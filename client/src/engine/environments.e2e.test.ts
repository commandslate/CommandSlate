// Two-engine e2e test: spawns two real `cs-engine` processes on loopback,
// enables the opt-in LAN TLS listener on engine B (`127.0.0.1:0`), pairs
// `EnvironmentManager` over real cert-pinned TLS, mirrors a space with two
// real git repos, auto-clones them with visible progress, reuses clones on
// second start, creates a thread on engine B, and verifies device revocation.
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

import { Effect, Fiber } from "effect";

import * as Engine from "./engine.ts";
import { EnvironmentManager } from "../main/environmentManager.ts";
import { electronTokenVault, EnvironmentsStore } from "../main/environmentsStore.ts";

function findEngineBinary(): string | null {
  const name = process.platform === "win32" ? "cs-engine.exe" : "cs-engine";
  const repoRoot = resolve(dirname(new URL(import.meta.url).pathname), "../../..");
  const candidates = [
    process.env.CS_ENGINE,
    join(repoRoot, "rust/engine/target/debug", name),
    join(repoRoot, "rust/engine/target/release", name),
  ];
  return candidates.find((p): p is string => !!p && existsSync(p)) ?? null;
}

async function waitForEndpoint(dataDir: string, timeoutMs = 10_000): Promise<{ port: number; token: string }> {
  const path = join(dataDir, "daemon.endpoint");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      try {
        const parsed = JSON.parse(readFileSync(path, "utf8")) as { port?: number; token?: string };
        if (typeof parsed.port === "number" && typeof parsed.token === "string") {
          return { port: parsed.port, token: parsed.token };
        }
      } catch {
        // Still being written.
      }
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`engine did not publish endpoint in ${dataDir}`);
}

async function waitUntil(pred: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 30));
  }
}

function runGit(cwd: string, args: string[]): void {
  execFileSync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
    stdio: "ignore",
  });
}

function makeGitRepoWithBareRemote(root: string, name: string): { local: string; bare: string } {
  const bare = join(root, `${name}.git`);
  const local = join(root, name);
  mkdirSync(bare, { recursive: true });
  mkdirSync(local, { recursive: true });
  runGit(bare, ["init", "--bare", "-b", "main"]);
  runGit(local, ["init", "-b", "main"]);
  writeFileSync(join(local, "README.md"), `# ${name}\n`);
  runGit(local, ["add", "."]);
  runGit(local, ["commit", "-m", "init"]);
  runGit(local, ["remote", "add", "origin", `file://${bare}`]);
  runGit(local, ["push", "-u", "origin", "main"]);
  return { local, bare };
}

test("two real cs-engines: find the host on the network, match digits, approve there, and connect", async (t) => {
  const bin = findEngineBinary();
  if (!bin) {
    t.skip("cs-engine binary not built");
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "cs-nearby-e2e-"));
  const dataA = join(root, "engine-a");
  const dataB = join(root, "engine-b");
  mkdirSync(dataA, { recursive: true });
  mkdirSync(dataB, { recursive: true });
  const children: ChildProcess[] = [];
  const fibers: Fiber.Fiber<never, never>[] = [];
  let mgr: EnvironmentManager | null = null;
  try {
    for (const dataDir of [dataA, dataB]) {
      children.push(spawn(bin, ["serve", "--data-dir", dataDir, "--idle-minutes", "5"], { stdio: "ignore", env: { ...process.env, COMMANDSLATE_DATA_DIR: dataDir } }));
    }
    await Promise.all([waitForEndpoint(dataA), waitForEndpoint(dataB)]);
    let engineA: Engine.Engine | null = null;
    let engineB: Engine.Engine | null = null;
    fibers.push(Effect.runFork(Engine.supervise({ dataDir: dataA, onEvent: () => {}, onState: (_s, eng) => void (engineA = eng) })));
    fibers.push(Effect.runFork(Engine.supervise({ dataDir: dataB, onEvent: () => {}, onState: (_s, eng) => void (engineB = eng) })));
    await waitUntil(() => engineA !== null && engineB !== null);
    const host = (body: Parameters<Engine.Engine["ask"]>[0]) => Effect.runPromise(engineB!.ask(body));
    // The host shows a request once it has read this side's number, a moment
    // after the digits are known here: its screen is polled, as the app's is.
    const asking = async () => {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const status = await host({ type: "lanStatus" });
        if ((status.type === "lanStatus" && status.pairingRequest) || Date.now() > deadline) return status;
        await new Promise((r) => setTimeout(r, 30));
      }
    };

    const shared = await host({ type: "lanConfigure", enabled: true, bindAddr: "127.0.0.1:0", reposRoot: join(root, "repos-b") });
    assert.equal(shared.type, "lanStatus");
    if (shared.type !== "lanStatus" || !shared.port) return;
    const port = shared.port;

    mgr = new EnvironmentManager({ store: new EnvironmentsStore(dataA, electronTokenVault()), initialBackoffMs: 100, maxBackoffMs: 500, onEvent: () => {}, onChange: () => {} });
    mgr.setLocal(engineA);

    // Found on the network, and said to be not pairing: nothing is open yet.
    const before = await mgr.discoverNearby(600, port, ["127.0.0.1"]);
    assert.equal(before.length, 1);
    assert.equal(before[0]!.fingerprint, shared.fingerprint.toLowerCase().replaceAll(":", ""));
    assert.equal(before[0]!.pairing, false);
    assert.equal(before[0]!.alreadyPaired, false);
    const early = await mgr.beginNearbyPairing("127.0.0.1", port);
    assert.equal(early.ok, false, "a host with no pairing window open is not paired with");

    // The host's operator opens pairing; no code leaves that computer.
    await host({ type: "lanCreatePairingCode", host: "127.0.0.1", ttlSeconds: 60 });
    const open = await mgr.discoverNearby(600, port, ["127.0.0.1"]);
    assert.equal(open[0]?.pairing, true);

    // The sharing computer answers its own probe, and is not offered to itself.
    const self = new EnvironmentManager({ store: new EnvironmentsStore(dataB, electronTokenVault()), onEvent: () => {}, onChange: () => {} });
    self.setLocal(engineB);
    assert.deepEqual(await self.discoverNearby(600, port, ["127.0.0.1"]), []);
    const own = await self.beginNearbyPairing("127.0.0.1", port);
    assert.ok(!own.ok && /this computer/.test(own.reason), JSON.stringify(own));

    // A refusal on the host stores nothing here.
    const refused = await mgr.beginNearbyPairing(open[0]!.host, open[0]!.port);
    assert.equal(refused.ok, true);
    if (!refused.ok) return;
    const asked = await asking();
    assert.ok(asked.type === "lanStatus" && asked.pairingRequest);
    if (asked.type !== "lanStatus" || !asked.pairingRequest) return;
    await host({ type: "lanAnswerPairing", requestId: asked.pairingRequest.requestId, approve: false });
    const no = await mgr.confirmNearbyPairing(refused.pairingId);
    assert.equal(no.ok, false);
    assert.equal(mgr.listStatuses().length, 0);

    // Both screens show the same six digits, and the host's yes is what pairs.
    const started = await mgr.beginNearbyPairing(open[0]!.host, open[0]!.port);
    assert.equal(started.ok, true);
    if (!started.ok) return;
    const waiting = await asking();
    assert.ok(waiting.type === "lanStatus" && waiting.pairingRequest);
    if (waiting.type !== "lanStatus" || !waiting.pairingRequest) return;
    assert.match(started.digits, /^\d{6}$/);
    assert.equal(waiting.pairingRequest.code, started.digits);
    assert.equal(waiting.devices.length, 0, "no device exists before the operator's yes");
    const confirming = mgr.confirmNearbyPairing(started.pairingId, "Linux Laptop");
    const approved = await host({ type: "lanAnswerPairing", requestId: waiting.pairingRequest.requestId, approve: true });
    assert.ok(approved.type === "lanStatus" && approved.devices.length === 1);
    const paired = await confirming;
    assert.equal(paired.ok, true);
    if (!paired.ok) return;
    assert.equal(paired.environment.name, "Linux Laptop");
    const envId = paired.environment.id;
    await waitUntil(() => mgr!.listStatuses().find((e) => e.id === envId)?.state === "ready");

    // The paired connection is the host's engine, under the certificate the digits were made from.
    const listed = await mgr.ask(envId, { type: "list" });
    assert.equal(listed.ok, true);

    // The host's own sign-ins are read from here: its agents' accounts and its git and host CLIs.
    const accounts = await mgr.ask(envId, { type: "harnessAccounts", refresh: false }, 60_000);
    assert.ok(accounts.ok && accounts.reply.type === "harnessAccounts", JSON.stringify(accounts));
    const clis = await mgr.ask(envId, { type: "gitHostClis" }, 60_000);
    assert.ok(clis.ok && clis.reply.type === "gitHostClis", JSON.stringify(clis));
    if (clis.ok && clis.reply.type === "gitHostClis") assert.deepEqual(clis.reply.hosts.map((h) => h.id), ["github", "gitlab", "gitea"]);

    const after = await mgr.discoverNearby(600, port, ["127.0.0.1"]);
    assert.equal(after[0]?.alreadyPaired, true);
    assert.equal(after[0]?.pairing, false, "one pairing closes the window");
  } finally {
    mgr?.stopAll();
    for (const f of fibers) Effect.runFork(Fiber.interrupt(f));
    for (const c of children) {
      try {
        c.kill("SIGTERM");
      } catch {
        // Ignore already exited.
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test("two real cs-engines: pair over TLS, mirror space, auto-clone with progress, run thread remotely, revoke", async (t) => {
  const bin = findEngineBinary();
  if (!bin) {
    t.skip("cs-engine binary not built");
    return;
  }

  const root = mkdtempSync(join(tmpdir(), "cs-two-engine-e2e-"));
  const dataA = join(root, "engine-a");
  const dataB = join(root, "engine-b");
  const reposB = join(root, "repos-b");
  const gitRoot = join(root, "git");
  mkdirSync(dataA, { recursive: true });
  mkdirSync(dataB, { recursive: true });
  mkdirSync(gitRoot, { recursive: true });

  const children: ChildProcess[] = [];
  const spawnEngine = (dataDir: string) => {
    const child = spawn(bin, ["serve", "--data-dir", dataDir, "--idle-minutes", "5"], {
      stdio: "ignore",
      env: { ...process.env, COMMANDSLATE_DATA_DIR: dataDir },
    });
    children.push(child);
    return child;
  };

  let fiberA: Fiber.Fiber<never, never> | null = null;
  let fiberB: Fiber.Fiber<never, never> | null = null;
  let mgr: EnvironmentManager | null = null;

  try {
    const repo1 = makeGitRepoWithBareRemote(gitRoot, "frontend");
    const repo2 = makeGitRepoWithBareRemote(gitRoot, "backend");

    spawnEngine(dataA);
    spawnEngine(dataB);
    await Promise.all([waitForEndpoint(dataA), waitForEndpoint(dataB)]);

    let engineA: Engine.Engine | null = null;
    let engineB: Engine.Engine | null = null;
    fiberA = Effect.runFork(
      Engine.supervise({
        dataDir: dataA,
        onEvent: () => {},
        onState: (_s, eng) => {
          engineA = eng;
        },
      }),
    );
    fiberB = Effect.runFork(
      Engine.supervise({
        dataDir: dataB,
        onEvent: () => {},
        onState: (_s, eng) => {
          engineB = eng;
        },
      }),
    );
    await waitUntil(() => engineA !== null && engineB !== null);

    // Enable LAN TLS listener on Engine B (loopback test address).
    const lanCfg = await Effect.runPromise(
      engineB!.ask({ type: "lanConfigure", enabled: true, bindAddr: "127.0.0.1:0", reposRoot: reposB }),
    );
    assert.equal(lanCfg.type, "lanStatus");
    if (lanCfg.type !== "lanStatus") return;
    assert.equal(lanCfg.listening, true);

    const minted = await Effect.runPromise(
      engineB!.ask({ type: "lanCreatePairingCode", host: "127.0.0.1", ttlSeconds: 60 }),
    );
    assert.equal(minted.type, "lanPairingCode");
    if (minted.type !== "lanPairingCode") return;

    // Pair EnvironmentManager (running on Client A) with Engine B over real cert-pinned TLS.
    const progressEvents: { repo: string; phase: string }[] = [];
    const store = new EnvironmentsStore(dataA, electronTokenVault());
    mgr = new EnvironmentManager({
      store,
      initialBackoffMs: 100,
      maxBackoffMs: 500,
      onEvent: (_envId, ev) => {
        if (ev.type === "notice" && ev.reply.type === "cloneProgress") {
          progressEvents.push({ repo: ev.reply.repo, phase: ev.reply.phase });
        }
      },
      onChange: () => {},
    });
    mgr.setLocal(engineA);

    const paired = await mgr.pairWithCode(minted.code, "Linux Laptop");
    assert.equal(paired.ok, true);
    if (!paired.ok) return;
    const envId = paired.environment.id;
    const deviceId = paired.environment.deviceId;

    await waitUntil(() => mgr!.listStatuses().find((e) => e.id === envId)?.state === "ready");

    // Create a workspace on Engine A with two repos.
    const wsCreated = await mgr.ask("local", {
      type: "createWorkspace",
      name: "Acme",
      folders: [repo1.local, repo2.local],
    });
    assert.equal(wsCreated.ok, true);
    if (!wsCreated.ok || wsCreated.reply.type !== "workspace") return;
    const wsDirA = wsCreated.reply.workspace.workspaceDir;

    // Share definition from Engine A -> mirror to Engine B over encrypted LAN TLS.
    const shareDef = await mgr.ask("local", { type: "ensureSharedId", workspaceDir: wsDirA });
    assert.equal(shareDef.ok, true);
    if (!shareDef.ok || shareDef.reply.type !== "workspaceShareDef") return;

    const mirrored = await mgr.ask(envId, {
      type: "mirrorWorkspace",
      sharedId: shareDef.reply.sharedId,
      name: shareDef.reply.name,
      sourceName: "Work Mac",
      repos: shareDef.reply.repos,
    });
    assert.equal(mirrored.ok, true);
    if (!mirrored.ok || mirrored.reply.type !== "workspaceMirrored") return;
    const wsDirB = mirrored.reply.workspaceDir;

    // First prepare clones both repos on Engine B with progress notices.
    const prep1 = await mgr.ask(envId, { type: "prepareMirroredRepos", workspaceDir: wsDirB }, 60_000);
    assert.equal(prep1.ok, true);
    if (!prep1.ok || prep1.reply.type !== "mirroredReposPrepared") return;
    assert.equal(prep1.reply.repos.length, 2);
    assert.ok(prep1.reply.repos.every((r) => r.cloned && existsSync(join(r.path, ".git"))));
    assert.ok(progressEvents.some((e) => e.phase === "cloning"));
    assert.ok(progressEvents.some((e) => e.phase === "done"));

    // Second prepare reuses clones (fetches instead of cloning).
    progressEvents.length = 0;
    const prep2 = await mgr.ask(envId, { type: "prepareMirroredRepos", workspaceDir: wsDirB }, 60_000);
    assert.equal(prep2.ok, true);
    assert.ok(progressEvents.some((e) => e.phase === "fetching"));
    assert.ok(!progressEvents.some((e) => e.phase === "cloning"));

    // Create a thread on Engine B; verify Engine A has 0 threads and Engine B has 1.
    const createdThread = await mgr.ask(envId, {
      type: "createThread",
      workspaceDir: wsDirB,
      title: "Remote work",
      provider: "claude",
      // As `startRemoteThread` sends it: the title is the request's first line, for the host's agent to replace.
      provisionalTitle: true,
    });
    assert.equal(createdThread.ok, true);

    const threadsA = await mgr.ask("local", { type: "threads", workspaceDir: wsDirA });
    const threadsB = await mgr.ask(envId, { type: "threads", workspaceDir: wsDirB });
    assert.equal(threadsA.ok, true);
    assert.equal(threadsB.ok, true);
    if (threadsA.ok && threadsA.reply.type === "threads") assert.equal(threadsA.reply.threads.length, 0);
    assert.ok(threadsB.ok && threadsB.reply.type === "threads");
    assert.equal(threadsB.reply.threads.length, 1);
    const remoteThread = threadsB.reply.threads[0]!;
    assert.equal(remoteThread.title, "Remote work");
    assert.equal(remoteThread.provisionalTitle, true, "the host marks the title for its agent to name");

    // A name given on the host (the agent's `name_thread`, or the operator's rename) is the thread's own.
    const renamed = await mgr.ask(envId, { type: "renameThread", workspaceDir: wsDirB, threadId: remoteThread.id, title: "Harden LAN pairing" });
    assert.equal(renamed.ok, true);
    const afterRename = await mgr.ask(envId, { type: "threads", workspaceDir: wsDirB });
    assert.ok(afterRename.ok && afterRename.reply.type === "threads");
    assert.equal(afterRename.reply.threads[0]?.title, "Harden LAN pairing");
    assert.equal(afterRename.reply.threads[0]?.provisionalTitle, undefined);

    // Revoke device on Engine B -> EngineManager transitions to auth_failed and cannot reconnect.
    await Effect.runPromise(engineB!.ask({ type: "lanRevokeDevice", deviceId }));
    await waitUntil(() => mgr!.listStatuses().find((e) => e.id === envId)?.state === "auth_failed");

    const afterRevoke = await mgr.ask(envId, { type: "list" });
    assert.equal(afterRevoke.ok, false);
  } finally {
    mgr?.stopAll();
    if (fiberA) Effect.runFork(Fiber.interrupt(fiberA));
    if (fiberB) Effect.runFork(Fiber.interrupt(fiberB));
    for (const c of children) {
      try {
        c.kill("SIGTERM");
      } catch {
        // Ignore already exited.
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
});
