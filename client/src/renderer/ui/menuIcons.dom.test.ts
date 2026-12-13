import "../test/dom.ts";

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { createElement as h } from "react";

import { MENU_ICON_PIXELS } from "../../shared/bridge.ts";
import { setIconPack } from "./icons/iconPack.ts";
import { Copy, Ticket } from "./icons/lucidePacked.tsx";
import { clearMenuIconCache, iconMarkup, menuIconPng, splitGlyphs } from "./menuIcons.ts";

const PNG = "data:image/png;base64,iVBORw0KGgo=";

afterEach(() => {
  setIconPack("lucide");
  clearMenuIconCache();
});

test("a Lucide icon's markup is a black standalone SVG at the native icon size, whatever size the menu asked for", () => {
  const markup = iconMarkup(h(Copy, { size: 14 }));
  assert.ok(markup);
  assert.match(markup, /^<svg width="32" height="32" xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.equal((markup.slice(0, markup.indexOf(">")).match(/\swidth="/g) ?? []).length, 1, "the root's own width is replaced, not doubled");
  assert.ok(!markup.includes("currentColor"));
  assert.match(markup, /stroke="#000"/);
  assert.equal(MENU_ICON_PIXELS, 32);
});

test("an icon of any element that renders an <svg> is fixed up too; one that renders none, or no element, gives no markup", () => {
  const plain = iconMarkup(h("svg", { viewBox: "0 0 24 24", width: 14, height: 14 }, h("path", { d: "M0 0", stroke: "currentColor" })));
  assert.ok(plain);
  assert.match(plain, /^<svg width="32" height="32" xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 24 24">/);
  assert.match(plain, /stroke="#000"/);
  assert.equal(iconMarkup(h("span", null, "x")), null);
  assert.equal(iconMarkup("text"), null);
  assert.equal(iconMarkup(null), null);
});

test("in the Material and Phosphor packs the icon is a font glyph, split off to be drawn with the page's font", () => {
  for (const [pack, family] of [
    ["material", "CsMaterialIcons"],
    ["phosphor", "CsPhosphor"],
  ] as const) {
    setIconPack(pack);
    const markup = iconMarkup(h(Copy, { size: 14 }));
    assert.ok(markup && markup.includes("<text"), pack);
    const { svg, glyphs, width } = splitGlyphs(markup);
    assert.equal(width, 24);
    assert.ok(!svg.includes("<text"), "the glyph is not left for the image, which cannot reach the font");
    assert.equal(glyphs.length, 1);
    assert.equal(glyphs[0].family, family);
    assert.equal(glyphs[0].anchor, "center");
    assert.equal(glyphs[0].x, 12);
    assert.equal(glyphs[0].size, 24);
    assert.equal([...glyphs[0].text].length, 1);
  }
});

test("a Lucide icon has no glyphs to split off", () => {
  const { glyphs, svg } = splitGlyphs(iconMarkup(h(Copy))!);
  assert.deepEqual(glyphs, []);
  assert.match(svg, /<path/);
});

test("each icon is drawn once per pack, and repeat asks read the cache", async () => {
  const drawn: string[] = [];
  const draw = async (markup: string) => (drawn.push(markup), PNG);
  assert.equal(await menuIconPng(h(Copy, { size: 14 }), draw), PNG);
  assert.equal(await menuIconPng(h(Copy, { size: 16 }), draw), PNG);
  assert.equal(drawn.length, 1, "the same icon at another size is the same native icon");
  await menuIconPng(h(Ticket), draw);
  assert.equal(drawn.length, 2);
  setIconPack("material");
  await menuIconPng(h(Copy), draw);
  assert.equal(drawn.length, 3, "another pack draws it again");
});

test("an icon that cannot be drawn answers null, and no icon draws nothing", async () => {
  assert.equal(await menuIconPng(h(Copy), () => Promise.reject(new Error("no canvas"))), null);
  assert.equal(await menuIconPng(null, () => assert.fail("nothing to draw")), null);
});
