import assert from "node:assert/strict";
import test from "node:test";

import type { RequestBody } from "../../shared/bridge.ts";
import type { OperatorConfirmReply } from "../../engine/wire.ts";
import type { PhoneNews } from "../../shared/phone.ts";
import { PhoneFeed } from "./feed.ts";
import { phoneAct } from "./policy.ts";

test("a phone's yes reaches only the confirm card that waits, as it was shown", async () => {
  const asked: RequestBody[] = [];
  const feed = new PhoneFeed();
  feed.connected({ ask: async (body) => (asked.push(body), { type: "ok" }) as never });
  const told: PhoneNews[] = [];
  const card: OperatorConfirmReply = { type: "operatorConfirm", requestId: "r1", kind: "push", by: "Claude", title: "Push fix/login", detail: ["origin fix/login", "2 commits"] };
  feed.heard(card);
  const stop = feed.listen({ tell: (news) => told.push(news) });
  const shown = told.find((n) => n.event === "confirm")?.data as { id: string };
  assert.ok(shown.id.endsWith(":r1"));
  const answers = () => asked.filter((a) => a.type === "answerOperatorConfirm");

  // An id the phone made up, or the engine's bare one, is not a card it was shown.
  await assert.rejects(feed.act({ verb: "confirm", confirm: "r1", approve: true }));
  await assert.rejects(feed.act({ verb: "confirm", confirm: `${"0".repeat(32)}:r1`, approve: true }));
  assert.equal(answers().length, 0);

  // The same request with other words is another card: the old yes does not carry over.
  feed.heard({ ...card, detail: ["origin main", "40 commits"] });
  await assert.rejects(feed.act({ verb: "confirm", confirm: shown.id, approve: true }));
  assert.equal(answers().length, 0);

  feed.heard(card);
  await feed.act({ verb: "confirm", confirm: shown.id, approve: true });
  assert.deepEqual(answers(), [{ type: "answerOperatorConfirm", requestId: "r1", approve: true }]);

  // Once it closes, nothing is left to say yes to.
  feed.heard({ type: "operatorConfirmClosed", requestId: "r1" });
  assert.equal(told.at(-1)?.event === "confirm" && told.at(-1)?.data, null);
  await assert.rejects(feed.act({ verb: "confirm", confirm: shown.id, approve: true }));
  assert.equal(answers().length, 1);
  stop();
});

test("a confirm ask names a card and a yes or no, and nothing else", () => {
  assert.deepEqual(phoneAct({ verb: "confirm", confirm: "c", approve: false }), { verb: "confirm", confirm: "c", approve: false });
  for (const extra of [{ branch: "main" }, { thread: "t" }, { force: true }, { requestId: "r" }, { kind: "push" }]) assert.equal(phoneAct({ verb: "confirm", confirm: "c", approve: true, ...extra }), null);
  assert.equal(phoneAct({ verb: "confirm", confirm: "c", approve: "yes" }), null);
  assert.equal(phoneAct({ verb: "confirm", approve: true }), null);
});
