import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";

import ts from "typescript";

import { sandboxDocument } from "./sdk.ts";

const TYPES = new URL("../../../../../docs/plugins/cs.d.ts", import.meta.url);

/** The `cs` object the frame's SDK script makes, run against a window that hears nothing. */
function runtimeCs(): Record<string, unknown> {
  const html = sandboxDocument([]);
  const source = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
  const win: Record<string, unknown> = { parent: { postMessage: () => undefined }, addEventListener: () => undefined };
  new Function("window", source)(win);
  return win.cs as Record<string, unknown>;
}

/** Every function on [o], as dotted paths. */
function paths(o: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(o).flatMap(([k, v]) =>
    typeof v === "function" ? [`${prefix}${k}`] : v && typeof v === "object" ? paths(v as Record<string, unknown>, `${prefix}${k}.`) : [],
  );
}

/** Every method cs.d.ts declares on CS.Api, as dotted paths. */
function declared(): string[] {
  const file = ts.createSourceFile("cs.d.ts", readFileSync(TYPES, "utf8"), ts.ScriptTarget.ES2022, true);
  let api: ts.InterfaceDeclaration | undefined;
  const find = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === "Api") api = node;
    else ts.forEachChild(node, find);
  };
  find(file);
  assert.ok(api, "cs.d.ts has no CS.Api");
  const walk = (members: ts.NodeArray<ts.TypeElement>, prefix: string): string[] =>
    members.flatMap((m) => {
      const name = m.name && ts.isIdentifier(m.name) ? m.name.text : "";
      if (ts.isMethodSignature(m)) return [`${prefix}${name}`];
      if (ts.isPropertySignature(m) && m.type && ts.isTypeLiteralNode(m.type)) return walk(m.type.members, `${prefix}${name}.`);
      return [];
    });
  return walk(api.members, "");
}

/** The frame's `cs`, with what it posts to the host and a way to answer it as the host. */
function frame() {
  const html = sandboxDocument([]);
  const source = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
  const posted: Record<string, unknown>[] = [];
  const parent = { postMessage: (m: Record<string, unknown>) => void posted.push(m) };
  let onMessage: ((e: { source: unknown; data: unknown }) => void) | null = null;
  const win: Record<string, unknown> = {
    parent,
    addEventListener: (type: string, fn: (e: { source: unknown; data: unknown }) => void) => {
      if (type === "message") onMessage = fn;
    },
  };
  new Function("window", source)(win);
  return { cs: win.cs as Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>>, posted, hear: (data: unknown) => onMessage!({ source: parent, data }) };
}

test("a host call nobody answers is given up on, and a late answer is ignored", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const f = frame();
    const read = f.cs.storage!.get!("cache");
    const settled = read.then(
      () => "answered",
      (e: Error & { code?: string }) => `${e.code}: ${e.message}`,
    );
    mock.timers.tick(29_999);
    mock.timers.tick(1);
    assert.equal(await settled, "timeout: host storageGet timed out");
    // The host answers after all: nothing is left waiting for it, and nothing throws.
    f.hear({ cs: 1, id: (f.posted[0] as { id: number }).id, ok: true, value: 1 });
  } finally {
    mock.timers.reset();
  }
});

test("a call that waits on the operator is never timed out", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const f = frame();
    let done = false;
    void f.cs.ui!.confirm!({ title: "Sure?" }).then(() => (done = true));
    void f.cs.oauth!.signIn!({ authorizeUrl: "https://x", callbackPath: "/cb" }).catch(() => (done = true));
    mock.timers.tick(60 * 60_000);
    await Promise.resolve();
    assert.equal(done, false);
    f.hear({ cs: 1, id: (f.posted[0] as { id: number }).id, ok: true, value: true });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(done, true);
  } finally {
    mock.timers.reset();
  }
});

test("the frame answers the host's ping at once", () => {
  const f = frame();
  f.hear({ cs: 1, event: "ping", payload: 7 });
  assert.deepEqual(f.posted.at(-1), { cs: 1, pong: 7 });
});

test("cs.d.ts declares every function the frame's cs has, and nothing it lacks", () => {
  const runtime = paths(runtimeCs()).sort();
  assert.ok(runtime.includes("http.fetch") && runtime.includes("tools.handle"), runtime.join(", "));
  assert.deepEqual(declared().sort(), runtime);
});
