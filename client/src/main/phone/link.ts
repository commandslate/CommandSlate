// The phone feed's own connections: one to this computer's engine, and one to
// each paired computer's. It never starts an engine: the app's connection does
// that, and this one finds it. They are its own because an engine keeps one
// watch per thread and connection, and the windows start and stop theirs.
import { Effect, Fiber } from "effect";

import * as Engine from "../../engine/engine.ts";
import { isBrowserControlNotice } from "../../shared/browserControl.ts";
import { timeoutOf } from "../askTimeouts.ts";
import type { EnvironmentManager } from "../environmentManager.ts";
import { AskFailed, type FeedEngine } from "./computers.ts";
import type { PhoneFeed } from "./feed.ts";

/** An agent's browser request, as this link always answers it: a phone shows no browser. */
const NO_BROWSER = "A phone cannot show a browser.";

const feedEngine = (engine: Engine.Engine): FeedEngine => ({
  capabilities: engine.welcome.capabilities,
  ask: (body, timeoutMs = timeoutOf(body.type)) => Effect.runPromise(engine.ask(body as Engine.RequestBody, timeoutMs).pipe(Effect.mapError((e) => new AskFailed(e.reason, e.refusal !== undefined, e.code)))),
  input: (sessionId, data) => void Effect.runFork(engine.input(sessionId, data)),
});

/** Keeps [feed] on the engine of [dataDir] and on those of the computers [hosts] holds, until the answer is called. */
export function linkFeed(dataDir: string, feed: PhoneFeed, hosts: Pick<EnvironmentManager, "linkHosts">): () => void {
  const supervisor = Effect.runFork(
    Engine.supervise({
      dataDir,
      onEvent: (event) => {
        if (event.type === "output") return feed.output(event.sessionId, event.bytes);
        if (event.type !== "notice") return;
        if (event.reply.type === "threadChatUpdate") feed.chat(event.reply);
        else feed.heard(event.reply);
      },
      onState: (_state, engine) => feed.connected(engine && feedEngine(engine)),
    }),
  );
  const engines = new Map<string, Engine.Engine>();
  const unlink = hosts.linkHosts({
    onHosts: (list, defaults) => feed.paired(list, defaults),
    onEngine: (id, engine) => {
      if (engine) engines.set(id, engine);
      else engines.delete(id);
      feed.host(id, engine && feedEngine(engine));
    },
    onEvent: (id, event) => {
      if (event.type === "output") return feed.output(event.sessionId, event.bytes, id);
      if (event.type !== "notice") return;
      const { reply } = event;
      if (reply.type === "threadChatUpdate") return feed.chat(reply, id);
      const engine = engines.get(id);
      // An agent's browser request waits for every app that watches (brw2), so one that shows none says so at once.
      if (isBrowserControlNotice(reply) && engine?.welcome.capabilities.includes("brw2")) {
        const result = { requestId: reply.request.requestId, status: "unavailable" as const, message: NO_BROWSER };
        Effect.runFork(Effect.ignore(engine.ask({ type: "browserControlResult", workspaceDir: reply.workspaceDir, threadId: reply.threadId, result }, 30_000)));
        return;
      }
      feed.hostHeard(id, reply);
    },
  });
  return () => {
    unlink();
    feed.paired([], {});
    feed.connected(null);
    Effect.runFork(Fiber.interrupt(supervisor));
  };
}
