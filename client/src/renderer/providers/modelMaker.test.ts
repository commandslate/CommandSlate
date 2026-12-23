import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";

import { makerOf } from "./modelMaker.ts";

test("a model wears its maker's mark, not its uploader's or another family's", () => {
  const makers: Record<string, string | null> = {
    "qwen3.6:35b": "qwen",
    "gpt-oss:20b": "openai",
    "llama3.2:latest": "meta",
    "codellama:7b": "meta",
    "phi4-mini:latest": "microsoft",
    "deepseek-r1-distill-llama:8b": "deepseek",
    "hf.co/google/Qwen3-8B-GGUF:Q4_K_M": "qwen",
    "granite4:3b": "ibm",
    "dolphin3:8b": null,
    "tinyllama:1.1b": null,
  };
  for (const [model, maker] of Object.entries(makers)) {
    assert.equal(makerOf(model), maker, model);
    const mark = (end: string) => existsSync(new URL(`../../../../assets/branding/providers/${maker}${end}.svg`, import.meta.url));
    assert.ok(!maker || mark("") || mark("_light"), `${maker} has a mark`);
  }
});
