// The phone feed's own connection to this computer's engine. It never starts
// one: the app's connection does that, and this one finds it.
import { Effect, Fiber } from "effect";

import * as Engine from "../../engine/engine.ts";
import type { PhoneFeed } from "./feed.ts";

/** Keeps [feed] on the engine of [dataDir] until the answer is called. */
export function linkFeed(dataDir: string, feed: PhoneFeed): () => void {
  const supervisor = Effect.runFork(
    Engine.supervise({
      dataDir,
      onEvent: (event) => {
        if (event.type === "output") return feed.output(event.sessionId, event.bytes);
        if (event.type !== "notice") return;
        if (event.reply.type === "threadChatUpdate") feed.chat(event.reply);
        else feed.heard(event.reply);
      },
      onState: (_state, engine) => feed.connected(engine && { ask: (body) => Effect.runPromise(engine.ask(body as Engine.RequestBody, 30_000).pipe(Effect.mapError((e) => new Error(e.reason)))), input: (sessionId, data) => void Effect.runFork(engine.input(sessionId, data)) }),
    }),
  );
  return () => {
    feed.connected(null);
    Effect.runFork(Fiber.interrupt(supervisor));
  };
}
