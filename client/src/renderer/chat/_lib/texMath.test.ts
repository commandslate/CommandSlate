import assert from "node:assert/strict";
import { test } from "node:test";

import { texMath } from "./texMath.ts";

test("dollar math is kept as written", () => {
  assert.equal(texMath("Area is $\\pi r^2$ here."), "Area is $\\pi r^2$ here.");
  assert.equal(texMath("$$\n\\sum_i x_i\n$$"), "$$\n\\sum_i x_i\n$$");
  assert.equal(texMath("so $$x^2$$ inline"), "so $$x^2$$ inline");
});

test("\\( \\) and \\[ \\] become dollar math, a block when \\[ \\] stands on its own lines", () => {
  assert.equal(texMath("then \\(x^2\\) grows"), "then $x^2$ grows");
  assert.equal(texMath("Where\n\\[\n  E = mc^2\n\\]\nholds."), "Where\n$$\nE = mc^2\n$$\nholds.");
  assert.equal(texMath("so \\[x^2\\] inline"), "so $$x^2$$ inline");
});

test("a dollar that is not math is escaped, so prices stay prose", () => {
  assert.equal(texMath("It costs $5 and $10."), "It costs \\$5 and \\$10.");
  assert.equal(texMath("Pay $ 5 now"), "Pay \\$ 5 now");
  assert.equal(texMath("one $ alone"), "one \\$ alone");
  assert.equal(texMath("already \\$5 escaped"), "already \\$5 escaped");
});

test("inline math does not run past its paragraph", () => {
  assert.equal(texMath("a $x\n\ny$ b"), "a \\$x\n\ny\\$ b");
});

test("code, fenced or inline, is left as it is", () => {
  const fenced = "```sh\necho $HOME \\(x\\)\n```";
  assert.equal(texMath(fenced), fenced);
  assert.equal(texMath("run `echo $PATH` and $x$"), "run `echo $PATH` and $x$");
  assert.equal(texMath("~~~\n$5\n~~~\nthen $5"), "~~~\n$5\n~~~\nthen \\$5");
});

test("text with no dollar or backslash comes back as it was", () => {
  const plain = "Nothing to see";
  assert.equal(texMath(plain), plain);
});
