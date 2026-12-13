import "../../test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { markdownBlocks } from "../_lib/markdownBlocks.ts";
import { loadMath, Markdown, parse } from "./Markdown.tsx";

/** Markup with the line breaks between tags left out, which draw nothing. */
const markup = (node: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(node).replace(/>\s+</g, "><");
const whole = (text: string) => markup(createElement("div", { className: "markdown" }, parse(text)));
const split = (text: string) => markup(createElement(Markdown, { text }));

const REPLY = [
  "# Title",
  "Some *prose* with `code` and a [link](https://example.com).",
  "- one\n- two\n\n- loose three\n\n  more of three\n- four",
  "1. first\n\n2. second\n\nA paragraph between.\n\n3. third",
  "```ts\nconst a = 1;\n\n\nconst b = 2;\n```",
  "~~~~\nfenced with tildes\n\n```\nnot a close\n~~~~",
  "    indented code\n\n    more of it\nlazy",
  "> a quote\n>\n> still the quote\n\n> another quote",
  "| a | b |\n| --- | --- |\n| 1 | 2 |",
  "Setext heading\n===",
  "***",
  "- item\n\n  ```\n  fence in a list\n\n  still in it\n  ```\n\nafter",
  "Line one\nline two  \nhard break",
  "trailing",
].join("\n\n");

test("a reply drawn a block at a time draws what the whole reply parsed at once does, at every point as it streams", () => {
  assert.ok(markdownBlocks(REPLY).length > 10, "the reply splits");
  for (let end = 1; end <= REPLY.length; end++) {
    const text = REPLY.slice(0, end);
    assert.equal(split(text), whole(text), `at ${end}: ${JSON.stringify(text.slice(-40))}`);
  }
});

test("text that reaches across blocks is parsed whole", () => {
  for (const text of [
    "See [the guide][g].\n\nMore.\n\n[g]: https://example.com",
    "A note[^1].\n\nMore.\n\n[^1]: The note.",
    "<details>\n\n**inside**\n\n</details>",
  ]) {
    assert.deepEqual(markdownBlocks(text), [text]);
    assert.equal(split(text), whole(text));
  }
});

test("TeX math is typeset, inline and as a block, and a price is not", async () => {
  // KaTeX is its own chunk, fetched the first time a block holds math.
  await loadMath();
  const drawn = split("Area $\\pi r^2$, and\n\n\\[\nE = mc^2\n\\]\n\nfor $5 and $10.");
  assert.match(drawn, /class="katex"/, "inline math is typeset");
  assert.match(drawn, /class="katex-display"/, "\\[ \\] is a display block");
  assert.match(drawn, /for \$5 and \$10\./, "the prices stay prose");
  assert.equal(split("a $x$ and\n\n\\(y\\) b"), whole("a $x$ and\n\n\\(y\\) b"));
});
